import { describe, expect, it } from "vitest";
import {
  buildEffectiveConstraint,
  evaluateAttachmentEligibility,
  projectEligibility,
} from "@/lib/gov-agent/attachments/constraints";
import type { DocumentRequirement } from "@/lib/agents/types";

function validReq(): DocumentRequirement {
  return {
    fieldKey: "ktp_scan",
    label: "Scan KTP",
    required: true,
    minFiles: 1,
    maxFiles: 3,
    allowedMimeTypes: ["image/jpeg", "application/pdf"],
    maxBytesPerFile: 10_485_760,
    maxTotalBytes: 20_971_520,
    uploadMode: "direct",
    adapterPolicyRef: null,
  };
}

describe("buildEffectiveConstraint", () => {
  it("builds constraint with intersected MIME types", () => {
    const c = buildEffectiveConstraint(validReq());
    expect(c.fieldKey).toBe("ktp_scan");
    expect(c.allowedMimeTypes).toEqual(["image/jpeg", "application/pdf"]);
  });

  it("filters out MIME types not in AdapterMediaType", () => {
    const req = validReq();
    req.allowedMimeTypes = ["image/jpeg", "application/x-unknown", "text/plain"];
    const c = buildEffectiveConstraint(req);
    expect(c.allowedMimeTypes).toEqual(["image/jpeg", "text/plain"]);
  });

  it("caps maxFiles at platform maximum 10", () => {
    const req = validReq();
    req.maxFiles = 20;
    const c = buildEffectiveConstraint(req);
    expect(c.maxFiles).toBe(10);
  });

  it("caps maxBytesPerFile at platform maximum 20 MiB", () => {
    const req = validReq();
    req.maxBytesPerFile = 50_000_000;
    const c = buildEffectiveConstraint(req);
    expect(c.maxBytesPerFile).toBe(20 * 1024 * 1024);
  });

  it("caps maxTotalBytes at platform maximum 100 MiB", () => {
    const req = validReq();
    req.maxTotalBytes = 200_000_000;
    const c = buildEffectiveConstraint(req);
    expect(c.maxTotalBytes).toBe(100 * 1024 * 1024);
  });

  it("preserves uploadMode and adapterPolicyRef", () => {
    const req = validReq();
    req.uploadMode = "upload_intent";
    req.adapterPolicyRef = "pol-001";
    const c = buildEffectiveConstraint(req);
    expect(c.uploadMode).toBe("upload_intent");
    expect(c.adapterPolicyRef).toBe("pol-001");
  });
});

describe("evaluateAttachmentEligibility", () => {
  it("passes valid files", () => {
    const constraint = buildEffectiveConstraint(validReq());
    const result = evaluateAttachmentEligibility(
      [{ mime: "image/jpeg", byteSize: 500_000 }],
      constraint,
    );
    expect(result.eligible).toBe(true);
    expect(result.reasons).toHaveLength(0);
    expect(result.fileCount).toBe(1);
    expect(result.totalBytes).toBe(500_000);
  });

  it("rejects MIME type not in allowed list", () => {
    const constraint = buildEffectiveConstraint(validReq());
    const result = evaluateAttachmentEligibility(
      [{ mime: "text/html", byteSize: 1000 }],
      constraint,
    );
    expect(result.eligible).toBe(false);
    expect(result.reasons.some((r) => r.includes("text/html"))).toBe(true);
  });

  it("rejects per-file size exceeding maxBytesPerFile", () => {
    const constraint = buildEffectiveConstraint(validReq());
    const result = evaluateAttachmentEligibility(
      [{ mime: "image/jpeg", byteSize: 20_000_000 }],
      constraint,
    );
    expect(result.eligible).toBe(false);
    expect(result.reasons.some((r) => r.includes("20,000,000") || r.includes("20000000"))).toBe(true);
  });

  it("rejects total bytes exceeding maxTotalBytes", () => {
    const constraint = buildEffectiveConstraint(validReq());
    const result = evaluateAttachmentEligibility(
      [
        { mime: "image/jpeg", byteSize: 11_000_000 },
        { mime: "application/pdf", byteSize: 11_000_000 },
      ],
      constraint,
    );
    expect(result.eligible).toBe(false);
    expect(result.reasons.some((r) => r.includes("22,000,000") || r.includes("22000000") || r.includes("total"))).toBe(true);
  });

  it("rejects file count below minFiles", () => {
    const constraint = buildEffectiveConstraint(validReq());
    const result = evaluateAttachmentEligibility([], constraint);
    expect(result.eligible).toBe(false);
    expect(result.reasons.some((r) => r.includes("minimum") || r.includes("Minimum"))).toBe(true);
  });

  it("rejects file count above maxFiles", () => {
    const constraint = buildEffectiveConstraint(validReq());
    const result = evaluateAttachmentEligibility(
      [
        { mime: "image/jpeg", byteSize: 1000 },
        { mime: "image/jpeg", byteSize: 1000 },
        { mime: "image/jpeg", byteSize: 1000 },
        { mime: "image/jpeg", byteSize: 1000 },
      ],
      constraint,
    );
    expect(result.eligible).toBe(false);
    expect(result.reasons.some((r) => r.includes("maximum") || r.includes("Maximum"))).toBe(true);
  });

  it("collects multiple reasons", () => {
    const constraint = buildEffectiveConstraint(validReq());
    const result = evaluateAttachmentEligibility(
      [
        { mime: "text/html", byteSize: 100_000_000 },
      ],
      constraint,
    );
    expect(result.eligible).toBe(false);
    expect(result.reasons.length).toBeGreaterThanOrEqual(2);
  });
});

describe("projectEligibility", () => {
  it("returns projected: true", () => {
    const constraint = buildEffectiveConstraint(validReq());
    const result = projectEligibility(
      [{ mime: "image/jpeg", byteSize: 500_000 }],
      constraint,
    );
    expect(result.eligible).toBe(true);
    expect(result.projected).toBe(true);
  });

  it("evaluates the same eligibility checks", () => {
    const constraint = buildEffectiveConstraint(validReq());
    const result = projectEligibility(
      [{ mime: "text/html", byteSize: 1000 }],
      constraint,
    );
    expect(result.eligible).toBe(false);
    expect(result.projected).toBe(true);
  });
});
