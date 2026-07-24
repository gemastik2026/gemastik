import { createHash } from "node:crypto";
import * as cheerio from "cheerio";
import TurndownService from "turndown";

export type NormalizedContent = {
  rawBytes: Uint8Array;
  markdown: string;
  rawChecksum: string;
  normalizedChecksum: string;
};

const hash = (value: Uint8Array | string) =>
  createHash("sha256").update(value).digest("hex");

export function normalizeAcquiredContent(input: {
  html: string;
  markdown: string;
  selectors: string[];
}): NormalizedContent {
  const rawBytes = new TextEncoder().encode(input.html);
  const $ = cheerio.load(input.html);
  $("script,style,noscript,template,nav,footer").remove();
  for (const selector of input.selectors) $(selector).remove();
  const root = $("main,article,[role=main]").first();
  const content = root.length ? root.html() ?? "" : $("body").html() ?? "";
  const turndown = new TurndownService({
    headingStyle: "atx",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "_",
    strongDelimiter: "**",
  });
  const converted = turndown.turndown(content)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const markdown = converted || input.markdown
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
