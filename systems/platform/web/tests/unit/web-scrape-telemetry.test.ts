import { describe, expect, it } from "vitest";
import {
  safeWebScrapeEvent,
  safeKnowledgePublicationEvent,
  scrapeAuditMetadata,
  scrapeAuditRecord,
  scrapeMetricLines,
  scrapeResultMetricLine,
} from "@/lib/web-scraping/telemetry";
import { sanitizeAuditMetadata, stableFailureCode, escapeCsvText } from "@/lib/audit/sanitize";

const institutionId = "00000000-0000-4000-8000-000000000010";
const resourceId = "00000000-0000-4000-8000-000000000011";

describe("web scraping telemetry allowlist", () => {
  it("builds a scrape job event from allowlisted fields only", () => {
    expect(
      safeWebScrapeEvent({
        institutionId,
        resourceId,
        operation: "scrape",
        toState: "queued",
        outcome: "success",
      }),
    ).toEqual({
      institutionId,
      resourceId,
      operation: "scrape",
      toState: "queued",
      outcome: "success",
    });
  });

  it("rejects content-bearing, URL, selector, storage, workspace, option, or upstream fields", () => {
    const forbidden = [
      { content: "SCRAPED_BODY_CANARY_9337" },
      { url: "https://example.go.id/secret" },
      { objectKey: "tenant/path" },
      { workspaceKey: "candidate_workspace_key" },
      { firecrawlJobId: "fc-123" },
      { requestOptions: { includeSelectors: ["#secret-selector-7241"] } },
      { options: { includeSelectors: ["#secret-selector-7241"] } },
      { selector: "#secret-selector-7241" },
      { markdown: "# secret body" },
      { metadata: { upstream: "response" } },
      { storageKey: "institution/job/result/md" },
      { rawHtml: "<script>alert(1)</script>" },
    ];
    for (const extra of forbidden) {
      expect(() =>
        safeWebScrapeEvent({
          institutionId,
          resourceId,
          operation: "scrape",
          toState: "queued",
          outcome: "success",
          ...extra,
        }),
      ).toThrow("UNSAFE_TELEMETRY_FIELD");
    }
  });

  it("rejects malformed identifiers and unbounded fields", () => {
    for (const extra of [
      { institutionId: "not-a-uuid" },
      { resourceId: "not-a-uuid" },
      { count: -1 },
      { durationMs: 1.5 },
      { failureCode: "lower case code" },
      { failureCode: "secret upstream stack" },
      { outcome: "unknown" },
      { operation: "batch" },
    ]) {
      expect(() =>
        safeWebScrapeEvent({
          institutionId,
          resourceId,
          operation: "map",
          outcome: "success",
          ...extra,
        }),
      ).toThrow("UNSAFE_TELEMETRY_FIELD");
    }
  });

  it("builds a knowledge publication event from allowlisted fields", () => {
    expect(
      safeKnowledgePublicationEvent({
        institutionId,
        resourceId,
        action: "publish",
        toState: "published",
        outcome: "success",
      }),
    ).toEqual({
      institutionId,
      resourceId,
      action: "publish",
      toState: "published",
      outcome: "success",
    });
    expect(() =>
      safeKnowledgePublicationEvent({
        institutionId,
        resourceId,
        action: "unpublish",
        toState: "unpublished",
        outcome: "success",
        upstream: "response",
      }),
    ).toThrow("UNSAFE_TELEMETRY_FIELD");
  });

  it("audit metadata drops identifiers and rejects unknown keys", () => {
    const metadata = scrapeAuditMetadata({
      institutionId,
      resourceId,
      operation: "crawl",
      toState: "purging",
      outcome: "success",
    });
    expect(metadata).toEqual({ operation: "crawl", toState: "purging", outcome: "success" });
    for (const leaked of [
      { requestOptions: {} },
      { sourceUrl: "https://example.go.id/berita?q=1" },
      { selector: "#secret-selector-7241" },
      { storageKey: "inst/job/md" },
    ]) {
      expect(() =>
        scrapeAuditMetadata({
          institutionId,
          resourceId,
          operation: "scrape",
          outcome: "success",
          ...leaked,
        } as never),
      ).toThrow("UNSAFE_TELEMETRY_FIELD");
    }
  });

  it("the audit record carries only identifiers, enums, counts, durations, and safe failure codes", () => {
    const record = scrapeAuditRecord({
      action: "web_scrape.result_reviewed",
      objectType: "web_scrape_job",
      event: safeWebScrapeEvent({
        institutionId,
        resourceId,
        operation: "scrape",
        toState: "indexed",
        outcome: "success",
        count: 3,
      }),
    });
    expect(record).toEqual({
      action: "web_scrape.result_reviewed",
      objectType: "web_scrape_job",
      objectId: resourceId,
      result: "success",
      metadata: { operation: "scrape", toState: "indexed", outcome: "success", count: 3 },
    });
  });

  it("emits only the named metrics with enum labels", () => {
    const lines = scrapeMetricLines(
      "web_scrape.job_transitioned",
      safeWebScrapeEvent({
        institutionId,
        resourceId,
        operation: "crawl",
        fromState: "scraping",
        toState: "needs_review",
        outcome: "success",
        durationMs: 1200,
      }),
    );
    expect(lines).toEqual([
      'web_scrape_jobs_total{operation="crawl",state="needs_review"} 1',
      'web_scrape_attempt_duration_seconds{operation="crawl",outcome="success"} 1.200',
      'web_scrape_state_duration_seconds{state="scraping"} 1',
    ]);
  });

  it("emits the publication and result metrics with the named labels", () => {
    expect(
      scrapeMetricLines(
        "knowledge.published",
        safeKnowledgePublicationEvent({
          institutionId,
          resourceId,
          action: "publish",
          toState: "published",
          outcome: "success",
        }),
      ),
    ).toEqual(['knowledge_publication_total{action="publish",outcome="success"} 1']);
    expect(scrapeResultMetricLine("crawl", "indexed")).toBe(
      'web_scrape_results_total{operation="crawl",state="indexed"} 1',
    );
  });

  it("never renders canaries in any sink", () => {
    const prohibited = [
      "#secret-selector-7241",
      "SCRAPED_BODY_CANARY_9337",
      "request_options",
      "candidate_workspace_key",
      "firecrawl_job_id",
    ];
    const event = safeWebScrapeEvent({
      institutionId,
      resourceId,
      operation: "scrape",
      toState: "queued",
      outcome: "success",
    });
    const auditJson = JSON.stringify(
      scrapeAuditRecord({
        action: "web_scrape.job_created",
        objectType: "web_scrape_job",
        event,
      }),
    );
    const loggerJson = JSON.stringify(event);
    const metricText = scrapeMetricLines("web_scrape.job_created", event).join("\n");
    const sinks = [auditJson, loggerJson, metricText];
    for (const sink of sinks) {
      for (const value of prohibited) expect(sink).not.toContain(value);
    }
  });
});

describe("audit sanitize helpers", () => {
  it("stableFailureCode reduces non-conforming codes", () => {
    expect(stableFailureCode("WEB_SCRAPE_INDEX_FAILED")).toBe("WEB_SCRAPE_INDEX_FAILED");
    expect(stableFailureCode("secret upstream: 502 bad gateway")).toBe("UNKNOWN_TELEMETRY_FAILURE");
    expect(stableFailureCode("#secret-selector-7241")).toBe("UNKNOWN_TELEMETRY_FAILURE");
    expect(stableFailureCode(undefined)).toBeUndefined();
  });

  it("escapeCsvText neutralizes spreadsheet formula injection", () => {
    expect(escapeCsvText("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(escapeCsvText("+1-2")).toBe("'+1-2");
    expect(escapeCsvText("-1")).toBe("'-1");
    expect(escapeCsvText("@cmd")).toBe("'@cmd");
    expect(escapeCsvText("plain, text")).toBe('"plain, text"');
    expect(escapeCsvText('a"b')).toBe('"a""b"');
  });

  it("sanitizeAuditMetadata drops secret keys and bounded values", () => {
    const clean = sanitizeAuditMetadata({
      note: "SCRAPED_BODY_CANARY_9337 present",
      authorization: "Bearer abc",
      safe: "ok",
    });
    const serialized = JSON.stringify(clean);
    expect(serialized).not.toContain("Bearer");
    expect(serialized).not.toContain("authorization");
    expect(serialized).toContain("ok");
  });
});
