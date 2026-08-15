import { describe, expect, it } from "vitest";
import {
  classifyInformationPurpose,
  effectiveInformationRequestDocumentRequired,
  isInformationRequestOperation,
  missingInformationRequestTor,
} from "@/lib/gov-agent/information-request-policy";

describe("information request conditional ToR policy", () => {
  it.each([
    "pengkajian kebutuhan jalan",
    "analisa anggaran",
    "pengawasan proyek",
    "kontrol sosial terhadap layanan publik",
    "penelitian untuk tugas akhir",
    "pengumpulan data lapangan",
    "pendampingan masyarakat",
    "skripsi tentang proyek jalan",
    "desain teknik untuk tugas akhir",
  ])("requires ToR for purpose: %s", (purpose) => {
    expect(classifyInformationPurpose(purpose).torRequired).toBe(true);
  });

  it("keeps ToR optional for an unrelated purpose", () => {
    expect(classifyInformationPurpose("Untuk informasi pribadi keluarga").torRequired).toBe(false);
  });

  it("does not trigger on a negated purpose unless another trigger is present", () => {
    expect(classifyInformationPurpose("Bukan untuk penelitian, hanya untuk informasi pribadi").torRequired).toBe(false);
    expect(classifyInformationPurpose("Bukan untuk penelitian, melainkan skripsi").torRequired).toBe(true);
  });

  it("recognizes the published runtime operation aliases", () => {
    expect(isInformationRequestOperation("ppid.create_information_request")).toBe(true);
    expect(isInformationRequestOperation("pemkab-bojonegoro/ppid.create_information_request")).toBe(true);
    expect(isInformationRequestOperation("ppid.create_objection")).toBe(false);
  });

  it("marks only ToR conditionally required and leaves KTP unchanged", () => {
    const args = { tujuan_penggunaan: "Untuk penelitian tugas akhir" };
    expect(effectiveInformationRequestDocumentRequired({
      operation: "ppid/ppid.create_information_request",
      fieldKey: "ktp",
      staticRequired: true,
      arguments: args,
    })).toBe(true);
    expect(effectiveInformationRequestDocumentRequired({
      operation: "ppid/ppid.create_information_request",
      fieldKey: "tor",
      staticRequired: false,
      arguments: args,
    })).toBe(true);
    expect(effectiveInformationRequestDocumentRequired({
      operation: "ppid/ppid.create_information_request",
      fieldKey: "tor",
      staticRequired: false,
      arguments: { tujuan_penggunaan: "Untuk informasi pribadi" },
    })).toBe(false);
  });

  it("blocks review when a triggering purpose has no prepared ToR", () => {
    expect(missingInformationRequestTor({
      operation: "ppid/ppid.create_information_request",
      arguments: { tujuan_penggunaan: "Untuk penelitian" },
      preparedFieldKeys: ["ktp"],
    })).toContain("ToR wajib");
    expect(missingInformationRequestTor({
      operation: "ppid/ppid.create_information_request",
      arguments: { tujuan_penggunaan: "Untuk penelitian" },
      preparedFieldKeys: ["ktp", "tor"],
    })).toBeNull();
  });
});
