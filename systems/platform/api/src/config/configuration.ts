import { z } from "zod";

const bool = z
  .string()
  .optional()
  .transform((value) => value === "true" || value === "1");

const boolFlag = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((value) => (value === undefined ? fallback : value === "true" || value === "1"));

const base64Key = z.string().refine(
  (value) => {
    try {
      return Buffer.from(value, "base64").byteLength === 32;
    } catch {
      return false;
    }
  },
  { message: "must decode to 32 bytes" },
);

const optionalUrl = z.preprocess(
  (value) => (value === "" || value === undefined ? undefined : value),
  z.url().optional(),
);

export function isSecureAppUrl(appUrl: string): boolean {
  return new URL(appUrl).protocol === "https:";
}

/**
 * `__Host-` cookies are only accepted by browsers when they carry `Secure`,
 * which local HTTP development cannot provide. Keep the hardened name for
 * HTTPS and fall back to a plain name for local HTTP.
 */
export function defaultCitizenCookieName(appUrl: string): string {
  return isSecureAppUrl(appUrl) ? "__Host-gov-agent" : "gov-agent";
}

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    API_PORT: z.coerce.number().int().positive().default(4000),
    APP_URL: z.url().default("http://localhost:3000"),
    DATABASE_URL: z.string().min(1).default("postgres://govagent:govagent@localhost:5432/govagent"),
    DATABASE_SSL: bool,
    DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),

    SESSION_COOKIE_NAME: z.string().min(1).default("gov_agent_session"),
    SESSION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(60 * 60 * 24 * 7),
    CITIZEN_COOKIE_NAME: z.string().min(1).optional(),
    CITIZEN_SESSION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(60 * 60 * 24 * 30),
    TRUSTED_ORIGIN: z.string().optional(),

    STORAGE_ENDPOINT: z.url().default("http://localhost:8333"),
    STORAGE_PUBLIC_ENDPOINT: optionalUrl,
    STORAGE_REGION: z.string().min(1).default("us-east-1"),
    STORAGE_ACCESS_KEY: z.string().min(1).default("govagent"),
    STORAGE_SECRET_KEY: z.string().min(1).default("govagent-secret"),
    STORAGE_FORCE_PATH_STYLE: bool.default(true),
    STORAGE_BUCKET_ATTACHMENTS: z.string().min(3).default("attachments"),
    STORAGE_BUCKET_STAGING: z.string().min(3).default("attachments-staging"),
    STORAGE_BUCKET_KNOWLEDGE: z.string().min(3).default("knowledge-files"),
    STORAGE_BUCKET_WEB_SCRAPE: z.string().min(3).default("web-scrape-files"),
    STORAGE_BUCKET_SKILLS: z.string().min(3).default("skill-packages"),
    STORAGE_BUCKET_LOGOS: z.string().min(3).default("institution-logos"),
    STORAGE_URL_TTL_SECONDS: z.coerce.number().int().positive().default(300),
    STORAGE_MAX_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(50 * 1024 * 1024),

    GOV_AGENT_ATTACHMENT_KEY: base64Key.default("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
    GOV_AGENT_COOKIE_HASH_KEY: base64Key.default("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
    MCP_CREDENTIAL_KEY_BASE64: base64Key.default("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),

    OLLAMA_BASE_URL: z.url().default("http://127.0.0.1:21434"),
    OLLAMA_MODEL: z.string().min(1).default("gemma4:26b"),
    OLLAMA_EMBEDDING_MODEL: z.string().min(1).default("bge-m3"),
    OLLAMA_CONTEXT_LENGTH: z.coerce.number().int().positive().default(32_768),
    GOV_AGENT_MAX_TOOL_STEPS: z.coerce.number().int().positive().max(32).default(8),
    GOV_AGENT_FORM_ENABLED: boolFlag(true),
    GOV_AGENT_FORM_AI_ENABLED: boolFlag(true),
    GOV_AGENT_MCP_APPS_ENABLED: boolFlag(false),
    KNOWLEDGE_CHUNK_SIZE: z.coerce.number().int().positive().default(1_200),
    KNOWLEDGE_CHUNK_OVERLAP: z.coerce.number().int().nonnegative().default(200),
    LIGHTRAG_ADAPTER_URL: optionalUrl,
    LIGHTRAG_SERVICE_TOKEN: z.string().optional(),
    LIGHTRAG_SIGNING_SECRET: z.string().optional(),
    LIGHTRAG_WORKSPACE_SECRET: base64Key.optional(),
    LIGHTRAG_RESPONSE_INSTRUCTIONS: z
      .string()
      .min(1)
      .default(
        "Jawab ringkas dalam bahasa Indonesia. Jangan sertakan bagian referensi, daftar sumber, atau metadata dokumen; platform menampilkan sitasi secara terpisah.",
      ),
    LIGHTRAG_QUERY_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
    LIGHTRAG_LEASE_TTL_SECONDS: z.coerce.number().int().min(5).max(900).default(300),
    LIGHTRAG_READ_LEASE_RENEW_MS: z.coerce.number().int().positive().default(30_000),
    KNOWLEDGE_MAX_ROUNDS: z.coerce.number().int().min(1).max(6).default(3),
    KNOWLEDGE_MAX_SPACES: z.coerce.number().int().min(1).max(8).default(5),
    KNOWLEDGE_MAX_CALLS: z.coerce.number().int().min(1).max(32).default(16),
    KNOWLEDGE_RETRIEVAL_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
    // Process-wide cap across concurrent conversations. AI Plane admits five
    // queries; keeping two in flight leaves headroom for rerank/synthesis.
    KNOWLEDGE_AI_PLANE_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
    KNOWLEDGE_RETRIEVE_TOP_K: z.coerce.number().int().min(1).max(24).default(10),
    KNOWLEDGE_RERANK_TOP_K: z.coerce.number().int().min(1).max(24).default(8),
    KNOWLEDGE_CONTEXT_CHUNKS: z.coerce.number().int().min(1).max(24).default(18),
    KNOWLEDGE_CONTEXT_CHAR_BUDGET: z.coerce.number().int().min(2_000).max(60_000).default(24_000),
    KNOWLEDGE_DEADLINE_MS: z.coerce.number().int().min(10_000).max(600_000).default(120_000),
    KNOWLEDGE_SYNTHESIS_RESERVE_MS: z.coerce
      .number()
      .int()
      .min(5_000)
      .max(300_000)
      .default(30_000),
    KNOWLEDGE_GENERATION_POLL_MS: z.coerce.number().int().positive().default(1_000),
    KNOWLEDGE_GENERATION_BUILD_TIMEOUT_MS: z.coerce.number().int().positive().default(900_000),
    KNOWLEDGE_GENERATION_VERIFY_QUERY: z
      .string()
      .min(1)
      .default("Ringkas informasi layanan publik yang tersedia"),
    FIRECRAWL_BASE_URL: optionalUrl,
    SCREENSHOT_FALLBACK_BASE_URL: optionalUrl,

    BOOTSTRAP_ADMIN_EMAIL: z.email().default("admin@govagent.local"),
    BOOTSTRAP_ADMIN_PASSWORD: z.string().min(12).default("govagent-admin-2026"),
    BOOTSTRAP_ADMIN_NAME: z.string().min(1).default("Platform Admin"),
    BOOTSTRAP_INSTITUTION_NAME: z.string().min(2).default("PPID"),
    BOOTSTRAP_INSTITUTION_SLUG: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .default("ppid"),
    BOOTSTRAP_AGENT_NAME: z.string().min(2).default("PPID Agent"),
    BOOTSTRAP_AGENT_INSTRUCTIONS: z
      .string()
      .default(
        "Anda adalah GovAgent layanan publik. Jawab hanya berdasarkan sumber resmi yang tersedia dan gunakan MCP untuk operasi instansi.",
      ),
    BOOTSTRAP_AGENT_FALLBACK: z
      .string()
      .default("Informasi ini belum dapat diverifikasi dari sumber resmi yang tersedia."),
    BOOTSTRAP_MCP_ENDPOINT: z.string().optional(),
    BOOTSTRAP_MCP_BEARER_TOKEN: z.string().optional(),

    WORKER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
    WORKER_LEASE_SECONDS: z.coerce.number().int().positive().default(90),
    WORKER_ID: z.string().optional(),
    INTERNAL_API_TOKEN: z.string().min(16).default("govagent-internal-token-2026"),
  })
  .refine((config) => config.KNOWLEDGE_SYNTHESIS_RESERVE_MS < config.KNOWLEDGE_DEADLINE_MS, {
    path: ["KNOWLEDGE_SYNTHESIS_RESERVE_MS"],
    message: "Must be smaller than KNOWLEDGE_DEADLINE_MS",
  })
  .transform((config) => ({
    ...config,
    CITIZEN_COOKIE_NAME: config.CITIZEN_COOKIE_NAME ?? defaultCitizenCookieName(config.APP_URL),
  }));

export type AppConfig = z.infer<typeof schema>;

export function validateConfig(raw: Record<string, unknown>): AppConfig {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const message = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "_root"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${message}`);
  }
  return parsed.data;
}
