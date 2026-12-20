import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Readable } from "node:stream";
import { buffer as consumeBuffer } from "node:stream/consumers";
import type { AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import { isRecord } from "../common/value";

export type StoredObject = {
  body: Readable;
  contentType: string | undefined;
  contentLength: number | undefined;
  etag: string | undefined;
};

@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger(StorageService.name);
  private readonly config: AppConfig;
  private readonly internal: S3Client;
  private readonly publicClient: S3Client;

  constructor(configService: ConfigService) {
    this.config = configService.getOrThrow<AppConfig>("app");
    const base = {
      region: this.config.STORAGE_REGION,
      forcePathStyle: this.config.STORAGE_FORCE_PATH_STYLE,
      requestChecksumCalculation: "WHEN_REQUIRED" as const,
      responseChecksumValidation: "WHEN_REQUIRED" as const,
      credentials: {
        accessKeyId: this.config.STORAGE_ACCESS_KEY,
        secretAccessKey: this.config.STORAGE_SECRET_KEY,
      },
    };
    this.internal = new S3Client({
      ...base,
      endpoint: this.config.STORAGE_ENDPOINT,
    });
    this.publicClient = new S3Client({
      ...base,
      endpoint: this.config.STORAGE_PUBLIC_ENDPOINT ?? this.config.STORAGE_ENDPOINT,
    });
  }

  get buckets() {
    return {
      attachments: this.config.STORAGE_BUCKET_ATTACHMENTS,
      staging: this.config.STORAGE_BUCKET_STAGING,
      knowledge: this.config.STORAGE_BUCKET_KNOWLEDGE,
      scrape: this.config.STORAGE_BUCKET_WEB_SCRAPE,
      skills: this.config.STORAGE_BUCKET_SKILLS,
      logos: this.config.STORAGE_BUCKET_LOGOS,
    } as const;
  }

  private async hasBucket(bucket: string): Promise<boolean> {
    const result = await this.internal.send(new ListBucketsCommand({}));
    return (result.Buckets ?? []).some((entry) => entry.Name === bucket);
  }

  async ready(): Promise<boolean> {
    try {
      return await this.hasBucket(this.buckets.attachments);
    } catch {
      return false;
    }
  }

  async onModuleInit(): Promise<void> {
    const buckets = new Set(Object.values(this.buckets));
    for (let attempt = 1; attempt <= 15; attempt += 1) {
      try {
        for (const bucket of buckets) {
          await this.ensureBucket(bucket);
        }
        this.logger.log(`Object storage ready (${String(buckets.size)} private buckets)`);
        return;
      } catch (error) {
        if (attempt === 15) {
          this.logger.error(
            `Object storage unavailable after ${String(attempt)} attempts: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    }
  }

  private async ensureBucket(bucket: string): Promise<void> {
    if (await this.hasBucket(bucket)) return;
    try {
      await this.internal.send(new CreateBucketCommand({ Bucket: bucket }));
      this.logger.log(`Created private bucket ${bucket}`);
    } catch (error) {
      const name = isRecord(error) && typeof error["name"] === "string" ? error["name"] : undefined;
      if (name === "BucketAlreadyOwnedByYou" || name === "BucketAlreadyExists") {
        return;
      }
      throw error;
    }
  }

  async putObject(input: {
    bucket: string;
    key: string;
    body: Uint8Array | Buffer | string;
    contentType?: string | undefined;
    metadata?: Record<string, string> | undefined;
  }): Promise<void> {
    await this.internal.send(
      new PutObjectCommand({
        Bucket: input.bucket,
        Key: input.key,
        Body: input.body,
        ContentType: input.contentType,
        Metadata: input.metadata,
      }),
    );
  }

  async getObject(bucket: string, key: string): Promise<StoredObject> {
    try {
      const result = await this.internal.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!result.Body) throw new AppError(404, "OBJECT_NOT_FOUND");
      if (!(result.Body instanceof Readable)) throw new AppError(502, "OBJECT_BODY_INVALID");
      return {
        body: result.Body,
        contentType: result.ContentType,
        contentLength: result.ContentLength,
        etag: result.ETag,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      const name = isRecord(error) && typeof error["name"] === "string" ? error["name"] : undefined;
      if (name === "NoSuchKey" || name === "NotFound") {
        throw new AppError(404, "OBJECT_NOT_FOUND");
      }
      throw error;
    }
  }

  async getObjectBytes(bucket: string, key: string): Promise<Buffer> {
    const object = await this.getObject(bucket, key);
    return consumeBuffer(object.body);
  }

  async headObject(
    bucket: string,
    key: string,
  ): Promise<{ contentLength: number; contentType?: string | undefined } | null> {
    try {
      const result = await this.internal.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      return {
        contentLength: result.ContentLength ?? 0,
        contentType: result.ContentType,
      };
    } catch {
      return null;
    }
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    await this.internal.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }

  async presignUpload(input: {
    bucket: string;
    key: string;
    contentType: string;
    expiresIn?: number | undefined;
  }): Promise<{ url: string; expiresAt: string }> {
    const expiresIn = input.expiresIn ?? this.config.STORAGE_URL_TTL_SECONDS;
    const url = await getSignedUrl(
      this.publicClient,
      new PutObjectCommand({
        Bucket: input.bucket,
        Key: input.key,
        ContentType: input.contentType,
      }),
      { expiresIn },
    );
    return {
      url,
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    };
  }

  async presignDownload(input: {
    bucket: string;
    key: string;
    expiresIn?: number | undefined;
    filename?: string | undefined;
  }): Promise<{ url: string; expiresAt: string }> {
    const expiresIn = input.expiresIn ?? this.config.STORAGE_URL_TTL_SECONDS;
    const command = new GetObjectCommand({
      Bucket: input.bucket,
      Key: input.key,
      ...(input.filename
        ? {
            ResponseContentDisposition: `attachment; filename="${input.filename.replace(
              /["\\\r\n]/g,
              "_",
            )}"`,
          }
        : {}),
    });
    const url = await getSignedUrl(this.publicClient, command, { expiresIn });
    return {
      url,
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    };
  }
}
