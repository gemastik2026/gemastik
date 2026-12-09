import { createHash } from "node:crypto";
import * as cheerio from "cheerio";
import TurndownService from "turndown";

export type NormalizedContent = {
  rawBytes: Uint8Array;
  markdown: string;
  rawChecksum: string;
  normalizedChecksum: string;
};

export const MAX_NORMALIZE_INPUT_BYTES = 5 * 1024 * 1024;

const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");

export function normalizeAcquiredContent(input: {
  html: string;
  markdown: string;
  selectors: string[];
}): NormalizedContent {
  const boundedHtml =
    input.html.length > MAX_NORMALIZE_INPUT_BYTES
      ? input.html.slice(0, MAX_NORMALIZE_INPUT_BYTES)
      : input.html;
  const boundedMarkdown =
    input.markdown.length > MAX_NORMALIZE_INPUT_BYTES
      ? input.markdown.slice(0, MAX_NORMALIZE_INPUT_BYTES)
      : input.markdown;
  const rawBytes = new TextEncoder().encode(boundedHtml);
  const $ = cheerio.load(boundedHtml);
  $("script,style,noscript,template,nav,footer").remove();
  for (const selector of input.selectors) $(selector).remove();
  const root = $("main,article,[role=main]").first();
  const content = root.length ? (root.html() ?? "") : ($("body").html() ?? "");
  const turndown = new TurndownService({
    headingStyle: "atx",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "_",
    strongDelimiter: "**",
  });
  const converted = turndown
    .turndown(content)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const markdown =
    converted ||
    boundedMarkdown
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  return {
    rawBytes,
    markdown,
    rawChecksum: hash(rawBytes),
    normalizedChecksum: hash(markdown),
  };
}
