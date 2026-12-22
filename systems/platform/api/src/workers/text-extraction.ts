import { unzipSync } from "fflate";
import { inflateSync } from "node:zlib";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export function extractText(bytes: Uint8Array, mime: string): string | null {
  if (mime.startsWith("text/") || mime === "application/json") {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
  if (mime === "application/pdf") {
    return extractPdfText(bytes);
  }
  if (mime === DOCX_MIME || mime === PPTX_MIME || mime === XLSX_MIME) {
    return extractOfficeText(bytes, mime);
  }
  return null;
}

function decodeXmlEntities(value: string): string {
  return value.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g,
    (
      match: string,
      hex: string | undefined,
      decimal: string | undefined,
      named: string | undefined,
    ) => {
      if (hex !== undefined) {
        return String.fromCodePoint(Number.parseInt(hex, 16));
      }
      if (decimal !== undefined) {
        return String.fromCodePoint(Number.parseInt(decimal, 10));
      }
      switch (named) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default:
          return match;
      }
    },
  );
}

function stripXmlTags(xml: string): string {
  let current = xml;
  let previous: string;
  do {
    previous = current;
    current = current.replace(/<[^>]+>/g, "");
  } while (current !== previous);
  return current.replace(/</g, "");
}

function stripXmlText(xml: string): string {
  return decodeXmlEntities(stripXmlTags(xml))
    .replace(/[ \t]+/g, " ")
    .trim();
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
      content = inflateSync(Buffer.from(requiredValue_(content), "latin1")).toString("latin1");
    } catch {}
    const textRe = /\((?:\\.|[^\\()])*\)\s*Tj|\[(?:[^\]]*)\]\s*TJ/g;
    let textMatch: RegExpExecArray | null;
    while ((textMatch = textRe.exec(requiredValue_(content)))) {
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

function extractParagraphs(xml: string, paragraphTag: string): string[] {
  const re = new RegExp(`<${paragraphTag}\\b[^>]*>([\\s\\S]*?)<\\/${paragraphTag}>`, "g");
  const lines: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml))) {
    const line = stripXmlText(
      requiredValue(match[1])
        .replace(/<w:tab[^>]*\/>/g, " ")
        .replace(/<a:br[^>]*\/>/g, "\n"),
    );
    if (line) lines.push(line);
  }
  return lines;
}

function extractDocxText(entries: Record<string, Uint8Array>): string | null {
  const docBytes = entries["word/document.xml"];
  if (!docBytes) return null;
  const xml = new TextDecoder("utf-8").decode(docBytes);

  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/.exec(xml);
  const body = bodyMatch ? bodyMatch[1] : xml;
  const blocks: string[] = [];
  const blockRe = /<w:(p|tbl)\b[^>]*>[\s\S]*?<\/w:\1>/g;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(requiredValue_(body)))) {
    const blockXml = match[0];
    if (match[1] === "p") {
      const text = stripXmlText(blockXml.replace(/<w:tab[^>]*\/>/g, " "));
      if (text) blocks.push(text);
    } else {
      const rows: string[] = [];
      const rowRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
      let rowMatch: RegExpExecArray | null;
      while ((rowMatch = rowRe.exec(blockXml))) {
        const cells: string[] = [];
        const cellRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
        let cellMatch: RegExpExecArray | null;
        while ((cellMatch = cellRe.exec(requiredValue_(rowMatch[1])))) {
          const cellParagraphs = extractParagraphs(requiredValue_(cellMatch[1]), "w:p");
          cells.push(cellParagraphs.join(" / ").replace(/\\/g, "\\\\").replace(/\|/g, "\\|"));
        }
        if (cells.some((c) => c.length > 0)) {
          rows.push(`| ${cells.join(" | ")} |`);
        }
      }
      if (rows.length > 0) {
        blocks.push(rows.join("\n"));
      }
    }
  }
  return blocks.join("\n\n").trim() || null;
}

function extractPptxText(entries: Record<string, Uint8Array>): string | null {
  const slideEntries = Object.keys(entries)
    .map((name) => {
      const m = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
      return m ? { name, number: Number.parseInt(requiredValue_(m[1]), 10) } : null;
    })
    .filter((item): item is { name: string; number: number } => item !== null)
    .sort((a, b) => a.number - b.number);

  if (slideEntries.length === 0) return null;

  const sections: string[] = [];
  for (const slide of slideEntries) {
    const xml = new TextDecoder("utf-8").decode(entries[slide.name]);
    const lines = extractParagraphs(xml, "a:p");
    sections.push(
      `## Slide ${String(slide.number)}\n${lines.length > 0 ? lines.join("\n") : "(kosong)"}`,
    );
  }
  return sections.join("\n\n").trim() || null;
}

function columnLettersToIndex(letters: string): number {
  let index = 0;
  for (let i = 0; i < letters.length; i++) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return index - 1;
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let match: RegExpExecArray | null;
  while ((match = siRe.exec(xml))) {
    const tParts: string[] = [];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRe.exec(requiredValue_(match[1])))) {
      tParts.push(decodeXmlEntities(requiredValue_(tMatch[1])));
    }
    strings.push(tParts.join(""));
  }
  return strings;
}

function parseAttribute(attrs: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(?:^|\\s)${escaped}="([^"]*)"`).exec(attrs);
  return m ? decodeXmlEntities(requiredValue_(m[1])) : null;
}

function resolveWorkbookSheets(
  entries: Record<string, Uint8Array>,
): Array<{ name: string; path: string }> {
  const workbookBytes = entries["xl/workbook.xml"];
  if (!workbookBytes) return [];
  const workbookXml = new TextDecoder("utf-8").decode(workbookBytes);

  const relTargets = new Map<string, string>();
  const relsBytes = entries["xl/_rels/workbook.xml.rels"];
  if (relsBytes) {
    const relsXml = new TextDecoder("utf-8").decode(relsBytes);
    const relRe = /<Relationship\b([^>]*)\/?>/g;
    let relMatch: RegExpExecArray | null;
    while ((relMatch = relRe.exec(relsXml))) {
      const id = parseAttribute(requiredValue_(relMatch[1]), "Id");
      const target = parseAttribute(requiredValue_(relMatch[1]), "Target");
      if (id && target) {
        const normalized = target.startsWith("/")
          ? target.slice(1)
          : `xl/${target.replace(/^\.\//, "")}`;
        relTargets.set(id, normalized);
      }
    }
  }

  const sheets: Array<{ name: string; path: string }> = [];
  const sheetRe = /<sheet\b([^>]*)\/?>/g;
  let sheetMatch: RegExpExecArray | null;
  let fallbackIndex = 1;
  while ((sheetMatch = sheetRe.exec(workbookXml))) {
    const name =
      parseAttribute(requiredValue_(sheetMatch[1]), "name") ?? `Sheet${String(fallbackIndex)}`;
    const rId = parseAttribute(requiredValue_(sheetMatch[1]), "r:id");
    const targetPath =
      (rId ? relTargets.get(rId) : undefined) ?? `xl/worksheets/sheet${String(fallbackIndex)}.xml`;
    sheets.push({ name, path: targetPath });
    fallbackIndex += 1;
  }
  return sheets;
}

function extractXlsxText(entries: Record<string, Uint8Array>): string | null {
  const sharedStringsBytes = entries["xl/sharedStrings.xml"];
  const sharedStrings = sharedStringsBytes
    ? parseSharedStrings(new TextDecoder("utf-8").decode(sharedStringsBytes))
    : [];

  let sheets = resolveWorkbookSheets(entries);
  if (sheets.length === 0) {
    sheets = Object.keys(entries)
      .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
      .sort()
      .map((path, idx) => ({ name: `Sheet${String(idx + 1)}`, path }));
  }
  if (sheets.length === 0) return null;

  const sections: string[] = [];
  for (const sheet of sheets) {
    const sheetBytes = entries[sheet.path];
    if (!sheetBytes) continue;
    const xml = new TextDecoder("utf-8").decode(sheetBytes);

    const parsedRows: string[][] = [];
    let maxCols = 0;
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rowMatch: RegExpExecArray | null;
    while ((rowMatch = rowRe.exec(xml))) {
      const rowCells = new Map<number, string>();
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cellMatch: RegExpExecArray | null;
      let sequentialCol = 0;
      while ((cellMatch = cellRe.exec(requiredValue_(rowMatch[1])))) {
        const attrs = cellMatch[1];
        const inner = cellMatch[2];
        const ref = parseAttribute(requiredValue_(attrs), "r");
        const colMatch = ref ? /^([A-Z]+)\d+$/i.exec(ref) : null;
        const colIdx = colMatch
          ? columnLettersToIndex(requiredValue(colMatch[1]).toUpperCase())
          : sequentialCol;
        sequentialCol = colIdx + 1;

        const cellType = parseAttribute(requiredValue_(attrs), "t");
        let value = "";
        if (cellType === "inlineStr") {
          const tParts: string[] = [];
          const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
          let tMatch: RegExpExecArray | null;
          while ((tMatch = tRe.exec(requiredValue_(inner)))) {
            tParts.push(decodeXmlEntities(requiredValue_(tMatch[1])));
          }
          value = tParts.join("");
        } else {
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(requiredValue_(inner));
          const raw = vMatch ? decodeXmlEntities(requiredValue_(vMatch[1])) : "";
          if (cellType === "s") {
            const idx = Number.parseInt(raw, 10);
            value =
              Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length
                ? requiredValue_(sharedStrings[idx])
                : raw;
          } else if (cellType === "b") {
            value = raw === "1" ? "TRUE" : "FALSE";
          } else {
            value = raw;
          }
        }
        const cleaned = value
          .replace(/\\/g, "\\\\")
          .replace(/\|/g, "\\|")
          .replace(/\r?\n/g, " ")
          .trim();
        if (cleaned) {
          rowCells.set(colIdx, cleaned);
          if (colIdx + 1 > maxCols) maxCols = colIdx + 1;
        }
      }
      if (rowCells.size > 0) {
        const dense: string[] = [];
        const rowMax = Math.max(...rowCells.keys()) + 1;
        for (let c = 0; c < rowMax; c++) {
          dense.push(rowCells.get(c) ?? "");
        }
        parsedRows.push(dense);
      }
    }

    if (parsedRows.length === 0) {
      sections.push(`## Sheet: ${sheet.name}\n(kosong)`);
      continue;
    }

    const lines = parsedRows.map((row) => {
      const padded = [...row];
      while (padded.length < maxCols) padded.push("");
      return `| ${padded.join(" | ")} |`;
    });
    if (lines.length >= 1) {
      const sep = `| ${Array.from({ length: maxCols }, () => "---").join(" | ")} |`;
      lines.splice(1, 0, sep);
    }
    sections.push(`## Sheet: ${sheet.name}\n${lines.join("\n")}`);
  }

  return sections.join("\n\n").trim() || null;
}

function extractOfficeText(bytes: Uint8Array, mime?: string): string | null {
  try {
    const entries = unzipSync(bytes);
    if (mime === DOCX_MIME || (!mime && Boolean(entries["word/document.xml"]))) {
      return extractDocxText(entries);
    }
    if (
      mime === PPTX_MIME ||
      (!mime && Object.keys(entries).some((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)))
    ) {
      return extractPptxText(entries);
    }
    if (mime === XLSX_MIME || (!mime && Boolean(entries["xl/workbook.xml"]))) {
      return extractXlsxText(entries);
    }
    return null;
  } catch {
    return null;
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requiredValue_<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
