import http from "node:http";
import { randomUUID, createHash } from "node:crypto";

const PORT = Number(process.env.EVALUATOR_PORT ?? "9631");
const SESSION_ID = "00000000-0000-4000-a000-000000000001";
const EVAL_CASE_1 = {
  id: "00000000-0000-4000-a000-000000000010",
  name: "Cek informasi PPID",
  prompt: "Apa itu PPID?",
  expectedOutput: "PPID adalah Pejabat Pengelola Informasi dan Dokumentasi.",
  inputIds: [],
  assertions: [
    { id: "00000000-0000-4000-a000-000000000011", kind: "contains", expected: "PPID" },
  ],
};
const EVAL_CASE_2 = {
  id: "00000000-0000-4000-a000-000000000012",
  name: "Status permohonan",
  prompt: "Cek status permohonan saya",
  expectedOutput: "Status permohonan sedang diproses.",
  inputIds: [],
  assertions: [
    { id: "00000000-0000-4000-a000-000000000013", kind: "contains", expected: "diproses" },
  ],
};
const TRIGGER_CASE = {
  id: "00000000-0000-4000-a000-000000000014",
  query: "info PPID",
  expected: "should_trigger" as const,
};
const CANDIDATE_FIRST = "00000000-0000-4000-a000-000000000020";
const CANDIDATE_SECOND = "00000000-0000-4000-a000-000000000021";
const CONFIRMATION_ID = "00000000-0000-4000-a000-000000000030";

interface OpenStream {
  res: http.ServerResponse;
  lastSentEventId: number;
}

interface SessionState {
  id: string;
  state: string;
  eventSeq: number;
  events: Record<string, unknown>[];
  streams: OpenStream[];
  evalSetApproved: boolean;
  benchmarkCompleted: boolean;
  feedbackSubmitted: boolean;
  candidatesGenerated: boolean;
  triggerApproved: boolean;
  optimizationsDone: number;
  promotionPrepared: boolean;
  disconnectDone: boolean;
}

const sessions = new Map<string, SessionState>();

function getSession(sessionId: string): SessionState {
  let s = sessions.get(sessionId);
  if (!s) {
    s = {
      id: sessionId,
      state: "created",
      eventSeq: 0,
      events: [],
      streams: [],
      evalSetApproved: false,
      benchmarkCompleted: false,
      feedbackSubmitted: false,
      candidatesGenerated: false,
      triggerApproved: false,
      optimizationsDone: 0,
      promotionPrepared: false,
      disconnectDone: false,
    };
    sessions.set(sessionId, s);
  }
  return s;
}

function pushEvent(session: SessionState, type: string, extra: Record<string, unknown> = {}) {
  session.eventSeq++;
  const event: Record<string, unknown> = {
    eventId: session.eventSeq,
    sessionId: session.id,
    occurredAt: new Date().toISOString(),
    type,
    ...extra,
  };
  session.events.push(event);
  const line = `data: ${JSON.stringify(event)}\n\n`;
  for (const stream of session.streams) {
    if (stream.lastSentEventId < session.eventSeq) {
      stream.lastSentEventId = session.eventSeq;
      stream.res.write(line);
    }
  }
}

function makeFakeFiles() {
  const content = `---\nname: ppid-skill\ndescription: Skill PPID\n---\nGunakan sumber resmi.`;
  const checksum = createHash("sha256").update(content).digest("hex");
  return [
    { path: "SKILL.md", mimeType: "text/markdown", byteSize: content.length, checksum },
  ];
}

function makePromotionBundle() {
  const files = makeFakeFiles();
  const archiveObj = { files };
  const archiveBytes = Buffer.from(JSON.stringify(archiveObj), "utf8");
  const archiveBase64 = archiveBytes.toString("base64");
  const archiveChecksum = createHash("sha256").update(archiveBytes).digest("hex");
  return {
    candidateId: CANDIDATE_FIRST,
    sourceRevisionId: "00000000-0000-4000-a000-000000000040",
    rootChecksum: createHash("sha256").update(archiveBytes).digest("hex"),
    archiveChecksum,
    archiveBase64,
    files,
  };
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => resolve(body));
  });
}

function respondJson(res: http.ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(data));
}

function parsePath(url: string | undefined) {
  if (!url) return null;
  const parts = url.split("/").filter(Boolean);
  if (parts[0] !== "v1" || parts[1] !== "workspaces") return null;
  const workspaceKey = parts[2];
  if (!parts[3] || parts[3] !== "skill-evaluations") return null;
  const sessionId = parts[4] || null;
  const resource = parts[5] ?? null;
  const subId = parts[6] ?? null;
  return { workspaceKey, sessionId, resource, subId };
}

const server = http.createServer(async (req, res) => {
  const parsed = parsePath(req.url);
  if (!parsed) { respondJson(res, 404, { error: "NOT_FOUND" }); return; }

  const sid = parsed.sessionId ?? SESSION_ID;
  const { workspaceKey, resource, subId } = parsed;

  // POST /v1/workspaces/{key}/skill-evaluations — create session
  if (req.method === "POST" && !parsed.sessionId) {
    const session = getSession(SESSION_ID);
    if (!session) { respondJson(res, 500, { error: "SESSION_CREATE_FAILED" }); return; }
    pushEvent(session, "session_state", { state: "created" });
    respondJson(res, 201, { sessionId: SESSION_ID, apiVersion: "1", status: "created" });
    return;
  }

  // DELETE /v1/workspaces/{key}/skill-evaluations/{sessionId}
  if (req.method === "DELETE" && parsed.sessionId && !resource) {
    sessions.delete(parsed.sessionId);
    respondJson(res, 204, null);
    return;
  }

  // GET /v1/workspaces/{key}/skill-evaluations/{sessionId}/events — SSE
  if (req.method === "GET" && resource === "events") {
    const session = getSession(sid);

    // Disconnect once to test cursor reconnect
    if (!session.disconnectDone) {
      session.disconnectDone = true;
      // Send existing events, then close abruptly
      for (const evt of session.events) {
        res.write(`data: ${JSON.stringify(evt)}\n\n`);
      }
      res.end();
      return;
    }

    const lastEventId = req.headers["last-event-id"];
    const startFrom = lastEventId ? Number(lastEventId) : 0;

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/x-ndjson");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Connection", "keep-alive");

    // Send missed events
    for (const evt of session.events) {
      if ((evt.eventId as number) > startFrom) {
        res.write(`data: ${JSON.stringify(evt)}\n\n`);
      }
    }

    const stream: OpenStream = { res, lastSentEventId: session.eventSeq };
    session.streams.push(stream);

    req.on("close", () => {
      const idx = session.streams.indexOf(stream);
      if (idx >= 0) session.streams.splice(idx, 1);
    });
    return;
  }

  // POST /v1/.../confirmations/{confirmationId}
  if (req.method === "POST" && resource === "confirmations" && subId) {
    respondJson(res, 200, { status: "accepted" });
    return;
  }

  // POST /v1/.../commands
  if (req.method === "POST" && resource === "commands") {
    const body = await readBody(req);
    let cmd: { intent: string; [key: string]: unknown };
    try { cmd = JSON.parse(body); } catch {
      respondJson(res, 400, { error: "INVALID_COMMAND" });
      return;
    }

    const session = getSession(sid);

    switch (cmd.intent) {
      case "generate_eval_set": {
        pushEvent(session, "session_state", { state: "preparing" });
        pushEvent(session, "eval_set_proposed", { cases: [EVAL_CASE_1, EVAL_CASE_2] });
        respondJson(res, 200, { type: "accepted", commandId: randomUUID() });
        return;
      }
      case "approve_eval_set": {
        session.evalSetApproved = true;
        pushEvent(session, "session_state", { state: "running" });
        respondJson(res, 200, { type: "accepted", commandId: randomUUID() });
        return;
      }
      case "run_benchmark": {
        // Emit progress events
        pushEvent(session, "run_progress", { runId: randomUUID(), caseId: EVAL_CASE_1.id, progress: 10 });
        // Emit a confirmation to test admin approval
        pushEvent(session, "confirmation_required", {
          confirmationId: CONFIRMATION_ID,
          toolName: "lookup_public_info",
          arguments: { query: "PPID" },
        });
        pushEvent(session, "run_progress", { runId: randomUUID(), caseId: EVAL_CASE_2.id, progress: 50 });
        pushEvent(session, "run_completed", {
          runId: randomUUID(),
          metrics: { durationMs: 1200, promptTokens: 150, completionTokens: 80, toolCalls: 2, errors: 0 },
        });
        pushEvent(session, "benchmark_ready", {
          configurations: [
            { id: EVAL_CASE_1.id, label: "Tanpa skill", artifact: { output: "Tidak tahu", toolNames: [] } },
            { id: EVAL_CASE_2.id, label: "Dengan skill", artifact: { output: "PPID adalah Pejabat Pengelola Informasi dan Dokumentasi.", toolNames: ["lookup_public_info"] } },
          ],
          ordering: "blind",
        });
        session.benchmarkCompleted = true;
        respondJson(res, 200, { type: "accepted", commandId: randomUUID() });
        return;
      }
      case "submit_feedback": {
        session.feedbackSubmitted = true;
        pushEvent(session, "session_state", { state: "reviewing" });
        respondJson(res, 200, { type: "accepted", commandId: randomUUID() });
        return;
      }
      case "generate_candidates": {
        session.candidatesGenerated = true;
        pushEvent(session, "session_state", { state: "improving" });
        pushEvent(session, "candidate_ready", {
          candidateId: CANDIDATE_FIRST,
          bundle: {
            candidateId: CANDIDATE_FIRST,
            files: makeFakeFiles(),
            rootChecksum: createHash("sha256").update(JSON.stringify({})).digest("hex"),
          },
        });
        pushEvent(session, "candidate_ready", {
          candidateId: CANDIDATE_SECOND,
          bundle: {
            candidateId: CANDIDATE_SECOND,
            files: makeFakeFiles(),
            rootChecksum: createHash("sha256").update(JSON.stringify({})).digest("hex"),
          },
        });
        respondJson(res, 200, { type: "accepted", commandId: randomUUID() });
        return;
      }
      case "approve_trigger_eval_set": {
        session.triggerApproved = true;
        pushEvent(session, "session_state", { state: "improving" });
        respondJson(res, 200, { type: "accepted", commandId: randomUUID() });
        return;
      }
      case "optimize_description": {
        session.optimizationsDone++;
        const iteration = session.optimizationsDone;
        pushEvent(session, "optimization_progress", { iteration, score: iteration < 5 ? 0.5 + iteration * 0.1 : null });
        respondJson(res, 200, { type: "accepted", commandId: randomUUID() });
        return;
      }
      case "prepare_promotion": {
        session.promotionPrepared = true;
        pushEvent(session, "session_state", { state: "ready_for_promotion" });
        pushEvent(session, "promotion_ready", { bundle: makePromotionBundle() });
        respondJson(res, 200, { type: "accepted", commandId: randomUUID() });
        return;
      }
      case "cancel": {
        pushEvent(session, "session_state", { state: "cancelled" });
        respondJson(res, 200, { type: "accepted", commandId: randomUUID() });
        return;
      }
      default:
        respondJson(res, 400, { type: "rejected", reason: "UNKNOWN_COMMAND" });
    }
    return;
  }

  respondJson(res, 404, { error: "NOT_FOUND" });
});

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`Skill evaluator mock listening on http://127.0.0.1:${PORT}\n`);
});
