import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MarkdownPreview } from "@/components/knowledge/markdown-preview";

describe("MarkdownPreview", () => {
  it("strips scripts, remote images, and javascript: links while keeping safe links", () => {
    render(
      <MarkdownPreview
        markdown={[
          "# Aman",
          "",
          "<script>window.pwned = true</script>",
          "",
          "<img src=x onerror=alert(1)>",
          "",
          "[buruk](javascript:alert(1))",
          "[baik](https://example.go.id/dokumen)",
        ].join("\n")}
      />,
    );

    expect(screen.getByRole("heading", { name: "Aman" })).toBeVisible();
    expect(document.querySelector("script")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("buruk").closest("a")).toBeNull();
    expect(screen.getByRole("link", { name: "baik" })).toHaveAttribute(
      "href",
      "https://example.go.id/dokumen",
    );
  });

  it("strips mixed-case dangerous URL schemes", () => {
    render(
      <MarkdownPreview
        markdown={[
          "[js](JaVaScRiPt:alert(1))",
          "",
          "[data](DaTa:text/html;base64,PHNjcmlwdD4)",
          "",
          "[vbs](VbScRiPt:msgbox(1))",
        ].join("\n")}
      />,
    );

    for (const label of ["js", "data", "vbs"]) {
      expect(screen.getByText(label).closest("a")).toBeNull();
    }
    expect(document.querySelectorAll("a")).toHaveLength(0);
  });

  it("never renders event handlers from raw HTML", () => {
    render(
      <MarkdownPreview
        markdown={
          '<p onclick="window.pwned = true">teks berbahaya</p>'
        }
      />,
    );

    expect(document.querySelector("[onclick]")).toBeNull();
    expect(document.querySelector("p")).toBeNull();
  });

  it("drops iframe, form, and style blocks entirely", () => {
    render(
      <MarkdownPreview
        markdown={[
          "<iframe src='https://evil.example.com'></iframe>",
          "",
          "<form action='https://evil.example.com'><input name='x'></form>",
          "",
          "<style>body { display: none; }</style>",
          "",
          "Tersisa",
        ].join("\n")}
      />,
    );

    expect(document.querySelector("iframe")).toBeNull();
    expect(document.querySelector("form")).toBeNull();
    expect(document.querySelector("style")).toBeNull();
    expect(screen.getByText("Tersisa")).toBeVisible();
  });

  it("does not render remote images written as Markdown", () => {
    render(
      <MarkdownPreview
        markdown="![logo](https://evil.example.com/pixel.png)"
      />,
    );

    expect(document.querySelector("img")).toBeNull();
  });

  it("keeps same-page anchors and safe relative links", () => {
    render(
      <MarkdownPreview
        markdown={[
          "[bagian](#bagian-2)",
          "[dokumen](/dokumen/bab-1)",
          "[mail](mailto:help@example.go.id)",
        ].join("\n")}
      />,
    );

    expect(screen.getByRole("link", { name: "bagian" })).toHaveAttribute("href", "#bagian-2");
    expect(screen.getByRole("link", { name: "dokumen" })).toHaveAttribute("href", "/dokumen/bab-1");
    expect(screen.getByRole("link", { name: "mail" })).toHaveAttribute("href", "mailto:help@example.go.id");
  });
});
