import { unzipSync } from "fflate";
import { inflateSync } from "node:zlib";

export function extractText(
  bytes: Uint8Array,
  mime: string,
): string | null {
  if (mime.startsWith("text/") || mime === "application/json") {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
  if (mime === "application/pdf") {
    return extractPdfText(bytes);
  }
  if (
    mime ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    mime ===
      "application/vnd.openxmlformats-officedocument.presentationml.presentation" ||
    mime ===
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    return extractOfficeText(bytes);
  }
  return null;
}

function decodePdfString(value: string): string {
  return value
    .replace(/\\([nrtbf()\\])/g, (_match, char: string) => {
      switch (char) {
        case "n":
          return "\n";
        case "r":
          return "\r";
        case "t":
          return "\t";
        case "b":
          return "\b";
        case "f":
          return "\f";
        default:
          return char;
      }
    })
    .replace(/\\([0-7]{1,3})/g, (_match, octal: string) =>
      String.fromCharCode(Number.parseInt(octal, 8)),
    );
}

function extractPdfText(bytes: Uint8Array): string {
  const latin = Buffer.from(bytes).toString("latin1");
  const parts: string[] = [];
  const streamRe = /stream\r?\n([\s\S]*?)endstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(latin))) {
    let content = match[1];
    try {
      content = inflateSync(Buffer.from(content, "latin1")).toString("latin1");
    } catch {
      // Uncompressed or unsupported stream; try the raw content.
    }
    const textRe = /\((?:\\.|[^\\()])*\)\s*Tj|\[(?:[^\]]*)\]\s*TJ/g;
    let textMatch: RegExpExecArray | null;
    while ((textMatch = textRe.exec(content))) {
      const token = textMatch[0];
      const stringRe = /\((?:\\.|[^\\()])*\)/g;
      let stringMatch: RegExpExecArray | null;
      while ((stringMatch = stringRe.exec(token))) {
        parts.push(decodePdfString(stringMatch[0].slice(1, -1)));
      }
    }
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function stripXml(xml: string): string {
  return xml
    .replace(/<w:p[ >]/g, "\n<w:p ")
    .replace(/<a:p[ >]/g, "\n<a:p ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractOfficeText(bytes: Uint8Array): string | null {
  try {
    const entries = unzipSync(bytes);
    const parts: string[] = [];
    for (const [name, content] of Object.entries(entries)) {
      if (
        name === "word/document.xml" ||
        name === "xl/sharedStrings.xml" ||
        /^ppt\/slides\/slide\d+\.xml$/.test(name)
      ) {
        parts.push(stripXml(new TextDecoder().decode(content)));
      }
    }
    return parts.join("\n\n").trim() || null;
  } catch {
    return null;
  }
}
