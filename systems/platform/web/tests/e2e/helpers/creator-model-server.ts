import http from "node:http";
import { createHash, randomUUID } from "node:crypto";

const PORT = 11435;
const MODEL = "qwen3:14b";

const CREATOR_TOOL_NAMES = [
  "ask_admin",
  "read_working_files",
  "apply_working_file_operations",
  "search_knowledge",
  "call_read_only_mcp",
  "define_test_cases",
  "run_validation",
  "run_behavioral_evaluation",
  "run_closed_sandbox_check",
  "report_ready",
];

const SCENARIO_PATTERN = /(E2E_(?:COLLABORATIVE|AUTOPILOT|INTERRUPT|STOP|PROVIDER_RETRY|WORKFLOW_PIN|MCP_GUARD|SANDBOX_UNAVAILABLE))\s+([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})/i;
const WORKFLOW_MARKER_PATTERN = /E2E_WORKFLOW_MARKER_[A-Za-z0-9_-]+/i;

type SessionState = { step: number };
const sessions = new Map<string, SessionState>();

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function respondJson(res: http.ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(data));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sectionAfter(content: string, label: string): string | null {
  const marker = `UNTRUSTED_DATA ${label}\n`;
  const start = content.indexOf(marker);
  if (start === -1) return null;
  const from = start + marker.length;
  const next = content.indexOf("UNTRUSTED_DATA ", from);
  const raw = next === -1 ? content.slice(from) : content.slice(from, next);
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function parseSection<T>(content: string, label: string): T | null {
  const raw = sectionAfter(content, label);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

type FixtureWorkingFile = {
  path: string;
  mimeType: string;
  byteSize: number;
  checksum: string;
  isText: boolean;
  text: string | null;
};

function findFile(files: FixtureWorkingFile[], path: string): FixtureWorkingFile | undefined {
  const key = path.toLocaleLowerCase("en-US");
  return files.find((file) => file.path.toLocaleLowerCase("en-US") === key);
}

function updateOperation(files: FixtureWorkingFile[], path: string, text: string) {
  const target = findFile(files, path);
  if (!target) {
    throw new Error(`Fixture model server cannot update missing working file ${path}`);
  }
  return { id: randomUUID(), kind: "update", path, beforeChecksum: target.checksum, text };
}

function createOperation(path: string, text: string, mimeType = "text/markdown") {
  return { id: randomUUID(), kind: "create", path, text, mimeType };
}

function toolCall(name: string, argumentsValue: Record<string, unknown>) {
  return { function: { name, arguments: argumentsValue } };
}

function chatResponse(
  content: string,
  toolCalls: Array<{ function: { name: string; arguments: unknown } }>,
) {
  return {
    message: {
      role: "assistant",
      content,
      tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
    },
    total_duration: 1_000_000,
    prompt_eval_count: 12,
    eval_count: 6,
  };
}

function skillMarkdown(name: string) {
  return [
    "---",
    `name: ${name}`,
    "description: Menjawab layanan informasi PPID.",
    "---",
    "Gunakan sumber resmi PPID untuk menjawab.",
  ].join("\n");
}

function defaultSkillMarkdown(name: string) {
  return [
    "---",
    `name: ${name}`,
    "description: Skill untuk membantu warga.",
    "---",
    "Jawab ringkas dan faktual.",
  ].join("\n");
}

function testCaseFixture(id: string) {
  return {
    id,
    name: "Permohonan PPID",
    prompt: "Apa itu PPID?",
    criteria: [{ kind: "contains", value: "fixture" }],
  };
}

type FixtureTranscriptItem = {
  role: string;
  content: string;
};

function lastAdminInstruction(userMessage: string): string | null {
  const transcript = parseSection<FixtureTranscriptItem[]>(userMessage, "TRANSCRIPT") ?? [];
  for (let index = transcript.length - 1; index >= 0; index -= 1) {
    const entry = transcript[index];
    if (entry.role === "admin" && entry.content.trim().length > 0) {
      return entry.content.trim();
    }
  }
  return null;
}

function scenarioKey(marker: string, token: string) {
  return `${marker}:${token}`;
}

function runScenarioStep(scenario: string, session: SessionState, userMessage: string): Promise<{
  status: number;
  body: Record<string, unknown>;
  hold?: boolean;
}> {
  const step = session.step;
  session.step += 1;

  const workingFiles = parseSection<FixtureWorkingFile[]>(userMessage, "WORKING_FILES") ?? [];
  const tokenMatch = userMessage.match(SCENARIO_PATTERN);
  const nameToken = tokenMatch ? tokenMatch[2].slice(0, 8) : step.toString();

  switch (scenario) {
    case "E2E_COLLABORATIVE": {
      if (step === 1) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("ask_admin", {
            question: "Apakah Anda ingin saya melanjutkan penyusunan draft paket?",
            context: null,
          })]),
        });
      }
      if (step === 2) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("apply_working_file_operations", {
            operations: [
              updateOperation(workingFiles, "SKILL.md", skillMarkdown(`ppid-${nameToken}`)),
              createOperation("sop.md", "# SOP PPID\n1. Verifikasi identitas\n2. Catat permohonan\n3. Proses dokumen"),
            ],
          })]),
        });
      }
      if (step === 3) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("define_test_cases", {
            testCases: [testCaseFixture(randomUUID())],
          })]),
        });
      }
      if (step === 4) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("run_validation", {})]),
        });
      }
      if (step === 5) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("run_behavioral_evaluation", { testCaseIds: [] })]),
        });
      }
      if (step >= 6) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("report_ready", {
            summary: "Draft Skill siap ditinjau admin.",
            caveats: [],
          })]),
        });
      }
      break;
    }

    case "E2E_AUTOPILOT": {
      if (step === 1) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("Asumsi: paket akan memuat satu entrypoint SKILL.md.", [toolCall("apply_working_file_operations", {
            operations: [updateOperation(workingFiles, "SKILL.md", defaultSkillMarkdown(`auto-${nameToken}`))],
          })]),
        });
      }
      if (step === 2) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("define_test_cases", {
            testCases: [testCaseFixture(randomUUID())],
          })]),
        });
      }
      if (step >= 3 && step <= 8) {
        if (step === 4 || step === 6) {
          return Promise.resolve({
            status: 200,
            body: chatResponse("", [toolCall("apply_working_file_operations", {
              operations: [updateOperation(workingFiles, "SKILL.md", `${defaultSkillMarkdown(`auto-${nameToken}`)}\n\n# Iterasi ${step}\nDiperbaiki berdasarkan evaluasi.`)],
            })]),
          });
        }
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("run_behavioral_evaluation", { testCaseIds: [] })]),
        });
      }
      if (step === 9) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("run_validation", {})]),
        });
      }
      if (step >= 10) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("report_ready", {
            summary: "Otopilot selesai, draft siap ditinjau.",
            caveats: [],
          })]),
        });
      }
      break;
    }

    case "E2E_INTERRUPT": {
      if (step === 1) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("read_working_files", { paths: [] })]),
        });
      }
      if (step === 2) {
        // Give the admin a window to type a queued correction while this
        // operation boundary is in flight; the next boundary applies it.
        return sleep(1_000).then(() => ({
          status: 200 as const,
          body: chatResponse("", [toolCall("run_behavioral_evaluation", { testCaseIds: [] })]),
        }));
      }
      if (step === 3) {
        const scenarioText = tokenMatch ? tokenMatch[0] : "";
        const lastAdmin = lastAdminInstruction(userMessage);
        const correction =
          lastAdmin !== null && lastAdmin !== scenarioText ? lastAdmin : "";
        const base = defaultSkillMarkdown(`interrupt-${nameToken}`);
        const text = correction.trim().length > 0
          ? `${base}\n\n# Arahan admin\n${correction}`
          : base;
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("apply_working_file_operations", {
            operations: [updateOperation(workingFiles, "SKILL.md", text)],
          })]),
        });
      }
      if (step >= 4) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("report_ready", {
            summary: "Koreksi admin telah diterapkan.",
            caveats: [],
          })]),
        });
      }
      break;
    }

    case "E2E_STOP": {
      if (step === 1) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("apply_working_file_operations", {
            operations: [updateOperation(workingFiles, "SKILL.md", defaultSkillMarkdown(`stop-${nameToken}`))],
          })]),
        });
      }
      if (step >= 2) {
        // Hold the next chat response open until the browser aborts the
        // request. The stream route then emits stopped and the last stable
        // snapshot is retained by the browser.
        return Promise.resolve({ status: 200, body: {}, hold: true });
      }
      break;
    }

    case "E2E_PROVIDER_RETRY": {
      if (step === 1) {
        return Promise.resolve({
          status: 503,
          body: { error: "fixture provider unavailable" },
        });
      }
      if (step >= 2) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("report_ready", {
            summary: "Draft siap setelah retry.",
            caveats: [],
          })]),
        });
      }
      break;
    }

    case "E2E_MCP_GUARD": {
      const calls: Array<{ name: string; args: Record<string, unknown> }> = [
        { name: "platform/lookup_public_info", args: { query: "PPID" } },
        { name: "platform/execute_mutation", args: { text: "x" } },
        { name: "platform/ambiguous_lookup", args: { query: "x" } },
      ];
      if (step >= 1 && step <= calls.length) {
        const call = calls[step - 1];
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("call_read_only_mcp", {
            qualifiedName: call.name,
            arguments: call.args,
          })]),
        });
      }
      if (step > calls.length) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("report_ready", {
            summary: "Pemeriksaan MCP selesai.",
            caveats: [],
          })]),
        });
      }
      break;
    }

    case "E2E_SANDBOX_UNAVAILABLE": {
      if (step === 1) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("run_closed_sandbox_check", {
            argv: ["bash", "fixture-sandbox-unavailable", "check.sh"],
            inputFiles: [],
          })]),
        });
      }
      if (step >= 2) {
        return Promise.resolve({
          status: 200,
          body: chatResponse("", [toolCall("report_ready", {
            summary: "Draft siap ditinjau; skrip belum diuji karena sandbox tidak tersedia.",
            caveats: ["Sandbox tidak tersedia sehingga skrip belum diuji."],
          })]),
        });
      }
      break;
    }

    case "E2E_WORKFLOW_PIN": {
      const systemMessage = parseSection<string>(userMessage, "SYSTEM") ?? "";
      const match = systemMessage.match(WORKFLOW_MARKER_PATTERN);
      const marker = match ? match[0] : "E2E_WORKFLOW_MARKER_MISSING";
      return Promise.resolve({
        status: 200,
        body: chatResponse(`Workflow marker: ${marker}`, [toolCall("ask_admin", {
          question: "Lanjutkan dengan workflow ini?",
          context: null,
        })]),
      });
    }
  }

  // Unknown step index: keep the session from spinning by asking the admin.
  return Promise.resolve({
    status: 200,
    body: chatResponse("", [toolCall("ask_admin", {
      question: "Langkah berikutnya?",
      context: null,
    })]),
  });
}

function handleChat(req: http.IncomingMessage, res: http.ServerResponse, bodyText: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    respondJson(res, 400, { error: "invalid request" });
    return;
  }
  if (!isRecord(parsed)) {
    respondJson(res, 400, { error: "invalid request" });
    return;
  }
  if (parsed.model !== MODEL) {
    respondJson(res, 400, { error: `expected model ${MODEL}` });
    return;
  }

  const tools = parsed.tools;
  if (!Array.isArray(tools)) {
    respondJson(res, 400, { error: "tools required" });
    return;
  }
  const names = tools.map((entry) => {
    if (!isRecord(entry) || !isRecord(entry.function) || typeof entry.function.name !== "string") {
      return "";
    }
    return entry.function.name;
  });
  if (
    names.length !== CREATOR_TOOL_NAMES.length
    || names.some((name, index) => name !== CREATOR_TOOL_NAMES[index])
  ) {
    respondJson(res, 400, { error: "tool names do not match the Creator contract" });
    return;
  }

  const messages = parsed.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    respondJson(res, 400, { error: "messages required" });
    return;
  }
  const userMessages = messages.filter((entry) => isRecord(entry) && entry.role === "user");
  const systemMessages = messages.filter((entry) => isRecord(entry) && entry.role === "system");
  const userMessage = userMessages.length > 0
    ? String(userMessages[userMessages.length - 1].content)
    : "";
  const systemMessage = systemMessages.length > 0
    ? String(systemMessages[0].content)
    : "";

  const match = userMessage.match(SCENARIO_PATTERN);

  void (async () => {
    try {
      if (!match) {
        await sleep(120);
        respondJson(res, 200, chatResponse("", [toolCall("ask_admin", {
          question: "Apa tujuan Skill ini?",
          context: null,
        })]));
        return;
      }

      const scenario = match[1].toUpperCase();
      const token = match[2];
      const key = scenarioKey(scenario, token);
      let session = sessions.get(key);
      if (!session) {
        session = { step: 1 };
        sessions.set(key, session);
      }
      if (scenario === "E2E_WORKFLOW_PIN") {
        // Fold the pinned workflow revision marker into the public assistant
        // content so the test can observe which revision a session uses.
        const markerMatch = systemMessage.match(WORKFLOW_MARKER_PATTERN);
        const marker = markerMatch ? markerMatch[0] : "E2E_WORKFLOW_MARKER_MISSING";
        respondJson(res, 200, chatResponse(`Workflow marker: ${marker}`, [toolCall("ask_admin", {
          question: "Lanjutkan dengan workflow ini?",
          context: null,
        })]));
        return;
      }

      const result = await runScenarioStep(scenario, session, userMessage);
      if (result.hold) {
        // Leave the response open. The request is aborted by the browser
        // (Hentikan AI) or times out; either way the route emits stopped.
        const keepAlive = setInterval(() => {
          res.write(" ");
        }, 15_000);
        res.on("close", () => clearInterval(keepAlive));
        return;
      }
      await sleep(250);
      respondJson(res, result.status, result.body);
    } catch (error) {
      respondJson(res, 500, {
        error: error instanceof Error ? error.message : "fixture model error",
      });
    }
  })();
}

function handleGenerate(bodyText: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { status: 400 as const, body: { error: "invalid request" } };
  }
  if (!isRecord(parsed) || parsed.model !== MODEL) {
    return { status: 400 as const, body: { error: `expected model ${MODEL}` } };
  }
  const judge = { passed: true, evidence: "fixture rubric judge lulus" };
  return {
    status: 200 as const,
    body: {
      response: JSON.stringify(judge),
      total_duration: 500_000,
      prompt_eval_count: 8,
      eval_count: 4,
    },
  };
}

function streamTextPieces(content: string, size = 16): string[] {
  const pieces: string[] = [];
  for (let index = 0; index < content.length; index += size) {
    pieces.push(content.slice(index, index + size));
  }
  return pieces.length > 0 ? pieces : [content];
}

function sseChatChunk(
  id: string,
  created: number,
  delta: Record<string, unknown>,
  finishReason: string | null,
) {
  return {
    id,
    object: "chat.completion.chunk",
    created,
    model: MODEL,
    choices: [{
      index: 0,
      delta,
      finish_reason: finishReason,
    }],
  };
}

function respondSseChatCompletions(res: http.ServerResponse, content: string) {
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  const id = "chatcmpl-fixture";
  const created = Math.floor(Date.now() / 1000);
  res.write(`data: ${JSON.stringify(sseChatChunk(id, created, { role: "assistant", content: "" }, null))}\n\n`);
  for (const piece of streamTextPieces(content)) {
    res.write(`data: ${JSON.stringify(sseChatChunk(id, created, { content: piece }, null))}\n\n`);
  }
  res.write(`data: ${JSON.stringify(sseChatChunk(id, created, {}, "stop"))}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function handleOpenAiChat(bodyText: string, res: http.ServerResponse) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { status: 400 as const, body: { error: "invalid request" } };
  }
  if (!isRecord(parsed) || parsed.model !== MODEL) {
    return { status: 400 as const, body: { error: `expected model ${MODEL}` } };
  }
  if (parsed.stream === true) {
    respondSseChatCompletions(res, "Ini jawaban fixture untuk evaluasi.");
    return null;
  }
  return {
    status: 200 as const,
    body: {
      id: "chatcmpl-fixture",
      object: "chat.completion",
      model: MODEL,
      created: Math.floor(Date.now() / 1000),
      choices: [{
        index: 0,
        message: {
          role: "assistant",
          content: "Ini jawaban fixture untuk evaluasi.",
        },
        finish_reason: "stop",
      }],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 5,
        total_tokens: 15,
      },
    },
  };
}

const server = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");

  if (req.method === "GET" && req.url === "/api/tags") {
    respondJson(res, 200, { models: [{ name: MODEL }] });
    return;
  }

  if (req.method === "POST" && req.url === "/api/generate") {
    readBody(req).then((bodyText) => {
      const result = handleGenerate(bodyText);
      respondJson(res, result.status, result.body);
    }, () => {
      respondJson(res, 500, { error: "fixture failed to read request body" });
    });
    return;
  }

  if (req.method === "POST" && req.url === "/api/chat") {
    readBody(req).then((bodyText) => handleChat(req, res, bodyText), () => {
      respondJson(res, 500, { error: "fixture failed to read request body" });
    });
    return;
  }

  if (req.method === "POST" && req.url === "/v1/chat/completions") {
    readBody(req).then((bodyText) => {
      const result = handleOpenAiChat(bodyText, res);
      if (result !== null) respondJson(res, result.status, result.body);
    }, () => {
      respondJson(res, 500, { error: "fixture failed to read request body" });
    });
    return;
  }

  respondJson(res, 404, { error: "not found" });
});

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`Creator model mock listening on http://127.0.0.1:${PORT}\n`);
});

// Referenced to keep the import tree honest about the working-file shape used
// by scenario scripts (used above); export for inspection by the contract test.
export const _fixtureModelChecksum = (text: string) =>
  createHash("sha256").update(new TextEncoder().encode(text)).digest("hex");
