import { PDFParse } from "pdf-parse";
import * as cheerio from "cheerio";
import sanitizeHtml from "sanitize-html";
import { InputFailure } from "./retry";

export type KnowledgeSection = {
  text: string;
  page?: number;
  heading?: string;
  reference?: string;
};
export type ExtractedKnowledge = { title: string; sections: KnowledgeSection[] };
export type ExtractKnowledgeInput = {
  kind: "file" | "text" | "url";
  title?: string;
  mimeType: string;
  bytes: Uint8Array;
  finalUrl?: string;
};

function normalizedText(value: string) {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, "\n\n")
    .trim();
}
function titleOf(input: ExtractKnowledgeInput) {
  return input.title?.trim() || "Dokumen pengetahuan";
}

function markdownSections(text: string): KnowledgeSection[] {
  const safe = sanitizeHtml(text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ""), {
    allowedTags: [],
    allowedAttributes: {},
  });
  const pieces = safe.split(/^(#{1,4})\s+(.+)$/m);
  const sections: KnowledgeSection[] = [];
  let heading: string | undefined;
  let content = pieces[0] ?? "";
  const push = () => {
    const value = normalizedText(content.replace(/[`*_>[\]()]/g, ""));
    if (value) sections.push({ text: value, heading });
  };
  for (let index = 1; index < pieces.length; index += 3) {
    push();
    heading = pieces[index + 1].trim();
    content = pieces[index + 2] ?? "";
  }
  push();
  return sections;
}

function htmlSections(html: string, reference: string): KnowledgeSection[] {
  const $ = cheerio.load(html);
  $(
    "script,style,noscript,svg,iframe,form,nav,footer,[role=navigation],[role=contentinfo]",
  ).remove();
  const root = $("main").first().length
    ? $("main").first()
    : $("article").first().length
      ? $("article").first()
      : $("body").first();
  const sections: KnowledgeSection[] = [];
  let heading: string | undefined;
  let content: string[] = [];
  const push = () => {
    const text = normalizedText(content.join("\n"));
    if (text) sections.push({ text, heading, reference });
    content = [];
  };
  root.find("h1,h2,h3,h4,p,li,pre,table").each((_index, node) => {
    const element = $(node);
    const tag = node.tagName.toLowerCase();
    const text = element.text();
    if (/^h[1-4]$/.test(tag)) {
      push();
      heading = normalizedText(text);
    } else content.push(text);
  });
  push();
  return sections;
}

async function pdfSections(bytes: Uint8Array): Promise<KnowledgeSection[]> {
  const parser = new PDFParse({ data: bytes });
  try {
    const result = await parser.getText();
    const sections = result.pages
      .map((page) => ({ text: normalizedText(page.text), page: page.num }))
      .filter((section) => section.text);
    if (normalizedText(result.text).replace(/\s/g, "").length < 40)
      throw new InputFailure(
        "PDF_TEXT_LAYER_REQUIRED",
        "PDF harus memiliki lapisan teks yang dapat diekstrak.",
      );
    return sections;
  } catch (error) {
    if (error instanceof InputFailure) throw error;
    throw new InputFailure(
      "PDF_TEXT_LAYER_REQUIRED",
      "PDF harus memiliki lapisan teks yang dapat diekstrak.",
    );
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

export function extractedKnowledgeToMarkdown(input: ExtractedKnowledge): string {
  const sections = input.sections
    .map((section) =>
      [section.heading ? "## " + section.heading.trim() : "", section.text.trim()]
        .filter(Boolean)
        .join("\n\n"),
    )
    .filter(Boolean);
  return ["# " + input.title.trim(), ...sections].join("\n\n") + "\n";
}

export async function extractKnowledge(input: ExtractKnowledgeInput): Promise<ExtractedKnowledge> {
  const mimeType = input.mimeType.split(";", 1)[0].toLowerCase();
  if (mimeType === "application/pdf")
    return { title: titleOf(input), sections: await pdfSections(input.bytes) };
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(input.bytes);
  } catch {
    throw new InputFailure("INVALID_FILE_CONTENT", "Konten teks harus berupa UTF-8 yang valid.");
  }
  if (input.kind === "url" && mimeType === "text/html")
    return { title: titleOf(input), sections: htmlSections(decoded, input.finalUrl ?? "") };
  if (mimeType === "text/markdown" || mimeType === "text/x-markdown")
    return { title: titleOf(input), sections: markdownSections(decoded) };
  const text = normalizedText(decoded);
  if (!text) throw new InputFailure("INVALID_FILE_CONTENT", "Konten sumber kosong.");
  return { title: titleOf(input), sections: [{ text, reference: input.finalUrl }] };
}
