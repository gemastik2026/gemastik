import { describe, expect, it, vi } from "vitest";
import { instantiate } from "../helpers/runtime";
import { AppError } from "../../src/common/errors";
import {
  KnowledgeService,
  type KnowledgeScope,
  type KnowledgeUploadInput,
} from "../../src/knowledge/knowledge.service";

const scope: KnowledgeScope = {
  actorId: "80000000-0000-4000-8000-000000000001",
  portal: "platform",
  institutionId: null,
  institutionSlug: null,
};

function createService(transaction: () => Promise<never>) {
  const query = vi.fn(() => Promise.resolve([]));
  const putObject = vi.fn((_input: { bucket?: string; key?: string }) =>
    Promise.resolve(undefined),
  );
  const deleteObject = vi.fn((_bucket: string, _key: string) => Promise.resolve(undefined));
  const storage = {
    buckets: { knowledge: "knowledge-files" },
    putObject,
    deleteObject,
  };
  const dataSource = {
    query,
    transaction: vi.fn(transaction),
  };
  const service = instantiate(KnowledgeService, [dataSource, storage]);
  return { service, dataSource, putObject, deleteObject };
}

async function callUpload(service: KnowledgeService, input: unknown): Promise<unknown> {
  const method: unknown = Reflect.get(service, "upload");
  if (typeof method !== "function") throw new Error("upload tidak tersedia");
  const result: unknown = await Reflect.apply(method, service, [scope, input]);
  return result;
}

describe("KnowledgeService.upload", () => {
  it("rejects non-array files without throwing a type error", async () => {
    const { service } = createService(() => Promise.reject(new Error("tidak dipanggil")));

    const error = await callUpload(service, { files: "bukan-array", text: "   " }).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(AppError);
    if (!(error instanceof AppError)) throw new Error("Bukan AppError");
    expect(error.status).toBe(400);
    expect(error.code).toBe("KNOWLEDGE_UPLOAD_EMPTY");
  });

  it("removes the uploaded object when draft creation fails", async () => {
    const { service, dataSource, putObject, deleteObject } = createService(() =>
      Promise.reject(new Error("DATABASE_GAGAL")),
    );
    const body = Buffer.from("Isi dokumen uji", "utf8");
    const input: KnowledgeUploadInput = {
      files: [
        {
          originalname: "dokumen.txt",
          mimetype: "text/plain",
          size: body.length,
          buffer: body,
        },
      ],
    };

    const error = await callUpload(service, input).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(AppError);
    if (!(error instanceof AppError)) throw new Error("Bukan AppError");
    expect(error.status).toBe(500);
    expect(error.code).toBe("KNOWLEDGE_UPLOAD_FAILED");
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(putObject).toHaveBeenCalledTimes(1);
    expect(deleteObject).toHaveBeenCalledTimes(1);
    const payload = putObject.mock.calls[0]?.[0];
    expect(typeof payload?.key).toBe("string");
    expect(deleteObject).toHaveBeenCalledWith("knowledge-files", payload?.key);
  });
});
