import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "a".repeat(40),
    SUPABASE_SECRET_KEY: "a".repeat(40),
    APP_URL: "http://localhost:3000",
    GOV_AGENT_INSTITUTION_SLUG: "test",
    GOV_AGENT_AGENT_NAME: "test",
    MCP_CREDENTIAL_KEY_BASE64: Buffer.from("b".repeat(32)).toString("base64"),
    GOV_AGENT_COOKIE_HASH_KEY: Buffer.from("a".repeat(32)).toString("base64"),
    GOV_AGENT_TRUSTED_IP_HEADER: "x-real-ip",
  }),
}));

const mockServiceInstance = {
  createConversation: vi.fn(),
  resumeConversation: vi.fn(),
  newConversation: vi.fn(),
  getConversation: vi.fn(),
  runTurn: vi.fn(),
  deleteConversation: vi.fn(),
};

vi.mock("@/lib/gov-agent/service", () => ({
  GovAgentServiceImpl: function () {
    return mockServiceInstance;
  },
}));

vi.mock("@/lib/gov-agent/repository", () => ({
  GovAgentRepositoryImpl: vi.fn(),
}));

const mockHttp = {
  getBindingCookie: vi.fn(),
  generateBindingToken: vi.fn(),
  applyBindingCookie: vi.fn(),
  setBindingCookie: vi.fn(),
  refreshBindingCookie: vi.fn(),
  clearBindingCookie: vi.fn(),
  checkOrigin: vi.fn(),
  getClientIp: vi.fn(),
  parseRequestBody: vi.fn(),
};

vi.mock("@/lib/gov-agent/http", () => mockHttp);

const mockAttachmentRepository = {
  loadOwnedAttachment: vi.fn(),
  loadArtifact: vi.fn(),
};

vi.mock("@/lib/gov-agent/attachments/repository", () => ({
  AttachmentRepositoryImpl: class {
    loadOwnedAttachment = mockAttachmentRepository.loadOwnedAttachment;
    loadArtifact = mockAttachmentRepository.loadArtifact;
  },
}));

vi.mock("@/lib/gov-agent/live-agent", () => ({
  loadLiveGovAgent: vi.fn(),
}));

describe("POST /api/gov-agent/conversations", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockHttp.getBindingCookie.mockReturnValue(null);
    mockHttp.generateBindingToken.mockReturnValue({ token: "mock-token", hash: "mock-hash-new" });
    mockHttp.applyBindingCookie.mockReturnValue("mock-hash-new");
    mockServiceInstance.createConversation.mockResolvedValue({
      conversationId: "conv-1",
      version: 0,
      state: "routing",
      messages: [],
      prompt: null,
    });
  });

  it("returns 201 with ConversationView and sets cookie for new binding", async () => {
    const { POST } = await import(
      "@/app/api/gov-agent/conversations/route"
    );
    const req = new NextRequest("http://localhost", { method: "POST" });
    const res = await POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.conversationId).toBe("conv-1");
    expect(mockServiceInstance.createConversation).toHaveBeenCalledWith(
      "mock-hash-new",
    );
    expect(mockHttp.generateBindingToken).toHaveBeenCalled();
    expect(mockHttp.applyBindingCookie).toHaveBeenCalled();
  });

  it("returns 201 with existing binding cookie (no new cookie)", async () => {
    mockHttp.getBindingCookie.mockReturnValue("existing-hash");
    mockHttp.getBindingCookie
      .mockReturnValueOnce("existing-hash")
      .mockReturnValueOnce("existing-hash");

    const { POST } = await import(
      "@/app/api/gov-agent/conversations/route"
    );
    const req = new NextRequest("http://localhost", { method: "POST" });
    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(mockServiceInstance.createConversation).toHaveBeenCalledWith(
      "existing-hash",
    );
    expect(mockHttp.generateBindingToken).not.toHaveBeenCalled();
    expect(mockHttp.applyBindingCookie).not.toHaveBeenCalled();
  });
});

describe("GET /api/gov-agent/conversations/:id", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockHttp.getBindingCookie.mockReturnValue("hash-xyz");
    mockServiceInstance.getConversation.mockResolvedValue({
      conversationId: "conv-1",
      version: 3,
      state: "completed",
      messages: [],
      prompt: null,
    });
  });

  it("returns 200 with ConversationView when cookie matches", async () => {
    const { GET } = await import(
      "@/app/api/gov-agent/conversations/[conversationId]/route"
    );
    const req = new NextRequest("http://localhost");
    const res = await GET(req, {
      params: Promise.resolve({ conversationId: "conv-1" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.conversationId).toBe("conv-1");
    expect(mockServiceInstance.getConversation).toHaveBeenCalledWith(
      "conv-1",
      "hash-xyz",
    );
  });

  it("returns 401 when no binding cookie", async () => {
    mockHttp.getBindingCookie.mockReturnValue(null);

    const { GET } = await import(
      "@/app/api/gov-agent/conversations/[conversationId]/route"
    );
    const req = new NextRequest("http://localhost");
    const res = await GET(req, {
      params: Promise.resolve({ conversationId: "conv-1" }),
    });
    expect(res.status).toBe(401);
  });
});

describe("DELETE /api/gov-agent/conversations/:id", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockHttp.getBindingCookie.mockReturnValue("hash-xyz");
    mockServiceInstance.deleteConversation.mockResolvedValue(undefined);
  });

  it("returns 204 without clearing cookie", async () => {
    const { DELETE } = await import(
      "@/app/api/gov-agent/conversations/[conversationId]/route"
    );
    const req = new NextRequest("http://localhost", { method: "DELETE" });
    const res = await DELETE(req, {
      params: Promise.resolve({ conversationId: "conv-1" }),
    });
    expect(res.status).toBe(204);
    expect(mockServiceInstance.deleteConversation).toHaveBeenCalledWith(
      "conv-1",
      "hash-xyz",
    );
    expect(mockHttp.clearBindingCookie).not.toHaveBeenCalled();
  });

  it("returns 401 when no binding cookie", async () => {
    mockHttp.getBindingCookie.mockReturnValue(null);

    const { DELETE } = await import(
      "@/app/api/gov-agent/conversations/[conversationId]/route"
    );
    const req = new NextRequest("http://localhost", { method: "DELETE" });
    const res = await DELETE(req, {
      params: Promise.resolve({ conversationId: "conv-1" }),
    });
    expect(res.status).toBe(401);
  });
});

describe("POST /api/gov-agent/conversations/:id/turns", () => {
  const validTurnRequest = {
    expectedVersion: 0,
    idempotencyKey: "00000000-0000-4000-8000-000000000010",
    input: { type: "message", text: "Halo" },
  };

  function mockStream() {
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            JSON.stringify({
              version: 1,
              type: "done",
              messageId: null,
              finalState: "completed",
              snapshotVersion: 1,
            }) + "\n",
          ),
        );
        controller.close();
      },
    });
  }

  beforeEach(() => {
    vi.resetAllMocks();
    mockHttp.getBindingCookie.mockReturnValue("hash-xyz");
    mockHttp.checkOrigin.mockImplementation(() => {});
    mockHttp.getClientIp.mockReturnValue("127.0.0.1");
    mockHttp.parseRequestBody.mockResolvedValue(validTurnRequest);
    mockServiceInstance.runTurn.mockResolvedValue(mockStream());
  });

  it("returns 200 with application/x-ndjson stream on valid turn", async () => {
    const { POST } = await import(
      "@/app/api/gov-agent/conversations/[conversationId]/turns/route"
    );
    const req = new NextRequest("http://localhost", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: JSON.stringify(validTurnRequest),
    });
    const res = await POST(req, {
      params: Promise.resolve({ conversationId: "conv-1" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(
      "application/x-ndjson; charset=utf-8",
    );
    expect(mockServiceInstance.runTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-1",
        bindingHash: "hash-xyz",
      }),
    );
  });

  it("returns 401 when no binding cookie", async () => {
    mockHttp.getBindingCookie.mockReturnValue(null);

    const { POST } = await import(
      "@/app/api/gov-agent/conversations/[conversationId]/turns/route"
    );
    const req = new NextRequest("http://localhost", {
      method: "POST",
      body: JSON.stringify(validTurnRequest),
    });
    const res = await POST(req, {
      params: Promise.resolve({ conversationId: "conv-1" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 400 when request body is invalid", async () => {
    mockHttp.parseRequestBody.mockRejectedValue(new Error("INVALID_JSON"));

    const { POST } = await import(
      "@/app/api/gov-agent/conversations/[conversationId]/turns/route"
    );
    const req = new NextRequest("http://localhost", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: "bad json",
    });
    const res = await POST(req, {
      params: Promise.resolve({ conversationId: "conv-1" }),
    });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/gov-agent/conversations/current", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockHttp.getBindingCookie.mockReturnValue(null);
    mockHttp.generateBindingToken.mockReturnValue({ token: "mock-token", hash: "mock-hash-new" });
    mockHttp.applyBindingCookie.mockReturnValue("mock-hash-new");
    mockServiceInstance.newConversation.mockResolvedValue({
      conversationId: "conv-1",
      version: 0,
      state: "routing",
      messages: [],
      prompt: null,
    });
    mockServiceInstance.resumeConversation.mockResolvedValue({
      conversationId: "conv-1",
      version: 2,
      state: "routing",
      messages: [],
      prompt: null,
    });
  });

  it("returns 201 with new conversation and sets cookie for new binding", async () => {
    const { POST } = await import(
      "@/app/api/gov-agent/conversations/current/route"
    );
    const req = new NextRequest("http://localhost", { method: "POST" });
    const res = await POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.conversationId).toBe("conv-1");
    expect(mockServiceInstance.newConversation).toHaveBeenCalledWith("mock-hash-new");
    expect(mockHttp.generateBindingToken).toHaveBeenCalled();
    expect(mockHttp.applyBindingCookie).toHaveBeenCalled();
  });

  it("returns 200 with resumed conversation for existing binding", async () => {
    mockHttp.getBindingCookie.mockReturnValue("existing-hash");

    const { POST } = await import(
      "@/app/api/gov-agent/conversations/current/route"
    );
    const req = new NextRequest("http://localhost", { method: "POST" });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.conversationId).toBe("conv-1");
    expect(body.version).toBe(2);
    expect(mockServiceInstance.resumeConversation).toHaveBeenCalledWith("existing-hash");
    expect(mockHttp.refreshBindingCookie).toHaveBeenCalled();
  });
});

describe("GET /api/gov-agent/conversations/current", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockHttp.getBindingCookie.mockReturnValue("hash-xyz");
    mockServiceInstance.resumeConversation.mockResolvedValue({
      conversationId: "conv-1",
      version: 2,
      state: "routing",
      messages: [],
      prompt: null,
    });
  });

  it("returns 200 with ConversationView", async () => {
    const { GET } = await import(
      "@/app/api/gov-agent/conversations/current/route"
    );
    const req = new NextRequest("http://localhost");
    const res = await GET(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.conversationId).toBe("conv-1");
    expect(mockServiceInstance.resumeConversation).toHaveBeenCalledWith("hash-xyz");
    expect(mockHttp.refreshBindingCookie).toHaveBeenCalled();
  });

  it("returns 401 when no binding cookie", async () => {
    mockHttp.getBindingCookie.mockReturnValue(null);

    const { GET } = await import(
      "@/app/api/gov-agent/conversations/current/route"
    );
    const req = new NextRequest("http://localhost");
    const res = await GET(req);
    expect(res.status).toBe(401);
  });
});

describe("DELETE /api/gov-agent/conversations/current", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockHttp.getBindingCookie.mockReturnValue("hash-xyz");
    mockServiceInstance.newConversation.mockResolvedValue({
      conversationId: "conv-2",
      version: 0,
      state: "routing",
      messages: [],
      prompt: null,
    });
  });

  it("requests cleanup without clearing the anonymity binding", async () => {
    const { DELETE } = await import(
      "@/app/api/gov-agent/conversations/current/route"
    );
    const req = new NextRequest("http://localhost", { method: "DELETE" });
    const res = await DELETE(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      conversationId: expect.any(String),
      version: 0,
      messages: [],
    });
    expect(mockServiceInstance.newConversation).toHaveBeenCalledWith("hash-xyz");
    expect(mockHttp.refreshBindingCookie).not.toHaveBeenCalled();
  });

  it("returns 401 when no binding cookie", async () => {
    mockHttp.getBindingCookie.mockReturnValue(null);

    const { DELETE } = await import(
      "@/app/api/gov-agent/conversations/current/route"
    );
    const req = new NextRequest("http://localhost", { method: "DELETE" });
    const res = await DELETE(req);
    expect(res.status).toBe(401);
  });
});

describe("GET /api/gov-agent/conversations/:id/attachments/:attachmentId", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockHttp.getBindingCookie.mockReturnValue("hash-xyz");
    mockAttachmentRepository.loadArtifact.mockResolvedValue(null);
  });

  it("returns separate ready transport and context states for native images", async () => {
    mockAttachmentRepository.loadOwnedAttachment.mockResolvedValue({
      state: "ready",
      detectedMime: "image/png",
      declaredMime: "image/png",
      safeFailureCode: null,
    });

    const { GET } = await import(
      "@/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/route"
    );
    const res = await GET(new NextRequest("http://localhost"), {
      params: Promise.resolve({ conversationId: "conv-1", attachmentId: "attachment-1" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      transportState: "ready",
      contextState: "ready",
      failureCode: null,
    });
  });

  it("returns pending document context independently from a ready original", async () => {
    mockAttachmentRepository.loadOwnedAttachment.mockResolvedValue({
      state: "ready",
      detectedMime: "application/pdf",
      declaredMime: "application/pdf",
      safeFailureCode: null,
    });
    mockAttachmentRepository.loadArtifact.mockResolvedValue({
      processingState: "pending",
      safeFailureCode: null,
    });

    const { GET } = await import(
      "@/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/route"
    );
    const res = await GET(new NextRequest("http://localhost"), {
      params: Promise.resolve({ conversationId: "conv-1", attachmentId: "attachment-1" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      transportState: "ready",
      contextState: "pending",
      failureCode: null,
    });
  });

  it("preserves legacy transport readiness while marking unsupported context unavailable", async () => {
    mockAttachmentRepository.loadOwnedAttachment.mockResolvedValue({
      state: "attached_to_form",
      detectedMime: "application/zip",
      declaredMime: "application/zip",
      safeFailureCode: null,
    });

    const { GET } = await import(
      "@/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/route"
    );
    const res = await GET(new NextRequest("http://localhost"), {
      params: Promise.resolve({ conversationId: "conv-1", attachmentId: "attachment-1" }),
    });

    expect(await res.json()).toEqual({
      transportState: "ready",
      contextState: "unavailable",
      failureCode: null,
    });
  });
});
