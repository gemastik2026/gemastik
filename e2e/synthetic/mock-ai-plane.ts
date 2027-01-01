import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import process from "node:process";

type JsonRecord = Record<string, unknown>;

interface MockEvent {
  type: string;
  detail?: string;
}

interface StoredDocument {
  workspaceKey: string;
  documentKey: string;
  filename: string;
  markdown: string;
  contentChecksum: string;
  pipelineHash: string;
}

interface ParseJob {
  workspaceKey: string;
  parseJobKey: string;
  filename: string;
  mediaType: string;
  inputChecksum: string;
  markdown: string;
  pipelineVersion: string;
}

interface MockOptions {
  runId: string;
  controlledPageBaseUrl: string;
}

export interface MockServer {
  url: string;
  events: MockEvent[];
  close: () => Promise<void>;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    request.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    request.on("error", reject);
  });
}

async function readJsonBody(request: IncomingMessage): Promise<JsonRecord> {
  const raw = (await readBody(request)).toString("utf8");
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

function sendText(
  response: ServerResponse,
  status: number,
  contentType: string,
  body: string,
): void {
  response.writeHead(status, { "content-type": contentType });
  response.end(body);
}

function parseMultipart(body: Buffer): { metadata: JsonRecord; file: Buffer } {
  const text = body.toString("latin1");
  const metadataHeader = text.indexOf('name="metadata"');
  let metadata: JsonRecord = {};
  if (metadataHeader >= 0) {
    const valueStart = text.indexOf("\r\n\r\n", metadataHeader);
    const valueEnd = text.indexOf("\r\n--", valueStart);
    if (valueStart >= 0 && valueEnd > valueStart) {
      const raw = Buffer.from(text.slice(valueStart + 4, valueEnd), "latin1").toString("utf8");
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isRecord(parsed)) metadata = parsed;
      } catch {
        metadata = {};
      }
    }
  }
  const fileHeader = text.indexOf('name="file"');
  let file: Buffer = Buffer.alloc(0);
  if (fileHeader >= 0) {
    const fileStart = text.indexOf("\r\n\r\n", fileHeader);
    const boundary = text.lastIndexOf("\r\n--");
    if (fileStart >= 0 && boundary > fileStart) {
      file = Buffer.from(body.subarray(fileStart + 4, boundary));
    }
  }
  return { metadata, file };
}

function extractToken(bytes: Buffer, fallback: string): string {
  const ascii = bytes.toString("latin1");
  const matches = ascii.match(/[A-Z0-9]+-SINTETIS-[A-Za-z0-9-]+/gi);
  if (matches && matches.length > 0) {
    const first = matches[0];
    if (first) return first.toUpperCase();
  }
  return fallback;
}

function parseJsonLoose(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const starts = [trimmed.indexOf("{"), trimmed.indexOf("[")].filter((value) => value >= 0);
    if (starts.length === 0) return null;
    const start = Math.min(...starts);
    const endChar = trimmed[start] === "{" ? "}" : "]";
    const end = trimmed.lastIndexOf(endChar);
    if (end <= start) return null;
    try {
      return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    } catch {
      return null;
    }
  }
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!isUnknownArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (isRecord(part) && typeof part["text"] === "string") return part["text"];
      if (isRecord(part) && typeof part["content"] === "string") return part["content"];
      return "";
    })
    .join("");
}

function toolNamesFrom(value: unknown): string[] {
  if (!isUnknownArray(value)) return [];
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    if (typeof entry["name"] === "string") return [entry["name"]];
    const fn = entry["function"];
    if (isRecord(fn) && typeof fn["name"] === "string") return [fn["name"]];
    return [];
  });
}

function nativeToolCall(name: string, args: JsonRecord): JsonRecord {
  return {
    id: `synthetic-tool-${randomUUID()}`,
    type: "function",
    function: { name, arguments: args },
  };
}

function isStatusToolName(name: string): boolean {
  const normalized = name.toLowerCase();
  return normalized.includes("lookup_status") || normalized.endsWith("get_application_status");
}

function statusLabel(status: string): string {
  const normalized = status.toLowerCase();
  if (["approved", "disetujui"].includes(normalized)) return "Disetujui";
  if (["rejected", "ditolak"].includes(normalized)) return "Ditolak";
  if (["pending", "submitted", "menunggu"].includes(normalized)) return "Menunggu";
  if (["in_progress", "under_review", "processing", "diproses"].includes(normalized)) {
    return "Sedang Diproses";
  }
  if (["responded", "ditanggapi"].includes(normalized)) return "Ditanggapi";
  return status;
}

function statusAnswer(content: string): string | null {
  const records: Array<{ ticket: string; status: string }> = [];
  const visit = (value: unknown, depth: number): void => {
    if (depth > 8 || value === null || value === undefined) return;
    if (typeof value === "string") {
      const parsed = parseJsonLoose(value);
      if (parsed !== null) visit(parsed, depth + 1);
      return;
    }
    if (isUnknownArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (!isRecord(value)) return;
    const ticketValue = value["ticket_number"] ?? value["nomor_tiket"];
    const statusValue = value["status"];
    if (typeof ticketValue === "string" && typeof statusValue === "string") {
      records.push({ ticket: ticketValue, status: statusValue });
    }
    for (const key of [
      "text",
      "content",
      "structuredContent",
      "data",
      "items",
      "result",
      "message",
      "output",
    ]) {
      if (key in value) visit(value[key], depth + 1);
    }
  };
  visit(content, 0);
  const record = records[0];
  if (!record) return null;
  return `Status permohonan ${record.ticket}: ${statusLabel(record.status)}.`;
}

function chooseOllamaResponse(body: JsonRecord, runId: string): JsonRecord {
  const messagesRaw = body["messages"];
  const messages: JsonRecord[] = isUnknownArray(messagesRaw) ? messagesRaw.filter(isRecord) : [];
  const tools = toolNamesFrom(body["tools"]);
  const last = messages.at(-1);
  const userMessages = messages.filter((entry) => entry["role"] === "user");
  const lastUser = userMessages.at(-1);
  const rawUserText = messageText(lastUser?.["content"]);
  const userText = rawUserText.split("\n\n[")[0]?.trim() ?? rawUserText.trim();
  const lowerUser = userText.toLowerCase();

  const final = (content: string): JsonRecord => ({
    message: { role: "assistant", content },
    done: true,
    done_reason: "stop",
    prompt_eval_count: 128,
    eval_count: 24,
  });
  const call = (name: string, args: JsonRecord): JsonRecord => ({
    message: {
      role: "assistant",
      content: "",
      tool_calls: [nativeToolCall(name, args)],
    },
    done: true,
    done_reason: "stop",
    prompt_eval_count: 128,
    eval_count: 24,
  });

  if (!isUnknownArray(body["tools"])) {
    for (const match of rawUserText.matchAll(
      /\[Hasil tool \d+: ([^\]]+)\]\n([\s\S]*?)\n\[\/Hasil tool \d+\]/g,
    )) {
      const toolName = match[1] ?? "";
      const output = match[2] ?? "";
      if (isStatusToolName(toolName)) {
        const answer = statusAnswer(output);
        if (answer) return final(answer);
      }
    }
    const parsed = parseJsonLoose(rawUserText);
    if (isRecord(parsed)) {
      if (typeof parsed["nomor_tiket"] === "string") {
        return final(
          `Permohonan ${stringValue(parsed["layanan"], "layanan")} berhasil dikirim dengan nomor tiket ${parsed["nomor_tiket"]}.`,
        );
      }
      if (typeof parsed["layanan"] === "string") {
        return final(
          `Layanan ${parsed["layanan"]} dari ${stringValue(parsed["instansi"], "instansi")} siap digunakan.`,
        );
      }
    }
    return final(rawUserText.trim().slice(0, 280) || `Layanan sintetis ${runId} siap membantu.`);
  }

  if (last && last["role"] === "tool") {
    const toolName =
      stringValue(last["tool_name"]) || stringValue(last["name"]) || stringValue(last["tool"]);
    const content = messageText(last["content"]);
    if (toolName === "search_services") {
      const parsed = parseJsonLoose(content);
      const items = isRecord(parsed) && isUnknownArray(parsed["items"]) ? parsed["items"] : [];
      const records = items.filter(isRecord);
      const pick =
        records.find((item) => {
          const name = stringValue(item["name"]).toLowerCase();
          if (lowerUser.includes("status")) return name.includes("status");
          if (lowerUser.includes("permohonan")) return name.includes("permohonan");
          if (lowerUser.includes("ktp")) return name.includes("ktp");
          if (lowerUser.includes("penelitian") || lowerUser.includes("kkn")) {
            return name.includes("penelitian");
          }
          return false;
        }) ?? records[0];
      if (pick && typeof pick["id"] === "string") {
        return call("offer_service", { serviceId: pick["id"] });
      }
      return final("Tidak ada layanan yang cocok pada katalog sintetis.");
    }
    if (toolName === "offer_service") {
      return final("Tawaran layanan sudah ditampilkan untuk Anda setujui.");
    }
    if (toolName === "knowledge_search") {
      const parsed = parseJsonLoose(content);
      const sections =
        isRecord(parsed) && isUnknownArray(parsed["sections"]) ? parsed["sections"] : [];
      for (const section of sections) {
        if (!isRecord(section)) continue;
        const claims = isUnknownArray(section["claims"]) ? section["claims"] : [];
        const claim = claims.find(isRecord);
        if (claim && typeof claim["id"] === "string") {
          return final(`Berdasarkan sumber resmi: [[${claim["id"]}]]`);
        }
      }
      if (isRecord(parsed) && typeof parsed["message"] === "string") {
        return final(parsed["message"]);
      }
      return final("Sumber resmi belum menjawab pertanyaan tersebut.");
    }
    if (toolName === "list_services") {
      const parsed = parseJsonLoose(content);
      const items =
        isRecord(parsed) && isUnknownArray(parsed["items"]) ? parsed["items"].filter(isRecord) : [];
      const names = items
        .map((item) => stringValue(item["name"]))
        .filter(Boolean)
        .join(", ");
      return final(names.length > 0 ? `Layanan tersedia: ${names}.` : "Belum ada layanan aktif.");
    }
    if (isStatusToolName(toolName)) {
      const answer = statusAnswer(content);
      return final(answer ?? "Status pengajuan belum dapat ditampilkan.");
    }
    return final("Permintaan tool selesai diproses.");
  }

  const allText = messages.map((entry) => messageText(entry["content"])).join("\n");
  const ticketMatch =
    /\b\d{3}\/PPID\/[A-Za-z]+\/\d{4}\b/.exec(rawUserText) ??
    /\b\d{3}\/PPID\/[A-Za-z]+\/\d{4}\b/.exec(allText);
  if (/cek status|status (?:permohonan|tiket)|lacak|tiket/i.test(userText)) {
    const statusTool = tools.find((name) => isStatusToolName(name));
    if (statusTool) {
      return call(statusTool, { ticket_number: ticketMatch?.[0] ?? "" });
    }
    if (tools.includes("search_services")) {
      return call("search_services", { query: "status ppid" });
    }
  }
  if (
    tools.includes("knowledge_search") &&
    /kebijakan|sintetis|sumber resmi|dokumen|apa isi|penanda/i.test(userText) &&
    !/ajukan|permohonan informasi|status/i.test(userText)
  ) {
    return call("knowledge_search", { query: userText.slice(0, 500) });
  }
  if (/ajukan|permohonan informasi/i.test(userText) && tools.includes("search_services")) {
    return call("search_services", { query: "permohonan informasi" });
  }
  if (/layanan apa|daftar layanan/i.test(userText) && tools.includes("list_services")) {
    return call("list_services", { limit: 25 });
  }
  return final("Baik, saya siap membantu.");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function tagNameOf(rawTag: string): string {
  const body = rawTag.startsWith("/") ? rawTag.slice(1) : rawTag;
  let end = 0;
  while (end < body.length) {
    const char = body.charAt(end);
    const alpha = (char >= "a" && char <= "z") || (char >= "A" && char <= "Z");
    const digit = char >= "0" && char <= "9";
    if (!alpha && !digit && char !== "-") break;
    end += 1;
  }
  return body.slice(0, end).toLowerCase();
}

function isClosingTagStart(lowerHtml: string, index: number): boolean {
  const char = lowerHtml.charAt(index);
  return (
    char === ">" || char === " " || char === "\t" || char === "\n" || char === "\r" || char === "/"
  );
}

function skipTagContent(html: string, lowerHtml: string, tagName: string, from: number): number {
  const marker = `</${tagName}`;
  let closingStart = lowerHtml.indexOf(marker, from);
  while (closingStart >= 0) {
    if (isClosingTagStart(lowerHtml, closingStart + marker.length)) {
      const closingEnd = html.indexOf(">", closingStart + marker.length);
      return closingEnd < 0 ? html.length : closingEnd + 1;
    }
    closingStart = lowerHtml.indexOf(marker, closingStart + 1);
  }
  return html.length;
}

function htmlToText(html: string): string {
  const lowerHtml = html.toLowerCase();
  let text = "";
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    if (open < 0) {
      text += html.slice(index);
      break;
    }
    text += html.slice(index, open);
    const close = html.indexOf(">", open + 1);
    if (close < 0) {
      text += html.slice(open);
      break;
    }
    const rawTag = html.slice(open + 1, close).trim();
    const tagName = tagNameOf(rawTag);
    if (!rawTag.startsWith("/") && (tagName === "script" || tagName === "style")) {
      index = skipTagContent(html, lowerHtml, tagName, close + 1);
      continue;
    }
    index = close + 1;
  }
  return text.replace(/\s+/g, " ").trim();
}

export async function startControlledPageServer(runId: string): Promise<MockServer> {
  const events: MockEvent[] = [];
  const token = `PUBLIK-SINTETIS-${runId.toUpperCase()}`;
  const safeRunId = escapeHtml(runId);
  const safeToken = escapeHtml(token);
  const html = [
    '<!doctype html><html lang="id"><head><meta charset="utf-8" />',
    "<title>Berita Kendali Sintetis " + safeRunId + "</title>",
    '<meta name="description" content="Halaman uji terkendali ' + safeToken + '" />',
    "</head><body><main>",
    "<h1>Berita Kendali Sintetis</h1>",
    "<p>Penanda halaman: " + safeToken + ".</p>",
    "<p>Konten ini disajikan oleh server halaman yang dikendalikan tim pengujian.</p>",
    "</main></body></html>",
  ].join("");
  const server = createServer((request, response) => {
    events.push({ type: "controlled_page", detail: request.url ?? "/" });
    sendText(response, 200, "text/html; charset=utf-8", html);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "0.0.0.0", () => {
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Port halaman kendali tidak tersedia");
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    events,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

export async function startMockAiPlane(options: MockOptions): Promise<MockServer> {
  const events: MockEvent[] = [];
  const documents: StoredDocument[] = [];
  const parseJobs = new Map<string, ParseJob>();
  const pipelineHash = sha256Hex(`synthetic-pipeline-${options.runId}`);
  const embeddingFingerprint = sha256Hex(`synthetic-embedding-${options.runId}`);
  const htmlFallback = `Berita kendali sintetis PUBLIK-SINTETIS-${options.runId.toUpperCase()}.`;

  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;
    const method = request.method ?? "GET";

    if (pathname === "/api/show" && method === "POST") {
      await readBody(request);
      sendJson(response, 200, { model_info: { "synthetic.context_length": 32_768 } });
      return;
    }
    if (pathname === "/api/tags" && method === "GET") {
      events.push({ type: "ollama_tags" });
      sendJson(response, 200, { models: [{ name: "synthetic-model" }] });
      return;
    }
    if (pathname === "/api/chat" && method === "POST") {
      const body = await readJsonBody(request);
      events.push({
        type: "ollama_chat",
        detail: isUnknownArray(body["tools"]) ? "agent" : "completion",
      });
      sendJson(response, 200, {
        model: stringValue(body["model"], "synthetic-model"),
        created_at: new Date().toISOString(),
        ...chooseOllamaResponse(body, options.runId),
      });
      return;
    }
    if (pathname === "/__events" && method === "GET") {
      sendJson(response, 200, { events });
      return;
    }
    if (pathname === "/__health" && method === "GET") {
      sendJson(response, 200, { status: "ok" });
      return;
    }
    if (pathname === "/ready" && method === "GET") {
      events.push({ type: "lightrag_ready" });
      sendJson(response, 200, {
        status: "ready",
        apiVersion: "1",
        pipelineHash,
        embedding: {
          model: "synthetic-embedding",
          dimensions: 1024,
          fingerprint: embeddingFingerprint,
        },
      });
      return;
    }
    const documentMatch = /^\/v1\/workspaces\/([a-f0-9]{64})\/documents(?:\/([a-f0-9]{64}))?$/.exec(
      pathname,
    );
    if (documentMatch) {
      const workspaceKey = documentMatch[1] ?? "";
      const documentKeyParam = documentMatch[2];
      if (method === "POST" && !documentKeyParam) {
        const body = await readBody(request);
        const { metadata, file } = parseMultipart(body);
        const documentKey = stringValue(metadata["documentKey"]);
        const filename = stringValue(metadata["filename"], "dokumen");
        const token = extractToken(file, `DOKUMEN-SINTETIS-${options.runId.toUpperCase()}`);
        const markdown = `# ${filename}\n\nDokumen sintetis memuat penanda ${token}.\n`;
        documents.push({
          workspaceKey,
          documentKey,
          filename,
          markdown,
          contentChecksum: stringValue(metadata["contentChecksum"], sha256Hex(file)),
          pipelineHash: stringValue(metadata["pipelineHash"], pipelineHash),
        });
        events.push({ type: "lightrag_upload", detail: documentKey });
        sendJson(response, 202, {
          apiVersion: "1",
          documentKey,
          status: "processed",
          replayed: false,
        });
        return;
      }
      if (method === "GET" && documentKeyParam) {
        const existing = documents.find(
          (entry) => entry.workspaceKey === workspaceKey && entry.documentKey === documentKeyParam,
        );
        sendJson(response, 200, {
          apiVersion: "1",
          documentKey: documentKeyParam,
          status: existing ? "processed" : "failed",
          contentChecksum: existing?.contentChecksum ?? sha256Hex(documentKeyParam),
          pipelineHash: existing?.pipelineHash ?? pipelineHash,
          failure: existing ? null : { code: "DOCUMENT_NOT_FOUND", retryable: false },
        });
        return;
      }
      if (method === "DELETE" && documentKeyParam) {
        const index = documents.findIndex(
          (entry) => entry.workspaceKey === workspaceKey && entry.documentKey === documentKeyParam,
        );
        if (index >= 0) documents.splice(index, 1);
        sendJson(response, 200, {
          apiVersion: "1",
          documentKey: documentKeyParam,
          status: "deleted",
          replayed: false,
        });
        return;
      }
    }
    if (/^\/v1\/workspaces\/[a-f0-9]{64}\/query\/stream$/.test(pathname) && method === "POST") {
      const body = await readJsonBody(request);
      const workspaceKey = pathname.split("/")[3] ?? "";
      const docs = documents.filter((entry) => entry.workspaceKey === workspaceKey);
      events.push({ type: "lightrag_query_stream", detail: stringValue(body["query"]) });
      const chunks = [
        {
          version: 1,
          type: "references",
          references: docs.slice(0, 100).map((entry, index) => ({
            referenceId: String(index + 1),
            documentKey: entry.documentKey,
          })),
        },
        ...(docs.length > 0
          ? [{ version: 1, type: "token", delta: "Ringkasan sumber sintetis." }]
          : []),
        { version: 1, type: "done", finishReason: docs.length > 0 ? "stop" : "no_evidence" },
      ];
      sendText(
        response,
        200,
        "application/x-ndjson; charset=utf-8",
        `${chunks.map((chunk) => JSON.stringify(chunk)).join("\n")}\n`,
      );
      return;
    }
    if (/^\/v1\/workspaces\/[a-f0-9]{64}\/retrieve$/.test(pathname) && method === "POST") {
      const body = await readJsonBody(request);
      const workspaceKey = pathname.split("/")[3] ?? "";
      const query = stringValue(body["query"]).toLowerCase();
      const limit = typeof body["limit"] === "number" ? body["limit"] : 12;
      const matching = documents.filter((entry) => entry.workspaceKey === workspaceKey);
      const selected = matching.filter((entry) => {
        const tokens = query
          .toLowerCase()
          .split(/[^a-z0-9-]+/)
          .filter((token) => token.length >= 8);
        return tokens.some((token) => entry.markdown.toLowerCase().includes(token));
      });
      const chosen = selected.length > 0 ? selected : matching;
      const chunks = chosen
        .flatMap((entry, entryIndex) => {
          const text = entry.markdown.replace(/\s+/g, " ").trim().slice(0, 2_000);
          return [0, 1].map((slot) => ({
            chunkId: `chunk-${entry.documentKey.slice(0, 12)}-${String(entryIndex)}-${String(slot)}`,
            documentKey: entry.documentKey,
            text,
          }));
        })
        .slice(0, limit)
        .map((chunk, index) => ({ ...chunk, rank: index }));
      events.push({ type: "lightrag_retrieve", detail: String(chunks.length) });
      sendJson(response, 200, { apiVersion: "1", chunks, dropped: 0 });
      return;
    }
    if (pathname === "/v1/knowledge/plan" && method === "POST") {
      await readJsonBody(request);
      events.push({ type: "lightrag_plan" });
      sendJson(response, 200, {
        apiVersion: "1",
        action: "finish",
        searches: [],
        reason: "bukti sintetis dianggap cukup",
      });
      return;
    }
    if (pathname === "/v1/knowledge/rerank" && method === "POST") {
      const body = await readJsonBody(request);
      const need = isRecord(body["need"]) ? body["need"] : {};
      const candidates = isUnknownArray(body["candidates"])
        ? body["candidates"].filter(isRecord)
        : [];
      const topK = typeof body["topK"] === "number" ? body["topK"] : 8;
      events.push({ type: "lightrag_rerank" });
      sendJson(response, 200, {
        apiVersion: "1",
        needId: stringValue(need["id"], "n1"),
        results: candidates.slice(0, topK).map((candidate, index) => ({
          id: stringValue(candidate["id"]),
          score: 1 - index * 0.01,
          rank: index,
        })),
      });
      return;
    }
    if (pathname === "/v1/knowledge/synthesize" && method === "POST") {
      const body = await readJsonBody(request);
      const evidence = isUnknownArray(body["evidence"]) ? body["evidence"].filter(isRecord) : [];
      const first = evidence[0];
      events.push({ type: "lightrag_synthesize" });
      const id = first ? stringValue(first["id"], "e1") : "e1";
      const text = first
        ? stringValue(first["text"], `Penanda sintetis ${options.runId}`).slice(0, 600)
        : `Penanda sintetis ${options.runId}`;
      sendJson(response, 200, {
        apiVersion: "1",
        sections: [{ heading: "Ringkasan", claims: [{ text, evidenceIds: [id] }] }],
        limitations: [],
      });
      return;
    }
    const parseJobsMatch =
      /^\/v1\/workspaces\/([a-f0-9]{64})\/parse-jobs(?:\/([a-f0-9]{64})(?:\/(manifest|artifacts\/markdown))?)?$/.exec(
        pathname,
      );
    if (parseJobsMatch) {
      const workspaceKey = parseJobsMatch[1] ?? "";
      const parseJobKey = parseJobsMatch[2];
      const suffix = parseJobsMatch[3];
      if (method === "POST" && !parseJobKey) {
        const body = await readBody(request);
        const { metadata, file } = parseMultipart(body);
        const key = stringValue(metadata["parseJobKey"]);
        const filename = stringValue(metadata["filename"], "dokumen.pdf");
        const mediaType = stringValue(metadata["mediaType"], "application/pdf");
        const inputChecksum = stringValue(metadata["inputChecksum"], sha256Hex(file));
        const token = extractToken(file, `DOKUMEN-SINTETIS-${options.runId.toUpperCase()}`);
        const markdown = `# ${filename}\n\nDokumen sintetis memuat penanda ${token}.\n`;
        parseJobs.set(key, {
          workspaceKey,
          parseJobKey: key,
          filename,
          mediaType,
          inputChecksum,
          markdown,
          pipelineVersion: pipelineHash,
        });
        events.push({ type: "parse_job_create", detail: key });
        sendJson(response, 202, {
          apiVersion: "1",
          parseJobKey: key,
          status: "completed",
          replayed: false,
          failure: null,
        });
        return;
      }
      if (parseJobKey && method === "GET" && !suffix) {
        const job = parseJobs.get(parseJobKey);
        sendJson(response, 200, {
          apiVersion: "1",
          parseJobKey,
          status: job ? "completed" : "failed",
          replayed: false,
          failure: job ? null : { code: "PARSE_JOB_NOT_FOUND", retryable: false },
        });
        return;
      }
      if (parseJobKey && method === "GET" && suffix === "manifest") {
        const job = parseJobs.get(parseJobKey);
        if (!job) {
          sendJson(response, 404, { code: "PARSE_JOB_NOT_FOUND", retryable: false });
          return;
        }
        events.push({ type: "parse_job_manifest" });
        const canonicalMediaType =
          job.mediaType === "application/pdf" ? "application/pdf" : job.mediaType;
        sendJson(response, 200, {
          apiVersion: "1",
          parseJobKey: job.parseJobKey,
          parserVersion: "synthetic-mineru-1",
          pipelineVersion: job.pipelineVersion,
          inputChecksum: job.inputChecksum,
          markdownChecksum: sha256Hex(job.markdown),
          canonicalMediaType,
          sectionCount: 1,
          statistics: {
            textLength: job.markdown.length,
            headingCount: 1,
            tableCount: 0,
            formulaCount: 0,
            visualDescriptionCount: 0,
          },
          artifacts: { markdown: "markdown", derivative: null },
          warnings: [],
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        });
        return;
      }
      if (parseJobKey && method === "GET" && suffix === "artifacts/markdown") {
        const job = parseJobs.get(parseJobKey);
        if (!job) {
          sendText(
            response,
            404,
            "application/json",
            JSON.stringify({ code: "PARSE_JOB_NOT_FOUND" }),
          );
          return;
        }
        events.push({ type: "parse_job_artifact" });
        sendText(response, 200, "text/markdown; charset=utf-8", job.markdown);
        return;
      }
      if (parseJobKey && method === "DELETE") {
        parseJobs.delete(parseJobKey);
        events.push({ type: "parse_job_delete" });
        sendJson(response, 200, {
          apiVersion: "1",
          parseJobKey,
          status: "deleted",
          replayed: false,
          failure: null,
        });
        return;
      }
    }
    if (pathname === "/v2/scrape" && method === "POST") {
      const body = await readJsonBody(request);
      const requestedUrl = stringValue(body["url"], options.controlledPageBaseUrl);
      let html = htmlFallback;
      try {
        const pageResponse = await fetch(
          `${options.controlledPageBaseUrl}/berita?source=${encodeURIComponent(requestedUrl)}`,
          { signal: AbortSignal.timeout(10_000) },
        );
        if (pageResponse.ok) {
          html = await pageResponse.text();
          events.push({ type: "controlled_page", detail: requestedUrl });
        }
      } catch {
        html = htmlFallback;
      }
      const text = htmlToText(html);
      const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? "Berita Kendali Sintetis";
      events.push({ type: "firecrawl_scrape", detail: requestedUrl });
      sendJson(response, 200, {
        success: true,
        data: {
          markdown: `# ${title}\n\n${text}\n`,
          html,
          rawHtml: html,
          links: [],
          images: [],
          metadata: {
            title,
            description: text.slice(0, 160),
            language: "id",
            statusCode: 200,
            contentType: "text/html",
            url: requestedUrl,
            sourceURL: requestedUrl,
          },
        },
      });
      return;
    }

    sendJson(response, 404, { error: "not_found", path: pathname });
  };

  const server = createServer((request, response) => {
    void handler(request, response).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!response.headersSent) sendJson(response, 500, { error: message });
      else response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "0.0.0.0", () => {
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Port mock AI tidak tersedia");
  process.stdout.write(`Mock AI Plane sintetis aktif di port ${String(address.port)}\n`);
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    events,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
