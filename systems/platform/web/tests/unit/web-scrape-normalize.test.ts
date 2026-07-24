import { describe, expect, it } from "vitest";
import { normalizeAcquiredContent } from "@/lib/web-scraping/normalize";

describe("scrape normalization", () => {
  it("removes configured chrome and rotating noise before checksumming", () => {
    const first = normalizeAcquiredContent({
      html: "<nav>Menu</nav><main><h1>FAQ</h1><p>Jawaban tetap.</p><span class='counter'>17</span></main><footer>2025</footer>",
      markdown: "# FAQ\n\nJawaban tetap.",
      selectors: ["nav", "footer", ".counter"],
    });
    const second = normalizeAcquiredContent({
      html: "<nav>Menu baru</nav><main><h1>FAQ</h1><p>Jawaban tetap.</p><span class='counter'>99</span></main><footer>2026</footer>",
      markdown: "# FAQ\n\nJawaban tetap.",
      selectors: ["nav", "footer", ".counter"],
    });
    expect(first.markdown).toBe("# FAQ\n\nJawaban tetap.");
    expect(first.normalizedChecksum).toBe(second.normalizedChecksum);
    expect(first.rawChecksum).not.toBe(second.rawChecksum);
  });
});
