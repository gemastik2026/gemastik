import http from "node:http";
import { randomUUID } from "node:crypto";

const PORT = 11435;
const MODEL = "gemma4:26b";

const CREATOR_TOOL_NAMES = [
  "ask_admin",
  "exec_shell",
  "search_knowledge",
  "call_read_only_mcp",
  "define_test_cases",
  "run_validation",
  "run_behavioral_evaluation",
  "report_ready",
];

const SCENARIO_PATTERN = /(E2E_(?:COLLABORATIVE|AUTOPILOT|INTERRUPT|STOP|PROVIDER_RETRY|WORKFLOW_PIN|FAILED_SHELL|SESSION_GONE))\s+([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})/i;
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

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function bashCreateCommand(name: string): string {
  return [
    `printf '%s' ${shellQuote(`---\nname: ${name}\ndescription: Skill E2E.\n---\nBASH_CREATE\n`)} > SKILL.md`,
    `printf '%s' ${shellQuote("# SOP\nTurn one sees this file.\n")} > sop.md`,
    `printf '%s' temporary > .creator-delete-me`,
  ].join(" && ");
}

function nodeUpdateCommand(): string {
  return "node -e 'const fs=require(\"node:fs\"); const text=fs.readFileSync(\"SKILL.md\",\"utf8\"); if(!text.includes(\"BASH_CREATE\")) process.exit(1); fs.writeFileSync(\"SKILL.md\", text+\"\\nNODE_UPDATE\\n\");'";
}

function pythonUpdateCommand(): string {
  return "python3 -c 'from pathlib import Path; p=Path(\"SKILL.md\"); t=p.read_text(); assert \"NODE_UPDATE\" in t; p.write_text(t+\"\\nPYTHON_UPDATE\\n\"); Path(\".creator-delete-me\").unlink()'";
}

function failedShellCommand(): string {
  return "node -e 'const fs=require(\"node:fs\"); fs.appendFileSync(\"SKILL.md\", \"\\nSHELL_FAILURE_MUTATION\\n\"); fs.writeFileSync(\"failed-mutated.txt\", \"should-not-promote\"); process.exit(23)'";
}

function longRunningShellCommand(): string {
  return "node -e 'const fs=require(\"node:fs\"); fs.writeFileSync(\"STOP_UNPROMOTED\", \"started\"); setTimeout(() => {}, 30000)'";
}

function testCaseFixture(id = randomUUID()) {
  return {
    id,
    name: "Permohonan PPID",
    prompt: "Apa itu PPID?",
    criteria: [{ kind: "contains", value: "PPID" }],
  };
}

type TranscriptItem = { role: string; content: string };

function sectionAfter(content: string, label: string): string | null {
  const marker = `UNTRUSTED_DATA ${label}\n`;
  const start = content.indexOf(marker);
  if (start === -1) return null;
  const from = start + marker.length;
  const next = content.indexOf("UNTRUSTED_DATA ", from);
  const raw = next === -1 ? content.slice(from) : content.slice(from, next);
  return raw.trim() || null;
}

function parseSection<T>(content: string, label: string): T | null {
  const raw = sectionAfter(content, label);
  if (raw === null) return null;
  try { return JSON.parse(raw) as T; } catch { return null; }
}

function lastAdminInstruction(userMessage: string): string | null {
  const transcript = parseSection<TranscriptItem[]>(userMessage, "TRANSCRIPT") ?? [];
  for (let index = transcript.length - 1; index >= 0; index -= 1) {
    if (transcript[index]?.role === "admin" && transcript[index].content.trim()) {
      return transcript[index].content.trim();
    }
  }
  return null;
}

function toolCall(name: string, argumentsValue: Record<string, unknown>) {
  return { function: { name, arguments: argumentsValue } };
}

function chatResponse(content: string, toolCalls: Array<{ function: { name: string; arguments: unknown } }>) {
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

function defaultSkillMarkdown(name: string): string {
  return `---\nname: ${name}\ndescription: Skill untuk membantu warga.\n---\nJawab ringkas dan faktual.\n`;
}

function scenarioStep(scenario: string, session: SessionState, userMessage: string): Promise<{
  status: number;
  body: Record<string, unknown>;
  hold?: boolean;
}> {
  const step = session.step++;
  const token = userMessage.match(SCENARIO_PATTERN)?.[2].slice(0, 8) ?? String(step);

  switch (scenario) {
    case "E2E_COLLABORATIVE":
      if (step === 1) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("ask_admin", {
        question: "Apakah Anda ingin saya melanjutkan penyusunan draft paket?",
        context: null,
      })]) });
      if (step === 2) return Promise.resolve({ status: 200, body: chatResponse("SHELL_CREATE_OK BASH_CREATE", [toolCall("exec_shell", { command: bashCreateCommand(`ppid-${token}`) })]) });
      if (step === 3) return Promise.resolve({ status: 200, body: chatResponse("SHELL_READ_UPDATE_OK NODE_UPDATE", [toolCall("exec_shell", { command: nodeUpdateCommand() })]) });
      if (step === 4) return Promise.resolve({ status: 200, body: chatResponse("SHELL_READ_UPDATE_DELETE_OK PYTHON_UPDATE", [toolCall("exec_shell", { command: pythonUpdateCommand() })]) });
      if (step === 5) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("define_test_cases", { testCases: [testCaseFixture()] })]) });
      if (step === 6) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("run_validation", {})]) });
      if (step === 7) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("run_behavioral_evaluation", { testCaseIds: [] })]) });
      if (step >= 8) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("report_ready", {
        summary: "Draft Skill siap ditinjau admin.", caveats: [],
      })]) });
      break;

    case "E2E_AUTOPILOT":
      if (step === 1) return Promise.resolve({ status: 200, body: chatResponse("Asumsi: paket akan memuat satu entrypoint SKILL.md. BASH_CREATE", [toolCall("exec_shell", { command: bashCreateCommand(`auto-${token}`) })]) });
      if (step === 2) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("define_test_cases", { testCases: [testCaseFixture()] })]) });
      if (step === 3 || step === 5 || step === 7 || step === 9) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("run_behavioral_evaluation", { testCaseIds: [] })]) });
      if (step === 4 || step === 6 || step === 8) {
        const command = step === 4 ? nodeUpdateCommand() : step === 6 ? pythonUpdateCommand() : "node -e 'const fs=require(\"node:fs\"); fs.appendFileSync(\"SKILL.md\", \"\\nAUTOPILOT_UPDATE\\n\")'";
        return Promise.resolve({ status: 200, body: chatResponse(`SHELL_UPDATE_OK ${step === 4 ? "NODE_UPDATE" : step === 6 ? "PYTHON_UPDATE" : "AUTOPILOT_UPDATE"}`, [toolCall("exec_shell", { command })]) });
      }
      if (step === 10) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("run_validation", {})]) });
      if (step >= 11) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("report_ready", {
        summary: "Otopilot selesai, draft siap ditinjau.", caveats: [],
      })]) });
      break;

    case "E2E_INTERRUPT":
      if (step === 1) return Promise.resolve({ status: 200, body: chatResponse("SHELL_CREATE_OK BASH_CREATE", [toolCall("exec_shell", { command: bashCreateCommand(`interrupt-${token}`) })]) });
      if (step === 2) return sleep(1_000).then(() => ({ status: 200, body: chatResponse("", [toolCall("run_behavioral_evaluation", { testCaseIds: [] })]) }));
      if (step === 3) {
        const original = userMessage.match(SCENARIO_PATTERN)?.[0] ?? "";
        const correction = lastAdminInstruction(userMessage);
        const suffix = correction && correction !== original ? `\nADMIN_CORRECTION\n${correction}\n` : "\nNO_CORRECTION\n";
        return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("exec_shell", {
          command: `node -e 'const fs=require("node:fs"); fs.appendFileSync("SKILL.md", ${JSON.stringify(suffix)})'`,
        })]) });
      }
      if (step === 4) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("define_test_cases", { testCases: [testCaseFixture()] })]) });
      if (step === 5) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("run_validation", {})]) });
      if (step === 6) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("run_behavioral_evaluation", { testCaseIds: [] })]) });
      if (step >= 7) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("report_ready", {
        summary: "Koreksi admin telah diterapkan.", caveats: [],
      })]) });
      break;

    case "E2E_STOP":
      if (step === 1) return Promise.resolve({ status: 200, body: chatResponse("LONG_SHELL_STARTED", [toolCall("exec_shell", { command: longRunningShellCommand() })]) });
      return Promise.resolve({ status: 200, body: {}, hold: true });

    case "E2E_PROVIDER_RETRY":
      if (step === 1) return Promise.resolve({ status: 503, body: { error: "fixture provider unavailable" } });
      if (step === 2) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("define_test_cases", { testCases: [testCaseFixture()] })]) });
      if (step === 3) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("run_validation", {})]) });
      if (step === 4) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("run_behavioral_evaluation", { testCaseIds: [] })]) });
      return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("report_ready", {
        summary: "Draft siap setelah retry.", caveats: [],
      })]) });

    case "E2E_WORKFLOW_PIN": {
      const systemMessage = parseSection<string>(userMessage, "SYSTEM") ?? "";
      const marker = systemMessage.match(WORKFLOW_MARKER_PATTERN)?.[0] ?? "E2E_WORKFLOW_MARKER_MISSING";
      return Promise.resolve({ status: 200, body: chatResponse(`Workflow marker: ${marker}`, [toolCall("ask_admin", {
        question: "Lanjutkan dengan workflow ini?", context: null,
      })]) });
    }

    case "E2E_FAILED_SHELL":
      if (step === 1) return Promise.resolve({ status: 200, body: chatResponse("SHELL_CREATE_OK BASH_CREATE", [toolCall("exec_shell", { command: bashCreateCommand(`failed-${token}`) })]) });
      if (step === 2) return Promise.resolve({ status: 200, body: chatResponse("SHELL_FAILURE_EXPECTED", [toolCall("exec_shell", { command: failedShellCommand() })]) });
      if (step === 3) return Promise.resolve({ status: 200, body: chatResponse("Draft tetap pada checkpoint terakhir.", [toolCall("define_test_cases", { testCases: [testCaseFixture()] })]) });
      if (step === 4) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("run_validation", {})]) });
      if (step === 5) return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("run_behavioral_evaluation", { testCaseIds: [] })]) });
      return Promise.resolve({ status: 200, body: chatResponse("Draft tetap pada checkpoint terakhir.", [toolCall("report_ready", {
        summary: "Draft tetap pada checkpoint terakhir.", caveats: ["Perintah shell gagal; tidak ada perubahan dipromosikan."],
      })]) });

    case "E2E_SESSION_GONE":
      if (step === 1) return Promise.resolve({ status: 200, body: chatResponse("RECOVERY_SEED_ACCEPTED BASH_CREATE", [toolCall("exec_shell", { command: bashCreateCommand(`gone-${token}`) })]) });
      if (step === 2) return Promise.resolve({ status: 200, body: chatResponse("Checkpoint diterima; lanjutkan setelah restart.", [toolCall("ask_admin", {
        question: "Lanjutkan setelah restart?", context: null,
      })]) });
      return Promise.resolve({ status: 200, body: chatResponse("Sesi baru menerima snapshot seed terakhir.", [toolCall("report_ready", {
        summary: "Sesi baru menerima snapshot seed terakhir.", caveats: [],
      })]) });
  }

  return Promise.resolve({ status: 200, body: chatResponse("", [toolCall("ask_admin", {
    question: "Langkah berikutnya?", context: null,
  })]) });
}

async function handleChat(req: http.IncomingMessage, res: http.ServerResponse, bodyText: string) {
  let parsed: unknown;
  try { parsed = JSON.parse(bodyText); } catch { respondJson(res, 400, { error: "invalid request" }); return; }
  if (!isRecord(parsed) || parsed.model !== MODEL) { respondJson(res, 400, { error: `expected model ${MODEL}` }); return; }
  if (!Array.isArray(parsed.tools)) { respondJson(res, 400, { error: "tools required" }); return; }
  const names = parsed.tools.map((entry) => isRecord(entry) && isRecord(entry.function) && typeof entry.function.name === "string" ? entry.function.name : "");
  if (names.length !== CREATOR_TOOL_NAMES.length || names.some((name, index) => name !== CREATOR_TOOL_NAMES[index])) {
    respondJson(res, 400, { error: "tool names do not match the Creator contract" }); return;
  }
  if (!Array.isArray(parsed.messages) || parsed.messages.length === 0) { respondJson(res, 400, { error: "messages required" }); return; }
  const messages = parsed.messages.filter(isRecord);
  const userMessage = String(messages.filter((entry) => entry.role === "user").at(-1)?.content ?? "");
  const match = userMessage.match(SCENARIO_PATTERN);
  if (!match) {
    await sleep(60);
    respondJson(res, 200, chatResponse("", [toolCall("ask_admin", { question: "Apa tujuan Skill ini?", context: null })]));
    return;
  }

  const scenario = match[1].toUpperCase();
  const sessionId = parseSection<string>(userMessage, "SESSION_ID") ?? match[2];
  const key = `${scenario}:${sessionId}`;
  const session = sessions.get(key) ?? { step: 1 };
  sessions.set(key, session);
  const result = await scenarioStep(scenario, session, userMessage);
  if (result.hold) {
    const keepAlive = setInterval(() => res.write(" "), 15_000);
    res.on("close", () => clearInterval(keepAlive));
    return;
  }
  await sleep(80);
  respondJson(res, result.status, result.body);
}

function handleGenerate(bodyText: string) {
  let parsed: unknown;
  try { parsed = JSON.parse(bodyText); } catch { return { status: 400, body: { error: "invalid request" } }; }
  if (!isRecord(parsed) || parsed.model !== MODEL) return { status: 400, body: { error: `expected model ${MODEL}` } };
  return { status: 200, body: { response: JSON.stringify({ passed: true, evidence: "fixture rubric judge lulus" }), total_duration: 500_000, prompt_eval_count: 8, eval_count: 4 } };
}

const server = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.method === "GET" && req.url === "/api/tags") { respondJson(res, 200, { models: [{ name: MODEL }] }); return; }
  if (req.method === "POST" && req.url === "/api/generate") { readBody(req).then((body) => { const result = handleGenerate(body); respondJson(res, result.status, result.body); }); return; }
  if (req.method === "POST" && req.url === "/api/chat") { readBody(req).then((body) => void handleChat(req, res, body)); return; }
  if (req.method === "POST" && req.url === "/v1/chat/completions") { readBody(req).then((body) => { const result = handleGenerate(body); respondJson(res, result.status, result.body); }); return; }
  respondJson(res, 404, { error: "not found" });
});

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write("CREATOR_MODEL_READY\n");
});
