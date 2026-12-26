import { describe, expect, it } from "vitest";
import { parse } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import { FORM_APP_HTML, STATUS_APP_HTML } from "../src/ui-generated.js";

type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlElement = DefaultTreeAdapterTypes.Element;

function isElement(node: HtmlNode): node is HtmlElement {
  return "tagName" in node && typeof node.tagName === "string";
}

function descendants(node: HtmlNode): HtmlNode[] {
  const found = [node];
  if ("childNodes" in node && Array.isArray(node.childNodes)) {
    for (const child of node.childNodes) found.push(...descendants(child));
  }
  return found;
}

function textContent(node: HtmlNode): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  if (!("childNodes" in node) || !Array.isArray(node.childNodes)) return "";
  return node.childNodes.map(textContent).join(" ");
}

function visibleText(node: HtmlNode): string {
  if (isElement(node) && (node.tagName === "script" || node.tagName === "style")) return "";
  if ("value" in node && typeof node.value === "string") return node.value;
  if (!("childNodes" in node) || !Array.isArray(node.childNodes)) return "";
  return node.childNodes.map(visibleText).join(" ");
}

function elementsOf(html: string, tagName: string): HtmlElement[] {
  const document = parse(html);
  return descendants(document).filter(
    (node): node is HtmlElement => isElement(node) && node.tagName === tagName,
  );
}

function inlineScript(html: string): string {
  const scripts = elementsOf(html, "script");
  expect(scripts).toHaveLength(1);
  return scripts.map(textContent).join("\n");
}

function hasQuotedLiteral(source: string, value: string): boolean {
  return ["'", '"', "`"].some((quote) => source.includes(`${quote}${value}${quote}`));
}

function hasEventListener(source: string, event: string): boolean {
  return new RegExp(`\\baddEventListener\\s*\\(\\s*(['"\`])${event}\\1`).test(source);
}

function hasTeardownHandler(source: string): boolean {
  return /(?:\.onteardown|\[\s*(['"`])onteardown\1\s*\])\s*=/.test(source);
}

describe("shared form app UI", () => {
  it("does not render a duplicate document summary inside the form app", () => {
    const document = parse(FORM_APP_HTML);
    const nodes = descendants(document);
    const elements = nodes.filter(isElement);
    const styles = elements
      .filter((element) => element.tagName === "style")
      .map(textContent)
      .join("\n");

    expect(
      elements.some((element) =>
        element.attrs.some(
          (attribute) => attribute.name === "id" && attribute.value === "documents",
        ),
      ),
    ).toBe(false);
    expect(
      elements.some((element) => {
        const classes = element.attrs.find((attribute) => attribute.name === "class")?.value ?? "";
        return classes.split(/\s+/).includes("document--ready");
      }),
    ).toBe(false);
    expect(styles).not.toContain("document--ready");
    expect(visibleText(document)).not.toContain("belum terlampir");
    expect(visibleText(document)).not.toContain("Berkas diunggah melalui panel dokumen");
  });

  it("keeps draft tools and field validation wiring", () => {
    const script = inlineScript(FORM_APP_HTML);
    for (const tool of [
      "save_form_draft",
      "read_form_draft",
      "refresh_form",
      "flush_form_fields",
    ]) {
      expect(hasQuotedLiteral(script, tool)).toBe(true);
    }
    expect(hasQuotedLiteral(script, "aria-invalid")).toBe(true);
    expect(hasQuotedLiteral(script, "aria-describedby")).toBe(true);
  });

  it("wires SDK lifecycle listeners and teardown handlers", () => {
    const formScript = inlineScript(FORM_APP_HTML);
    const statusScript = inlineScript(STATUS_APP_HTML);

    expect(hasEventListener(formScript, "toolinput")).toBe(true);
    for (const script of [formScript, statusScript]) {
      expect(hasEventListener(script, "toolresult")).toBe(true);
      expect(hasTeardownHandler(script)).toBe(true);
    }
  });
});
