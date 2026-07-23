import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ServerRegistration } from "../../core/registry.js";
import type { PpidClient, InformationRequestDraft, CreateInput, LookupInput, ReconcileInput } from "./client.js";
import { projectSafeStatus, assertSafeOutput } from "./projection.js";
import { PpidError } from "./errors.js";
import { z } from "zod";

const draftSchema = z.object({
  nama_lengkap: z.string().min(1).max(255),
  nik: z.string().regex(/^\d{16}$/),
  alamat: z.string().min(1).max(5000),
  pekerjaan: z.string().min(1).max(255),
  no_telpon: z.string().regex(/^\d{8,15}$/),
  email: z.string().email().max(255),
  rincian_informasi: z.string().min(1).max(20000),
  tujuan_penggunaan: z.string().min(1).max(20000),
  cara_memperoleh: z.enum(["melihat_membaca", "mendengarkan", "salinan"]),
  cara_mendapatkan_salinan: z.enum(["ambil_langsung", "email", "pos", "kurir"]),
});

const lookupInputSchema = z.union([
  z.object({ ticket_number: z.string().min(1).max(50) }),
  z.object({ nik: z.string().regex(/^\d{16}$/) }),
]);

const reconcileInputSchema = z.object({
  idempotency_key: z.string().uuid(),
});

function mapError(err: PpidError) {
  return {
    success: false as const,
    error: { code: err.code, message: err.message, retryable: err.retryable },
  };
}

function createPpidTools(client: PpidClient) {
  return (server: McpServer) => {
    server.registerTool(
      "ppid.validate_information_request",
      {
        title: "Validate Information Request",
        description: "Validate an information request draft without submitting",
        inputSchema: draftSchema.shape,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async (input, { signal }) => {
        try {
          const result = await client.validate(input as InformationRequestDraft, signal ?? new AbortController().signal);
          const envelope = { success: true as const, data: result };
          assertSafeOutput(envelope);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(envelope) }],
            structuredContent: envelope,
          };
        } catch (err) {
          if (err instanceof PpidError) {
            const envelope = mapError(err);
            return { content: [{ type: "text" as const, text: JSON.stringify(envelope) }], structuredContent: envelope };
          }
          throw err;
        }
      }
    );

    server.registerTool(
      "ppid.create_information_request",
      {
        title: "Create Information Request",
        description: "Submit an information request on behalf of a citizen",
        inputSchema: draftSchema.extend({ idempotency_key: z.string().uuid() }).shape,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async (input, { signal }) => {
        try {
          const result = await client.create(input as CreateInput, signal ?? new AbortController().signal);
          const envelope = { success: true as const, data: result };
          assertSafeOutput(envelope);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(envelope) }],
            structuredContent: envelope,
          };
        } catch (err) {
          if (err instanceof PpidError) {
            const envelope = mapError(err);
            return { content: [{ type: "text" as const, text: JSON.stringify(envelope) }], structuredContent: envelope };
          }
          throw err;
        }
      }
    );

    server.registerTool(
      "ppid.lookup_status",
      {
        title: "Look Up Status",
        description: "Check the status of an information request by ticket number or NIK",
        inputSchema: lookupInputSchema,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async (input, { signal }) => {
        try {
          const result = await client.lookup(input as LookupInput, signal ?? new AbortController().signal);
          const safe = result.map(projectSafeStatus);
          const envelope = { success: true as const, data: safe };
          assertSafeOutput(envelope);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(envelope) }],
            structuredContent: envelope,
          };
        } catch (err) {
          if (err instanceof PpidError) {
            const envelope = mapError(err);
            return { content: [{ type: "text" as const, text: JSON.stringify(envelope) }], structuredContent: envelope };
          }
          throw err;
        }
      }
    );

    server.registerTool(
      "ppid.reconcile_information_request",
      {
        title: "Reconcile Information Request",
        description: "Reconcile a previously submitted idempotent request",
        inputSchema: reconcileInputSchema.shape,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async (input, { signal }) => {
        try {
          const result = await client.reconcile(input as ReconcileInput, signal ?? new AbortController().signal);
          const safe = result.map(projectSafeStatus);
          const envelope = { success: true as const, data: safe };
          assertSafeOutput(envelope);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(envelope) }],
            structuredContent: envelope,
          };
        } catch (err) {
          if (err instanceof PpidError) {
            const envelope = mapError(err);
            return { content: [{ type: "text" as const, text: JSON.stringify(envelope) }], structuredContent: envelope };
          }
          throw err;
        }
      }
    );
  };
}

export function createPpidRegistration(client: PpidClient): ServerRegistration {
  return {
    slug: "ppid",
    async createServer({ signal: _signal }: { signal: AbortSignal }) {
      const server = new McpServer(
        { name: "ppid", version: "1.0.0" },
        { capabilities: { tools: {} } }
      );
      createPpidTools(client)(server);
      return server;
    },
    async readiness(signal: AbortSignal) {
      return client.ready(signal);
    },
  };
}
