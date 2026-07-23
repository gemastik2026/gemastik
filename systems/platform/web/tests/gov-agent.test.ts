import { describe, expect, it } from "vitest";
import {
  createUserMessage,
  getSimulatedReply,
  SERVICE_TOPICS,
} from "@/lib/gov-agent";

describe("Gov-Agent simulation", () => {
  it("defines the six approved service topics", () => {
    expect(SERVICE_TOPICS.map((topic) => topic.title)).toEqual([
      "Persyaratan KTP",
      "Perizinan Usaha",
      "Cek Bansos",
      "Layanan Kesehatan",
      "Pajak Daerah",
      "Laporan & Pengaduan",
    ]);
  });

  it("normalizes a user message", () => {
    expect(createUserMessage("  Saya butuh KTP  ")).toMatchObject({
      role: "user",
      text: "Saya butuh KTP",
    });
  });

  it("returns a contextual KTP response", () => {
    expect(getSimulatedReply("Bagaimana mengurus KTP?").text).toMatch(
      /KTP|Dukcapil/i,
    );
  });

  it("uses an explicit topic before generic keyword matching", () => {
    expect(getSimulatedReply("Saya butuh bantuan", "pajak").text).toMatch(
      /pajak|PBB/i,
    );
  });

  it("returns a safe fallback for an unknown request", () => {
    expect(getSimulatedReply("Saya punya kebutuhan lain").text).toMatch(
      /bantu|layanan/i,
    );
  });
});
