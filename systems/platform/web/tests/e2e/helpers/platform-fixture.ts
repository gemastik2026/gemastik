import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, type Page } from "@playwright/test";
import type { Database } from "@/lib/supabase/database.types";
import { Buffer } from "node:buffer";

const PASSWORD = "Task16-development-only-42!";
const execFileAsync = promisify(execFile);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type ResourceScope = "platform" | "institution";

export type PlatformFixture = Awaited<ReturnType<typeof createPlatformFixture>>;

export async function withPlatformFixture<T>(
  run: (fixture: PlatformFixture) => Promise<T>,
  create = createPlatformFixture,
) {
  const fixture = await create();
  let journeyError: unknown;
  try {
    return await run(fixture);
  } catch (error) {
    journeyError = error;
    throw error;
  } finally {
    try {
      await fixture.cleanup();
    } catch (cleanupError) {
      if (journeyError instanceof Error) {
        Object.defineProperty(journeyError, "cause", {
          configurable: true,
          value: new AggregateError([cleanupError], "Fixture cleanup also failed"),
        });
      } else throw cleanupError;
    }
  }
}

export function validateSupabaseApiTarget(input: { ref: string; apiUrl: string }) {
  const fail = () => {
    throw new Error("Supabase cleanup target validation failed.");
  };
  if (!/^[a-z0-9]{20}$/.test(input.ref)) fail();
  let api: URL;
  try {
    api = new URL(input.apiUrl);
  } catch {
    return fail();
  }
  if (api.protocol !== "https:" || api.hostname !== `${input.ref}.supabase.co`) fail();
}

export function validateSupabaseTargets(input: {
  ref: string;
  apiUrl: string;
  databaseUrl: string;
}) {
  const fail = () => {
    throw new Error("Supabase cleanup target validation failed.");
  };
  validateSupabaseApiTarget(input);
  let database: URL;
  try {
    database = new URL(input.databaseUrl);
  } catch {
    return fail();
  }
  if (
    !new Set(["postgres:", "postgresql:"]).has(database.protocol) ||
    database.pathname !== "/postgres"
  )
    fail();
  const direct =
    database.hostname === `db.${input.ref}.supabase.co` && database.username === "postgres";
  const officialPooler = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.pooler\.supabase\.com$/.test(
    database.hostname,
  );
  const sharedPooler = officialPooler && database.username === `postgres.${input.ref}`;
  if ((!direct && !sharedPooler) || !new Set(["5432", "6543"]).has(database.port)) fail();
}

type StorageResult<T> = Promise<{ data: T | null; error: Error | null }>;
type FixtureStorage = {
  from(bucket: string): {
    list(
      path: string,
      options: { limit: number; offset: number; sortBy: { column: string; order: string } },
    ): StorageResult<Array<{ name: string; id?: string | null }>>;
    remove(paths: string[]): StorageResult<unknown[]>;
  };
};

type DynamicRpcResult = { data: unknown; error: unknown };
type DynamicRpcBuilder = {
  retry(retryable: boolean): Promise<DynamicRpcResult>;
  then<TResult1 = DynamicRpcResult, TResult2 = never>(
    onfulfilled?: ((value: DynamicRpcResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};

export function rpcCall(
  client: { rpc: unknown },
  name: string,
  args: Record<string, unknown>,
): DynamicRpcBuilder {
  return (client.rpc as (rpcName: string, rpcArgs: Record<string, unknown>) => DynamicRpcBuilder)(
    name,
    args,
  );
}

type DynamicQueryResult = { data: unknown; error: unknown };
export type DynamicQuery = {
  select(columns: string): DynamicQuery;
  eq(column: string, value: unknown): DynamicQuery;
  is(column: string, value: unknown): DynamicQuery;
  ilike(column: string, value: string): DynamicQuery;
  order(column: string, options?: { ascending?: boolean }): DynamicQuery;
  limit(count: number): DynamicQuery;
  single(): Promise<{ data: unknown; error: unknown }>;
  maybeSingle(): Promise<{ data: unknown; error: unknown }>;
  then<TResult1 = DynamicQueryResult, TResult2 = never>(
    onfulfilled?: ((value: DynamicQueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};

export function queryTable(client: { from: unknown }, table: string): DynamicQuery {
  return (client.from as (tableName: string) => DynamicQuery)(table);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const combined = new Uint8Array(typeBytes.length + data.length);
  combined.set(typeBytes, 0);
  combined.set(data, typeBytes.length);
  const lenBuf = new Uint8Array(4);
  new DataView(lenBuf.buffer).setUint32(0, data.length);
  const crcInput = new Uint8Array(typeBytes.length + data.length);
  crcInput.set(typeBytes, 0);
  crcInput.set(data, typeBytes.length);
  let crc = 0xffffffff;
  for (let i = 0; i < crcInput.length; i++) {
    crc ^= crcInput[i];
    for (let j = 0; j < 8; j++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const crcBytes = new Uint8Array(4);
  new DataView(crcBytes.buffer).setUint32(0, crc);
  const result = new Uint8Array(4 + combined.length + 4);
  result.set(lenBuf, 0);
  result.set(combined, 4);
  result.set(crcBytes, 4 + combined.length);
  return result;
}

function makePng(): Buffer {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrData = new Uint8Array(13);
  const dv = new DataView(ihdrData.buffer);
  dv.setUint32(0, 1);
  dv.setUint32(4, 1);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;
  const ihdr = pngChunk("IHDR", ihdrData);
  const iend = pngChunk("IEND", new Uint8Array(0));
  const result = new Uint8Array(sig.length + ihdr.length + iend.length);
  result.set(sig, 0);
  result.set(ihdr, sig.length);
  result.set(iend, sig.length + ihdr.length);
  return Buffer.from(result);
}

function makeJpeg(): Buffer {
  const parts: Buffer[] = [];
  parts.push(Buffer.from([0xff, 0xd8]));
  const app0Data = Buffer.alloc(16);
  app0Data.write("JFIF\x00", 0);
  app0Data[5] = 0x01;
  app0Data[6] = 0x01;
  app0Data[7] = 0x00;
  const app0Len = Buffer.alloc(2);
  app0Len.writeUInt16BE(app0Data.length + 2, 0);
  parts.push(Buffer.concat([Buffer.from([0xff, 0xe0]), app0Len, app0Data]));
  const sofData = Buffer.alloc(11);
  sofData[0] = 8;
  sofData.writeUInt16BE(1, 1);
  sofData.writeUInt16BE(1, 3);
  sofData[5] = 3;
  sofData[6] = 0x01;
  sofData[7] = 0x11;
  sofData[8] = 0x00;
  sofData[9] = 0x02;
  sofData[10] = 0x11;
  const sofLen = Buffer.alloc(2);
  sofLen.writeUInt16BE(sofData.length + 2, 0);
  parts.push(Buffer.concat([Buffer.from([0xff, 0xc0]), sofLen, sofData]));
  const sosData = Buffer.alloc(6);
  sosData[0] = 3;
  sosData[1] = 0x01;
  sosData[2] = 0x00;
  sosData[3] = 0x02;
  sosData[4] = 0x11;
  sosData[5] = 0x3f;
  const sosLen = Buffer.alloc(2);
  sosLen.writeUInt16BE(sosData.length + 2, 0);
  parts.push(Buffer.concat([Buffer.from([0xff, 0xda]), sosLen, sosData]));
  parts.push(Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

function makeWebp(): Buffer {
  const header = Buffer.alloc(20);
  header.write("RIFF", 0);
  header.writeUInt32LE(12, 4);
  header.write("WEBP", 8);
  header.write("VP8 ", 12);
  header.writeUInt32LE(4, 16);
  return header;
}

async function makeOfficeDoc(name: string, contentXml: string, ctXml: string): Promise<Buffer> {
  const { default: yazl } = await import("yazl");
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from(ctXml, "utf8"), "[Content_Types].xml", {
    mtime: new Date("1980-01-01"),
    compress: true,
  });
  zip.addBuffer(Buffer.from(contentXml, "utf8"), name, {
    mtime: new Date("1980-01-01"),
    compress: true,
  });
  zip.end();
  const chunks: Buffer[] = [];
  zip.outputStream.on("data", (c: Buffer) => chunks.push(c));
  await new Promise<void>((r) => zip.outputStream.on("end", r));
  return Buffer.concat(chunks);
}

export type SimpleKnowledgeFormat = "pdf" | "txt" | "md" | "html" | "png" | "jpeg" | "webp";
export type KnowledgeFormat = SimpleKnowledgeFormat | "docx" | "xlsx" | "pptx";

export function makeKnowledgeFormatFixture(format: SimpleKnowledgeFormat): Buffer {
  switch (format) {
    case "pdf":
      return Buffer.from(
        "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 22>>stream\nBT /F1 10 Tf 10 50 Td (test) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF",
      );
    case "txt":
      return Buffer.from("Kebijakan Privasi\n\nIni adalah kebijakan privasi.\n");
    case "md":
      return Buffer.from("# SOP\n\n## Langkah 1\n\nLakukan ini.\n");
    case "html":
      return Buffer.from("<h1>Halaman</h1><p>Konten.</p>");
    case "png":
      return makePng();
    case "jpeg":
      return makeJpeg();
    case "webp":
      return makeWebp();
  }
}

export async function generateKnowledgeParseFixtures(
  directory: string,
  formats: KnowledgeFormat[] = [
    "pdf",
    "txt",
    "md",
    "html",
    "png",
    "jpeg",
    "webp",
    "docx",
    "xlsx",
    "pptx",
  ],
): Promise<Record<string, string>> {
  const paths: Record<string, string> = {};
  const tasks = formats.map(async (fmt) => {
    const ext = fmt === "md" ? "md" : fmt;
    const p = path.join(directory, `fixture.${ext}`);
    let buf: Buffer;
    if (fmt === "docx" || fmt === "xlsx" || fmt === "pptx") {
      const contentKey =
        fmt === "docx"
          ? "word/document.xml"
          : fmt === "xlsx"
            ? "xl/workbook.xml"
            : "ppt/presentation.xml";
      const contentXml =
        fmt === "docx"
          ? `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Test</w:t></w:r></w:p></w:body></w:document>`
          : fmt === "xlsx"
            ? `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Data" sheetId="1"/></sheets></workbook>`
            : `<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst/></p:presentation>`;
      const ctXml = `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>`;
      buf = await makeOfficeDoc(contentKey, contentXml, ctXml);
    } else {
      buf = makeKnowledgeFormatFixture(fmt);
    }
    await writeFile(p, buf);
    paths[fmt] = p;
  });
  await Promise.all(tasks);
  return paths;
}

export async function createSkillArchive(files: Array<{ path: string; text: string }>) {
  const { default: yazl } = await import("yazl");
  const archive = new yazl.ZipFile();
  for (const file of files) {
    archive.addBuffer(Buffer.from(file.text, "utf8"), file.path, {
      mtime: new Date("1980-01-01T00:00:00.000Z"),
      mode: 0o100644,
      compress: true,
    });
  }
  archive.end({ forceZip64Format: false, comment: "" });
  const chunks: Buffer[] = [];
  archive.outputStream.on("data", (chunk: Buffer) => chunks.push(chunk));
  await new Promise<void>((resolve) => archive.outputStream.on("end", resolve));
  return Buffer.concat(chunks);
}

async function removeBucketObjects(
  storage: FixtureStorage,
  bucketName: string,
  prefixes: string[],
) {
  const bucket = storage.from(bucketName);
  async function filesBelow(prefix: string): Promise<string[]> {
    const files: string[] = [];
    for (let offset = 0; ; offset += 100) {
      const result = await bucket.list(prefix, {
        limit: 100,
        offset,
        sortBy: { column: "name", order: "asc" },
      });
      if (result.error) throw result.error;
      const entries = result.data ?? [];
      for (const entry of entries) {
        const path = `${prefix}/${entry.name}`;
        if (entry.id) files.push(path);
        else files.push(...(await filesBelow(path)));
      }
      if (entries.length < 100) break;
    }
    return files;
  }
  for (const prefix of prefixes) {
    const platformSkillPrefix = /^platform\/skills\/[0-9a-f-]{36}$/.test(prefix);
    const fixtureId = prefix.startsWith("web-scrape/")
      ? prefix.slice("web-scrape/".length)
      : prefix;
    if (
      !platformSkillPrefix &&
      (!UUID.test(fixtureId) || (prefix !== fixtureId && prefix !== `web-scrape/${fixtureId}`))
    ) {
      throw new Error("Refusing Storage cleanup for an invalid fixture prefix.");
    }
    const files = await filesBelow(prefix);
    for (let offset = 0; offset < files.length; offset += 100) {
      const removed = await bucket.remove(files.slice(offset, offset + 100));
      if (removed.error) throw removed.error;
    }
    if ((await filesBelow(prefix)).length) throw new Error("Storage cleanup verification failed.");
  }
}

export async function removeFixtureStorageObjects(
  storage: FixtureStorage,
  institutionIds: string[],
) {
  await removeBucketObjects(storage, "knowledge-files", institutionIds);
  await removeBucketObjects(storage, "skill-packages", institutionIds);
  await removeBucketObjects(
    storage,
    "web-scrape-files",
    institutionIds.map((id) => `web-scrape/${id}`),
  );
}

export function platformE2EEnabled() {
  const cleanupReady =
    (process.env.RUN_PLATFORM_E2E_CLEANUP === "true" && Boolean(process.env.SUPABASE_DB_URL)) ||
    process.env.RUN_PLATFORM_E2E_OPERATOR_CLEANUP === "true";
  return (
    process.env.RUN_PLATFORM_E2E === "true" &&
    process.env.SUPABASE_TEST_TARGET_CONFIRMED === "true" &&
    Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL) &&
    Boolean(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) &&
    Boolean(process.env.SUPABASE_SECRET_KEY) &&
    Boolean(process.env.SUPABASE_TEST_PROJECT_REF) &&
    cleanupReady
  );
}

function requireConfirmedTarget() {
  if (!platformE2EEnabled()) {
    throw new Error(
      "Platform E2E requires explicit run, cleanup, confirmed-target flags and development Supabase credentials.",
    );
  }
  const ref = process.env.SUPABASE_TEST_PROJECT_REF!;
  const apiUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  validateSupabaseApiTarget({ ref, apiUrl });
  if (process.env.RUN_PLATFORM_E2E_CLEANUP === "true" && process.env.SUPABASE_DB_URL) {
    validateSupabaseTargets({ ref, apiUrl, databaseUrl: process.env.SUPABASE_DB_URL });
  }
}

async function cleanupDatabase(institutionIds: string[]) {
  if (!institutionIds.length) return;
  validateSupabaseTargets({
    ref: process.env.SUPABASE_TEST_PROJECT_REF!,
    apiUrl: process.env.NEXT_PUBLIC_SUPABASE_URL!,
    databaseUrl: process.env.SUPABASE_DB_URL!,
  });
  if (!institutionIds.every((id) => UUID.test(id)))
    throw new Error("Refusing cleanup for an invalid institution UUID.");
  const ids = institutionIds.map((id) => `'${id}'::uuid`).join(",");
  const sql = `begin;
alter table public.audit_events disable trigger audit_events_reject_mutation;
delete from public.audit_events where institution_id = any(array[${ids}]);
alter table public.audit_events enable trigger audit_events_reject_mutation;
delete from public.skill_package_cleanup_jobs where institution_id = any(array[${ids}]);
delete from storage.objects where (storage.foldername(name))[1] = any(array[${ids}]::text[]);
delete from public.institutions where id = any(array[${ids}]);
do $$ begin if exists(select 1 from public.institutions where id = any(array[${ids}])) then raise exception 'institution cleanup incomplete'; end if;
if exists(select 1 from storage.objects where (storage.foldername(name))[1] = any(array[${ids}]::text[])) then raise exception 'storage cleanup incomplete'; end if; end $$;
commit;`;
  await execFileAsync("psql", [
    process.env.SUPABASE_DB_URL!,
    "--set",
    "ON_ERROR_STOP=1",
    "--command",
    sql,
  ]);
}

export async function createPlatformFixture() {
  requireConfirmedTarget();
  const tag = crypto.randomUUID();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
  const admin = createClient<Database>(url, process.env.SUPABASE_SECRET_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const userIds: string[] = [];
  const institutionIds: string[] = [];
  const platformSkillIds: string[] = [];
  const mcpConnectionIds: string[] = [];
  const storagePrefixes: string[] = [];
  let platformAgentId: string | null = null;
  const filesDirectory = await mkdtemp(path.join(tmpdir(), `gov-agent-${tag}-`));

  const files = {
    txt: path.join(filesDirectory, "layanan.txt"),
    markdown: path.join(filesDirectory, "layanan.md"),
    pdf: path.join(filesDirectory, "layanan.pdf"),
    html: path.join(filesDirectory, "layanan.html"),
    png: path.join(filesDirectory, "layanan.png"),
    jpeg: path.join(filesDirectory, "layanan.jpeg"),
    webp: path.join(filesDirectory, "layanan.webp"),
    docx: path.join(filesDirectory, "layanan.docx"),
    xlsx: path.join(filesDirectory, "layanan.xlsx"),
    pptx: path.join(filesDirectory, "layanan.pptx"),
  };
  const ctDocx = `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const docXml = `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Layanan ${tag}</w:t></w:r></w:p></w:body></w:document>`;
  const ctXlsx = `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`;
  const xlXml = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Data" sheetId="1"/></sheets></workbook>`;
  const ctPptx = `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`;
  const pptXml = `<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst/></p:presentation>`;
  await Promise.all([
    writeFile(files.txt, `Layanan Task 16 ${tag}\nSyarat: identitas warga.`),
    writeFile(files.markdown, `# Layanan Task 16\n\nReferensi ${tag}.`),
    writeFile(
      files.pdf,
      `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 58>>stream\nBT /F1 12 Tf 20 100 Td (Layanan publik Task 16 ${tag}) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF`,
    ),
    writeFile(
      files.html,
      `<!DOCTYPE html><html><head><title>Layanan ${tag}</title></head><body><p>Layanan publik Task 16 ${tag}</p></body></html>`,
    ),
    writeFile(files.png, makePng()),
    writeFile(files.jpeg, makeJpeg()),
    writeFile(files.webp, makeWebp()),
    makeOfficeDoc("word/document.xml", docXml, ctDocx).then((b) => writeFile(files.docx, b)),
    makeOfficeDoc("xl/workbook.xml", xlXml, ctXlsx).then((b) => writeFile(files.xlsx, b)),
    makeOfficeDoc("ppt/presentation.xml", pptXml, ctPptx).then((b) => writeFile(files.pptx, b)),
  ]);

  const emails = {
    platform: `task16-platform-${tag}@example.com`,
    tenantA: `task16-tenant-a-${tag}@example.com`,
    tenantB: `task16-tenant-b-${tag}@example.com`,
  };
  // The platform actor is the only initial product fixture. Tenant users,
  // institutions, memberships, and all domain state are created by the journey.
  const created = await admin.auth.admin.createUser({
    email: emails.platform,
    password: PASSWORD,
    email_confirm: true,
  });
  if (created.error) throw created.error;
  userIds.push(created.data.user.id);
  const role = await admin
    .from("profiles")
    .update({ global_role: "platform_admin" })
    .eq("id", userIds[0]);
  if (role.error) throw role.error;
  const agentResult = await admin.from("agents").select("id").eq("id", GLOBAL_AGENT_ID).single();
  if (agentResult.error) throw agentResult.error;
  platformAgentId = agentResult.data.id;
  async function browserClient(email: string): Promise<SupabaseClient<Database>> {
    const client = createClient<Database>(url, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const result = await client.auth.signInWithPassword({ email, password: PASSWORD });
    if (result.error) throw result.error;
    return client;
  }

  async function commitSkillRevision(
    agentId: string,
    institutionId: string | null,
    actorId: string,
    input: {
      name: string;
      description: string;
      instructions?: string;
      source?: string;
      rootChecksum?: string;
      fileManifest?: Array<{
        path: string;
        mime_type: string;
        byte_size: number;
        checksum: string;
        is_text: boolean;
        storage_key: string;
      }>;
    },
    skillId?: string,
    expectedLockVersion?: number,
    ownerScope: ResourceScope = "institution",
  ) {
    const context =
      ownerScope === "platform"
        ? { portal: "platform" as const, contextInstitutionId: null, contextInstitutionSlug: null }
        : {
            portal: "workspace" as const,
            contextInstitutionId: institutionId ?? null,
            contextInstitutionSlug: null,
          };
    let contextInstitutionSlug: string | null = null;
    if (context.portal === "workspace" && context.contextInstitutionId) {
      const { data: institution } = await admin
        .from("institutions")
        .select("slug")
        .eq("id", context.contextInstitutionId)
        .single();
      contextInstitutionSlug = institution?.slug ?? null;
    }
    const { error, data } = await rpcCall(admin, "commit_skill_revision", {
      p_actor_id: actorId,
      p_portal: context.portal,
      p_context_institution_id: context.contextInstitutionId,
      p_context_institution_slug: contextInstitutionSlug,
      p_agent_id: agentId,
      p_skill_id: skillId ?? null,
      p_expected_lock_version: expectedLockVersion ?? 0,
      p_name: input.name,
      p_description: input.description,
      p_instructions: input.instructions ?? "",
      p_source: input.source ?? "manual",
      p_root_checksum: input.rootChecksum ?? "0".repeat(64),
      p_file_manifest: input.fileManifest ?? [
        {
          path: "SKILL.md",
          mime_type: "text/markdown",
          byte_size: 10,
          checksum: "0".repeat(64),
          is_text: true,
          storage_key: `${ownerScope === "platform" ? "platform" : institutionId}/${agentId}/test.md`,
        },
      ],
    }).retry(false);
    if (error) throw error;
    const row = (data ?? {}) as Record<string, unknown>;
    return {
      ...row,
      skill_id: row.skill_id as string,
      revision_id: (row.revision_id ?? row.package_revision_id) as string,
      package_id: row.package_id as string,
      publication_status: row.publication_status as string,
      lock_version: row.lock_version as number,
    };
  }

  async function setSkillPublication(
    skillId: string,
    actorId: string,
    lockVersion: number,
    targetStatus: "published" | "unpublished",
  ) {
    const { error, data } = await rpcCall(admin, "set_skill_publication", {
      p_actor_id: actorId,
      p_skill_id: skillId,
      p_expected_lock_version: lockVersion,
      p_target_status: targetStatus,
    }).retry(false);
    if (error) throw error;
    return data as { lock_version: number; publication_status: string };
  }

  async function readPublishedRuntimeSkill(skillId: string) {
    const result = await admin
      .from("skills")
      .select("id,package_revision_id,instructions,publication_status,archived_at")
      .eq("id", skillId)
      .eq("publication_status", "published")
      .is("archived_at", null)
      .single();
    if (result.error) throw result.error;
    return result.data;
  }

  return {
    tag,
    admin,
    emails,
    password: PASSWORD,
    userIds,
    institutionIds,
    platformSkillIds,
    mcpConnectionIds,
    storagePrefixes,
    platformAgentId,
    slugs: { tenantA: `task16-a-${tag}`, tenantB: `task16-b-${tag}` },
    files,
    browserClient,
    commitSkillRevision,
    setSkillPublication,
    readPublishedRuntimeSkill,
    createPlatformSkill: (input: { name: string; published: boolean }) => {
      const fn = (async () => {
        if (!platformAgentId) throw new Error("Platform agent not initialized");
        const skillId = crypto.randomUUID();
        const result = await commitSkillRevision(
          platformAgentId,
          null,
          userIds[0],
          { name: input.name, description: "Platform-scope skill" },
          skillId,
          0,
          "platform",
        );
        platformSkillIds.push(result.skill_id);
        const storagePrefix = `platform/skills/${result.skill_id}`;
        storagePrefixes.push(storagePrefix);
        if (input.published) {
          await setSkillPublication(result.skill_id, userIds[0], result.lock_version, "published");
        }
        return { skillId: result.skill_id, revisionId: result.revision_id, storagePrefix };
      })();
      return fn;
    },
    createProgressiveDisclosureSkill: (input: {
      name: string;
      description?: string;
      instructions?: string;
      resources?: Array<{ path: string; text: string }>;
      published?: boolean;
    }) => {
      const fn = (async () => {
        if (!platformAgentId) throw new Error("Platform agent not initialized");
        const skillId = crypto.randomUUID();
        const instructions = input.instructions ?? "Gunakan referensi resmi Skill ini.";
        const skillMarkdown = `---\nname: ${input.name}\ndescription: ${input.description ?? "Skill untuk uji progressive disclosure."}\n---\n${instructions}\n`;
        const entries = [{ path: "SKILL.md", text: skillMarkdown }, ...(input.resources ?? [])];
        const storagePrefix = `platform/skills/${skillId}`;
        const fileManifest = entries.map((entry) => {
          const bytes = Buffer.from(entry.text, "utf8");
          return {
            path: entry.path,
            mime_type: entry.path.endsWith(".md") ? "text/markdown" : "text/plain",
            byte_size: bytes.byteLength,
            checksum: createHash("sha256").update(bytes).digest("hex"),
            is_text: true,
            storage_key: `${storagePrefix}/${entry.path}`,
          };
        });
        for (const entry of entries) {
          const upload = await admin.storage.from("skill-packages").upload(
            `${storagePrefix}/${entry.path}`,
            new Blob([Buffer.from(entry.text, "utf8")], {
              type: entry.path.endsWith(".md") ? "text/markdown" : "text/plain",
            }),
            {
              contentType: entry.path.endsWith(".md") ? "text/markdown" : "text/plain",
              upsert: true,
            },
          );
          if (upload.error) throw upload.error;
        }
        const rootChecksum = createHash("sha256")
          .update(
            fileManifest
              .map((file) => `${file.path}\0${file.checksum}\0${file.byte_size}\n`)
              .sort()
              .join(""),
          )
          .digest("hex");
        const result = await commitSkillRevision(
          platformAgentId,
          null,
          userIds[0],
          {
            name: input.name,
            description: input.description ?? "Skill untuk uji progressive disclosure.",
            instructions,
            source: "import",
            rootChecksum,
            fileManifest,
          },
          skillId,
          0,
          "platform",
        );
        platformSkillIds.push(result.skill_id);
        storagePrefixes.push(storagePrefix);
        let publicationStatus = result.publication_status;
        if (input.published !== false) {
          const published = await setSkillPublication(
            result.skill_id,
            userIds[0],
            result.lock_version,
            "published",
          );
          publicationStatus = published.publication_status;
        }
        return {
          skillId: result.skill_id,
          revisionId: result.revision_id,
          storagePrefix,
          lockVersion: result.lock_version,
          publicationStatus,
        };
      })();
      return fn;
    },
    createMcpConnection: (input: {
      scope: ResourceScope;
      name: string;
      status: "healthy" | "unhealthy";
      tools: Array<{ name: string; active: boolean; capabilityMetadata?: Record<string, unknown> }>;
      endpoint?: string;
    }) => {
      const fn = (async () => {
        const institutionId = input.scope === "institution" ? institutionIds[0] : null;
        const portal = input.scope === "platform" ? "platform" : "workspace";
        let contextInstitutionSlug: string | null = null;
        if (institutionId) {
          const { data: institution } = await admin
            .from("institutions")
            .select("slug")
            .eq("id", institutionId)
            .single();
          contextInstitutionSlug = institution?.slug ?? null;
        }
        const connResult = await rpcCall(admin, "create_mcp_connection", {
          p_actor_id: userIds[0],
          p_portal: portal,
          p_context_institution_id: institutionId ?? null,
          p_context_institution_slug: contextInstitutionSlug,
          p_name: input.name,
          p_endpoint: input.endpoint ?? "http://127.0.0.1:3100/mcp",
          p_reference_adapter: true,
          p_auth_type: "none",
          p_encrypted_credential: null,
          p_credential_iv: null,
          p_credential_tag: null,
        }).retry(false);
        if (connResult.error) throw connResult.error;
        const connectionId = connResult.data as string;
        mcpConnectionIds.push(connectionId);
        const toolsPayload = input.tools.map((t) => ({
          name: t.name,
          description: `Tool ${t.name}`,
          inputSchema: { type: "object", properties: {} },
          is_active: t.active,
          ...(t.capabilityMetadata !== undefined
            ? { capabilityMetadata: t.capabilityMetadata }
            : {}),
        }));
        const healthPayload = { status: input.status, checked_at: new Date().toISOString() };
        const discResult = await rpcCall(admin, "replace_mcp_discovery", {
          p_actor_id: userIds[0],
          p_connection_id: connectionId,
          p_tools: toolsPayload,
          p_health: healthPayload,
        }).retry(false);
        if (discResult.error) throw discResult.error;
        await rpcCall(admin, "record_mcp_health", {
          p_actor_id: userIds[0],
          p_connection_id: connectionId,
          p_status: input.status,
          p_health_metadata: healthPayload,
        }).retry(false);
        const toolIds: string[] = [];
        for (const tool of input.tools) {
          const { data: toolsList } = await admin
            .from("mcp_tools")
            .select("id")
            .eq("connection_id", connectionId)
            .eq("name", tool.name);
          if (toolsList) {
            for (const t of toolsList) {
              toolIds.push(t.id);
              if (!tool.active) {
                await rpcCall(admin, "set_mcp_tool_active", {
                  p_actor_id: userIds[0],
                  p_connection_id: connectionId,
                  p_tool_id: t.id,
                  p_is_active: false,
                }).retry(false);
              }
            }
          }
        }
        return { connectionId, toolIds };
      })();
      return fn;
    },
    async createInstitutionAdmin(email: string, institutionId: string) {
      const users = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (users.error) throw users.error;
      let user = users.data.users.find((candidate) => candidate.email === email);
      if (!user) {
        const created = await admin.auth.admin.createUser({
          email,
          password: PASSWORD,
          email_confirm: true,
        });
        if (created.error) throw created.error;
        user = created.data.user;
      }
      if (!userIds.includes(user.id)) userIds.push(user.id);
      const updated = await admin.auth.admin.updateUserById(user.id, {
        password: PASSWORD,
        email_confirm: true,
      });
      if (updated.error) throw updated.error;
      const profile = await admin.from("profiles").upsert({ id: user.id, email });
      if (profile.error) throw profile.error;
      const deactivated = await admin
        .from("institution_members")
        .update({ status: "inactive" })
        .eq("user_id", user.id)
        .eq("status", "active")
        .neq("institution_id", institutionId);
      if (deactivated.error) throw deactivated.error;
      const membership = await admin.from("institution_members").upsert(
        {
          institution_id: institutionId,
          user_id: user.id,
          role: "institution_admin",
          status: "active",
        },
        { onConflict: "institution_id,user_id" },
      );
      if (membership.error) throw membership.error;
      return user.id;
    },
    async cleanup() {
      try {
        await removeFixtureStorageObjects(admin.storage, institutionIds);
        await removeBucketObjects(admin.storage, "skill-packages", storagePrefixes);
        if (process.env.RUN_PLATFORM_E2E_CLEANUP === "true" && process.env.SUPABASE_DB_URL) {
          await cleanupDatabase(institutionIds);
          if (platformSkillIds.length || mcpConnectionIds.length) {
            const platformTables: string[] = [];
            if (platformSkillIds.length) {
              platformTables.push(
                `delete from public.skills where id = any(array[${platformSkillIds.map((id) => `'${id}'::uuid`).join(",")}]);`,
              );
              platformTables.push(
                `delete from public.skill_packages where skill_id = any(array[${platformSkillIds.map((id) => `'${id}'::uuid`).join(",")}]);`,
              );
            }
            if (mcpConnectionIds.length) {
              platformTables.push(
                `delete from public.mcp_tools where connection_id = any(array[${mcpConnectionIds.map((id) => `'${id}'::uuid`).join(",")}]);`,
              );
              platformTables.push(
                `delete from public.mcp_connections where id = any(array[${mcpConnectionIds.map((id) => `'${id}'::uuid`).join(",")}]);`,
              );
            }
            if (platformTables.length) {
              const sql = `begin;\n${platformTables.join("\n")}\ncommit;`;
              await execFileAsync("psql", [
                process.env.SUPABASE_DB_URL,
                "--set",
                "ON_ERROR_STOP=1",
                "--command",
                sql,
              ]);
            }
          }
          if (platformAgentId) {
            const deletedAgent = await admin.from("agents").delete().eq("id", platformAgentId);
            if (deletedAgent.error) throw deletedAgent.error;
          }
          for (const id of userIds) {
            if (!UUID.test(id)) throw new Error("Refusing cleanup for an invalid user UUID.");
            const deleted = await admin.auth.admin.deleteUser(id);
            if (deleted.error) throw deleted.error;
          }
          const remaining = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
          if (remaining.error) throw remaining.error;
          if (remaining.data.users.some(({ id }) => userIds.includes(id)))
            throw new Error("Auth cleanup incomplete.");
        } else {
          console.warn(
            JSON.stringify({
              event: "PLATFORM_E2E_OPERATOR_CLEANUP_REQUIRED",
              projectRef: process.env.SUPABASE_TEST_PROJECT_REF,
              tag,
              institutionIds,
              userIds,
              platformSkillIds,
              mcpConnectionIds,
            }),
          );
        }
      } finally {
        await rm(filesDirectory, { recursive: true, force: true });
      }
    },
  };
}

export async function login(page: Page, email: string, password = PASSWORD) {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Masuk" }).click();
    try {
      await expect(page).not.toHaveURL(/\/login(?:\?|$)/, { timeout: 30_000 });
      return;
    } catch (error) {
      lastError = error;
      if (attempt < 2) await page.waitForTimeout(2_000 * (attempt + 1));
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Login gagal setelah beberapa percobaan.");
}

export async function waitForSourceStatus(page: Page, title: string, expected = "Siap") {
  const source = page
    .getByText(title, { exact: true })
    .first()
    .locator("xpath=ancestor::*[self::tr or @data-slot='card'][1]");
  await expect(
    source,
    `Source ${title} did not reach ${expected}; visible state: ${await source.textContent().catch(() => "not rendered")}`,
  ).toContainText(new RegExp(expected, "i"), { timeout: 60_000 });
}

export function platformScopeEnabled(): boolean {
  return process.env.RUN_PLATFORM_SCOPE_TESTS === "true";
}

export function govAgentE2EEnv(): { ready: boolean; reason: string } {
  const missing = [] as string[];
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
    missing.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  if (!process.env.SUPABASE_SECRET_KEY) missing.push("SUPABASE_SECRET_KEY");
  if (!process.env.SUPABASE_TEST_PROJECT_REF) missing.push("SUPABASE_TEST_PROJECT_REF");
  if (missing.length) {
    return { ready: false, reason: `Gov-Agent E2E env missing: ${missing.join(", ")}` };
  }
  return { ready: true, reason: "" };
}

export async function createGovAgentConversationViaAPI(
  baseURL: string,
): Promise<{ conversationId: string; response: Response }> {
  const res = await fetch(`${baseURL}/api/gov-agent/conversations/current`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
  });
  if (!res.ok) throw new Error(`Gov-Agent conversation API returned ${res.status}`);
  const data = await res.json();
  return { conversationId: data.conversationId as string, response: res };
}

const GLOBAL_AGENT_ID = "00000000-0000-4000-8000-000000000001";
const KNOWLEDGE_SNAPSHOT_BUCKET = "knowledge-files";
const hex64 = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");

export type KnowledgeLifecycleControl = {
  seedEditableSource(
    kind: "file" | "text" | "web",
    title: string,
    markdown: string,
  ): Promise<{ sourceId: string; detailUrl: string; email: string; institutionId: string }>;
  pauseIndex(jobId: string): Promise<void>;
  completeIndex(jobId: string): Promise<void>;
  completeLatestIndex(sourceId: string): Promise<void>;
  latestIndexJobId(sourceId: string): Promise<string>;
  failIndex(jobId: string, code: string): Promise<void>;
  readPointers(sourceId: string): Promise<{
    latestRevisionId: string | null;
    activeRevisionId: string | null;
  }>;
  readServingText(sourceId: string): Promise<string | null>;
  readMappingStates(
    sourceId: string,
  ): Promise<Array<{ state: string; revision_id: string | null }>>;
  awaitMappingDeletion(sourceId: string): Promise<void>;
};

type TenantInfo = {
  email: string;
  userId: string;
  institutionId: string;
  slug: string;
};

/**
 * Lifecycle controls for the inline-editing browser journeys. The control
 * creates ONE tenant (user + institution + membership) on first use and reuses
 * it for every source it seeds, so a same-title re-upload lands in the same
 * institution like the real system. Every source-keyed helper resolves the
 * institution from the SOURCE ROW (`select institution_id from
 * knowledge_sources where id = sourceId`) so any number of sources work no
 * matter which tenant created them. The control seeds complete snapshot
 * sources and simulates the worker's index activation/failure/delete
 * deterministically so browser journeys never depend on the real LightRAG
 * adapter or the parse worker (except the upload/review journey, which is
 * separately skip-guarded).
 */
export function createKnowledgeLifecycleControl(
  fixture: PlatformFixture,
): KnowledgeLifecycleControl {
  const { admin, userIds, institutionIds } = fixture;
  const pausedJobs = new Set<string>();
  const workerId = `fixture-worker-${fixture.tag}`;
  let tenant: TenantInfo | null = null;

  async function institutionForSource(sourceId: string): Promise<string> {
    const { data, error } = await admin
      .from("knowledge_sources")
      .select("institution_id")
      .eq("id", sourceId)
      .maybeSingle();
    if (error || !data) throw new Error(`Source ${sourceId} not found`);
    return data.institution_id;
  }

  async function ensureTenant(kind: "file" | "text" | "web"): Promise<TenantInfo> {
    if (tenant) return tenant;
    const suffix = crypto.randomUUID();
    const slug = `kedit-${suffix}`;
    const email = `kedit-${kind}-${suffix}@example.invalid`;
    const { data: created, error: userError } = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
    });
    if (userError) throw userError;
    const userId = created.user.id;
    userIds.push(userId);
    await admin.from("profiles").upsert({ id: userId, email });
    const { data: institution, error: institutionError } = await admin
      .from("institutions")
      .insert({
        name: `Knowledge Tenant ${suffix}`,
        slug,
        created_by: userId,
      })
      .select("id")
      .single();
    if (institutionError) throw institutionError;
    institutionIds.push(institution.id);
    await admin.from("institution_members").insert({
      institution_id: institution.id,
      user_id: userId,
      role: "institution_admin",
      status: "active",
    });
    tenant = { email, userId, institutionId: institution.id, slug };
    return tenant;
  }

  async function seedFileOrText(
    kind: "file" | "text",
    title: string,
    markdown: string,
    current: TenantInfo,
  ) {
    const sourceId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const checksum = createHash("sha256").update(markdown).digest("hex");
    const path = `${current.institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`;
    const upload = await admin.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .upload(path, new Blob([markdown], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });
    if (upload.error) throw upload.error;
    const sourceRow = {
      id: sourceId,
      institution_id: current.institutionId,
      kind,
      title,
      status: "ready" as const,
      is_active: true,
      serving_state: "serving" as const,
      created_by: current.userId,
      ...(kind === "file"
        ? { storage_path: `${current.institutionId}/${sourceId}/original.md` }
        : { content_text: markdown }),
    };
    const inserted = await (
      admin.from("knowledge_sources") as never as {
        insert(row: Record<string, unknown>): {
          select(c: string): {
            single(): Promise<{ data: { id: string } | null; error: { message: string } | null }>;
          };
        };
      }
    )
      .insert(sourceRow)
      .select("id")
      .single();
    if (inserted.error) throw inserted.error;
    if (kind === "file") {
      const original = await admin.storage
        .from(KNOWLEDGE_SNAPSHOT_BUCKET)
        .upload(
          `${current.institutionId}/${sourceId}/original.md`,
          new Blob([markdown], { type: "text/markdown" }),
          { contentType: "text/markdown", upsert: false },
        );
      if (original.error) throw original.error;
    }
    await admin.from("knowledge_source_revisions").insert({
      id: revisionId,
      institution_id: current.institutionId,
      source_id: sourceId,
      revision_number: 1,
      status: "ready",
      title_snapshot: title,
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_storage_path: path,
      content_checksum: checksum,
      serving_state: "serving",
      activated_at: new Date().toISOString(),
      created_by: current.userId,
    });
    await admin
      .from("knowledge_sources")
      .update({ latest_revision_id: revisionId, active_revision_id: revisionId })
      .eq("id", sourceId)
      .eq("institution_id", current.institutionId);
    await admin.from("knowledge_jobs").insert({
      institution_id: current.institutionId,
      source_id: sourceId,
      revision_id: revisionId,
      operation: "index_revision",
      status: "pending",
      max_attempts: 3,
    });
    return sourceId;
  }

  async function seedWeb(title: string, markdown: string, current: TenantInfo) {
    const canonicalUrl = `https://kedit-${crypto.randomUUID()}.example.go.id/doc`;
    const { data: jobId, error: jobError } = await admin.rpc("create_web_scrape_job", {
      p_actor_id: current.userId,
      p_portal: "workspace",
      p_context_institution_id: current.institutionId,
      p_context_institution_slug: current.slug,
      p_payload: {
        operation: "scrape",
        sourceUrl: canonicalUrl,
        options: { onlyMainContent: true },
      },
      p_key: crypto.randomUUID(),
      p_checksum: hex64(),
    });
    if (jobError) throw jobError;
    const { data: run } = await admin
      .from("web_scrape_runs")
      .select("id")
      .eq("job_id", jobId)
      .single();
    if (!run) throw new Error("Web promotion created no run");
    const { data: jobSpace } = await admin
      .from("web_scrape_jobs")
      .select("knowledge_space_id")
      .eq("id", jobId)
      .single();
    const spaceId = jobSpace?.knowledge_space_id;
    if (!spaceId) throw new Error("Web promotion job has no Space");
    const { data: item, error: itemError } = await admin
      .from("web_scrape_items")
      .insert({
        knowledge_space_id: spaceId,
        canonical_url: canonicalUrl,
      })
      .select("id")
      .single();
    if (itemError) throw itemError;
    const { data: candidate, error: candidateError } = await admin
      .from("web_scrape_item_revisions")
      .insert({
        knowledge_space_id: spaceId,
        item_id: item.id,
        run_id: run.id,
        attempt_id: run.id,
        job_id: jobId,
        canonical_url: canonicalUrl,
        final_url: canonicalUrl,
        media_type: "text/markdown",
        byte_size: markdown.length,
        raw_checksum: hex64(),
        normalized_checksum: hex64(),
        original_storage_key: `${spaceId}/candidates/${crypto.randomUUID()}/original.md`,
        normalized_storage_key: `${spaceId}/candidates/${crypto.randomUUID()}/normalized.md`,
        candidate_workspace_key: hex64(),
        candidate_document_key: hex64(),
        result_kind: "content",
        state: "needs_review",
      })
      .select("id")
      .single();
    if (candidateError) throw candidateError;

    const { data: sourceId, error: resolveError } = await admin.rpc(
      "find_or_create_web_scrape_source",
      {
        p_actor_id: current.userId,
        p_portal: "workspace",
        p_context_institution_id: current.institutionId,
        p_context_institution_slug: current.slug,
        p_candidate_revision_id: candidate.id,
      },
    );
    if (resolveError) throw resolveError;

    const revisionId = crypto.randomUUID();
    const checksum = createHash("sha256").update(markdown).digest("hex");
    const revisionPath = `${current.institutionId}/${sourceId}/revisions/${revisionId}/${checksum}.md`;
    const uploaded = await admin.storage
      .from(KNOWLEDGE_SNAPSHOT_BUCKET)
      .upload(revisionPath, new Blob([markdown], { type: "text/markdown" }), {
        contentType: "text/markdown",
        upsert: false,
      });
    if (uploaded.error) throw uploaded.error;

    const { data: prepared, error: prepareError } = await admin.rpc(
      "prepare_web_scrape_promotion",
      {
        p_actor_id: current.userId,
        p_portal: "workspace",
        p_context_institution_id: current.institutionId,
        p_context_institution_slug: current.slug,
        p_candidate_revision_id: candidate.id,
        p_worker_id: workerId,
        p_revision_id: revisionId,
        p_title_snapshot: title,
        p_content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
        p_content_storage_path: revisionPath,
        p_content_checksum: checksum,
        p_lease_seconds: 90,
      },
    );
    if (prepareError) throw prepareError;
    const promotion = prepared?.[0];
    const jobIdFromPromotion = promotion.job_id;
    if (!jobIdFromPromotion) throw new Error("Web promotion produced no index job");
    await completeIndex(jobIdFromPromotion);
    // The worker indexes the promoted candidate: claim the indexing result for
    // the promoted job and complete it, mirroring the production index path so
    // the candidate is marked indexed exactly like the real promotion flow.
    const claimed = await admin.rpc("claim_web_scrape_index_result", {
      worker_id: workerId,
      lease_seconds: 90,
    });
    if (claimed.error) throw claimed.error;
    const claimedResult = Array.isArray(claimed.data)
      ? (claimed.data as unknown as Array<{ result_id: string; job_id: string }>).find(
          (row) => row.job_id === jobId,
        )
      : undefined;
    if (!claimedResult) throw new Error("Web promotion claimed no index result");
    const { error: indexError } = await admin.rpc("complete_web_scrape_result_index", {
      result_id: claimedResult.result_id,
      worker_id: workerId,
      p_workspace_key: hex64(),
      p_document_key: hex64(),
      p_content_checksum: checksum,
      p_pipeline_hash: hex64(),
    });
    if (indexError) throw indexError;
    return promotion.source_id;
  }

  async function completeIndex(jobId: string) {
    if (pausedJobs.has(jobId)) throw new Error(`Job ${jobId} is paused by the fixture`);
    const claimed = await admin
      .from("knowledge_jobs")
      .update({
        status: "processing",
        lease_owner: workerId,
        lease_expires_at: new Date(Date.now() + 30_000).toISOString(),
        started_at: new Date().toISOString(),
      })
      .eq("id", jobId)
      .eq("operation", "index_revision")
      .select("id,institution_id,source_id,revision_id")
      .single();
    if (claimed.error) throw claimed.error;
    const job = claimed.data;
    if (!job.revision_id) throw new Error(`Job ${jobId} has no revision`);
    const { data: revision, error: revisionError } = await admin
      .from("knowledge_source_revisions")
      .select("content_checksum")
      .eq("id", job.revision_id)
      .eq("institution_id", job.institution_id)
      .maybeSingle();
    if (revisionError) throw revisionError;
    const mappingId = crypto.randomUUID();
    const { error: mappingError } = await admin.from("lightrag_document_mappings").insert({
      id: mappingId,
      institution_id: job.institution_id,
      agent_id: GLOBAL_AGENT_ID,
      source_id: job.source_id,
      revision_id: job.revision_id,
      workspace_key: hex64(),
      document_key: hex64(),
      content_checksum: revision?.content_checksum ?? hex64(),
      pipeline_hash: hex64(),
      state: "processed",
    });
    if (mappingError) throw mappingError;
    const { data: activated, error: activateError } = await admin.rpc(
      "activate_lightrag_revision",
      {
        job_id: jobId,
        worker_id: workerId,
        expected_mapping_ids: [mappingId],
      },
    );
    if (activateError) throw activateError;
    if (!activated) throw new Error(`Job ${jobId} did not activate`);
  }

  async function latestIndexJobId(sourceId: string) {
    const institutionId = await institutionForSource(sourceId);
    const { data: job, error } = await admin
      .from("knowledge_jobs")
      .select("id")
      .eq("institution_id", institutionId)
      .eq("source_id", sourceId)
      .eq("operation", "index_revision")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (!job) throw new Error(`No index job found for source ${sourceId}`);
    return job.id;
  }

  async function completeLatestIndex(sourceId: string) {
    await completeIndex(await latestIndexJobId(sourceId));
  }

  async function failIndex(jobId: string, code: string) {
    if (pausedJobs.has(jobId)) throw new Error(`Job ${jobId} is paused by the fixture`);
    await admin
      .from("knowledge_jobs")
      .update({
        status: "processing",
        lease_owner: workerId,
        lease_expires_at: new Date(Date.now() + 30_000).toISOString(),
      })
      .eq("id", jobId)
      .eq("operation", "index_revision");
    const { error } = await admin.rpc("fail_knowledge_job", {
      job_id: jobId,
      worker_id: workerId,
      retryable: false,
      failure: { code, message: code },
    });
    if (error) throw error;
  }

  async function awaitMappingDeletion(sourceId: string) {
    const institutionId = await institutionForSource(sourceId);
    const { data: jobs, error } = await admin
      .from("knowledge_jobs")
      .select("id,mapping_id")
      .eq("institution_id", institutionId)
      .eq("source_id", sourceId)
      .eq("operation", "delete_document")
      .in("status", ["pending", "processing"]);
    if (error) throw error;
    for (const job of jobs ?? []) {
      if (!job.mapping_id) continue;
      await admin
        .from("knowledge_jobs")
        .update({
          status: "processing",
          lease_owner: workerId,
          lease_expires_at: new Date(Date.now() + 30_000).toISOString(),
        })
        .eq("id", job.id);
      const { error: completeError } = await admin.rpc("complete_lightrag_document_delete", {
        job_id: job.id,
        worker_id: workerId,
        mapping_id: job.mapping_id,
      });
      if (completeError) throw completeError;
    }
  }

  return {
    async seedEditableSource(kind, title, markdown) {
      const current = await ensureTenant(kind);
      const sourceId =
        kind === "web"
          ? await seedWeb(title, markdown, current)
          : await seedFileOrText(kind, title, markdown, current);
      return {
        sourceId,
        detailUrl: `/workspace/${current.slug}/knowledge/${sourceId}`,
        email: current.email,
        institutionId: current.institutionId,
      };
    },
    async pauseIndex(jobId) {
      pausedJobs.add(jobId);
    },
    completeIndex,
    completeLatestIndex,
    latestIndexJobId,
    failIndex,
    awaitMappingDeletion,
    async readPointers(sourceId) {
      const institutionId = await institutionForSource(sourceId);
      const { data, error } = await admin
        .from("knowledge_sources")
        .select("latest_revision_id,active_revision_id")
        .eq("id", sourceId)
        .eq("institution_id", institutionId)
        .single();
      if (error) throw error;
      return {
        latestRevisionId: data.latest_revision_id,
        activeRevisionId: data.active_revision_id,
      };
    },
    async readServingText(sourceId) {
      const institutionId = await institutionForSource(sourceId);
      const { data: source, error: sourceError } = await admin
        .from("knowledge_sources")
        .select("active_revision_id")
        .eq("id", sourceId)
        .eq("institution_id", institutionId)
        .single();
      if (sourceError) throw sourceError;
      if (!source.active_revision_id) return null;
      const { data: revision, error: revisionError } = await admin
        .from("knowledge_source_revisions")
        .select("content_storage_bucket,content_storage_path")
        .eq("id", source.active_revision_id)
        .eq("source_id", sourceId)
        .eq("institution_id", institutionId)
        .single();
      if (revisionError) throw revisionError;
      if (!revision.content_storage_path) return null;
      const { data: blob, error: downloadError } = await admin.storage
        .from(revision.content_storage_bucket ?? KNOWLEDGE_SNAPSHOT_BUCKET)
        .download(revision.content_storage_path);
      if (downloadError || !blob) return null;
      return await blob.text();
    },
    async readMappingStates(sourceId) {
      const institutionId = await institutionForSource(sourceId);
      const { data, error } = await admin
        .from("lightrag_document_mappings")
        .select("state,revision_id")
        .eq("institution_id", institutionId)
        .eq("source_id", sourceId);
      if (error) throw error;
      return data.map((row) => ({ state: row.state, revision_id: row.revision_id }));
    },
  };
}
