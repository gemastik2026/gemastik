import { describe, expect, it } from "vitest";
import { serializeRunStateWithoutBinary } from "@/lib/gov-agent/run-state-sanitizer";

describe("serializeRunStateWithoutBinary", () => {
  it("replaces image payloads with a safe text marker", () => {
    const state = {
      toString: () =>
        JSON.stringify({
          history: [{ type: "input_image", image: "data:image/png;base64,AAAA" }],
        }),
    };

    const serialized = serializeRunStateWithoutBinary(state);

    expect(serialized).not.toContain("data:image");
    expect(serialized).toContain("Gambar lampiran telah diproses");
  });

  it("replaces nested input_image in arrays", () => {
    const state = {
      toString: () =>
        JSON.stringify({
          history: [
            {
              type: "message",
              content: [{ type: "input_image", image_url: "data:image/jpeg;base64,BBBB" }],
            },
          ],
        }),
    };

    const serialized = serializeRunStateWithoutBinary(state);

    expect(serialized).not.toContain("data:image");
    expect(serialized).not.toContain("base64");
    expect(serialized).toContain("Gambar lampiran telah diproses");
  });

  it("rejects base64 document data URLs", () => {
    const state = {
      toString: () =>
        JSON.stringify({
          history: [{ type: "unknown", content: "data:application/pdf;base64,AAAA" }],
        }),
    };

    expect(() => serializeRunStateWithoutBinary(state as never)).toThrow(
      "RUN_STATE_BINARY_REJECTED",
    );
  });

  it("passes non-image content through unchanged", () => {
    const state = {
      toString: () =>
        JSON.stringify({
          history: [{ type: "input_text", text: "Halo dari warga." }],
        }),
    };

    const serialized = serializeRunStateWithoutBinary(state);

    expect(serialized).toContain("Halo dari warga.");
    expect(serialized).toContain("input_text");
  });

  it("round-trips: sanitized output parses as valid JSON", () => {
    const state = {
      toString: () =>
        JSON.stringify({
          history: [
            { type: "input_text", text: "Halo" },
            { type: "input_image", image_url: "data:image/png;base64,CCCC" },
            { type: "input_text", text: "Apakah bisa?" },
          ],
        }),
    };

    const serialized = serializeRunStateWithoutBinary(state);

    const parsed = JSON.parse(serialized);
    expect(parsed.history).toHaveLength(3);
    expect(parsed.history[0]).toEqual({ type: "input_text", text: "Halo" });
    expect(parsed.history[1]).toEqual({
      type: "input_text",
      text: "[Gambar lampiran telah diproses pada giliran sebelumnya.]",
    });
    expect(parsed.history[2]).toEqual({ type: "input_text", text: "Apakah bisa?" });
  });

  it("throws on invalid JSON input", () => {
    const state = {
      toString: () => "not json",
    };

    expect(() => serializeRunStateWithoutBinary(state as never)).toThrow(
      "RUN_STATE_SERIALIZATION_FAILED",
    );
  });
});
