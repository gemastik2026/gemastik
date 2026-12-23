import { App } from "@modelcontextprotocol/ext-apps";
import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { createRoot, type Root } from "react-dom/client";
import { t } from "./i18n";

type StatusItem = {
  record_type?: string | undefined;
  ticket_number?: string | undefined;
  parent_ticket_number?: string | null | undefined;
  rincian_informasi?: string | undefined;
  objection_type?: string | null | undefined;
  objection_reason?: string | null | undefined;
  status?: string | undefined;
  created_at?: string | undefined;
  first_responded_at?: string | null | undefined;
  processed_at?: string | null | undefined;
  admin_response?: string | null | undefined;
  rejection_reason?: string | null | undefined;
  service_code?: string | undefined;
  applicant?: string | undefined;
  updated_at?: string | undefined;
  events?:
    | Array<{
        status?: string | undefined;
        reason?: string | null | undefined;
        created_at?: string | undefined;
      }>
    | undefined;
};

type ReadState = {
  kind?: "status" | undefined;
  status?: "ok" | "empty" | "denied" | "unavailable" | undefined;
  message?: string | undefined;
  items?: StatusItem[] | undefined;
  server_now?: string | undefined;
  page?: number | undefined;
  page_size?: number | undefined;
  total_items?: number | undefined;
  total_pages?: number | undefined;
  query?:
    | {
        nik?: string | undefined;
        ticket_number?: string | undefined;
      }
    | undefined;
};

const statusItemSchema: z.ZodType<StatusItem> = z.object({
  record_type: z.string().optional(),
  ticket_number: z.string().optional(),
  parent_ticket_number: z.string().nullable().optional(),
  rincian_informasi: z.string().optional(),
  objection_type: z.string().nullable().optional(),
  objection_reason: z.string().nullable().optional(),
  status: z.string().optional(),
  created_at: z.string().optional(),
  first_responded_at: z.string().nullable().optional(),
  processed_at: z.string().nullable().optional(),
  admin_response: z.string().nullable().optional(),
  rejection_reason: z.string().nullable().optional(),
  service_code: z.string().optional(),
  applicant: z.string().optional(),
  updated_at: z.string().optional(),
  events: z
    .array(
      z.object({
        status: z.string().optional(),
        reason: z.string().nullable().optional(),
        created_at: z.string().optional(),
      }),
    )
    .optional(),
});

const readStateSchema: z.ZodType<ReadState> = z.object({
  kind: z.enum(["status"]).optional(),
  status: z.enum(["ok", "empty", "denied", "unavailable"]).optional(),
  message: z.string().optional(),
  items: z.array(statusItemSchema).optional(),
  server_now: z.string().optional(),
  page: z.number().optional(),
  page_size: z.number().optional(),
  total_items: z.number().optional(),
  total_pages: z.number().optional(),
  query: z.object({ nik: z.string().optional(), ticket_number: z.string().optional() }).optional(),
});

function readStateFrom(value: unknown): ReadState | null {
  const parsed = readStateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function readStateEnvelope(value: unknown): ReadState | null {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !("state" in value)) {
    return null;
  }
  return readStateFrom(value.state);
}

const app = new App(
  { name: "Status layanan", version: "2.0.0" },
  { tools: {} },
  {
    autoResize: false,
  },
);

async function readState(args: Record<string, unknown>): Promise<ReadState | null> {
  const result = await app.callServerTool({ name: "read_app_state", arguments: args });
  if (result.isError) return null;
  return readStateEnvelope(result.structuredContent);
}

function formatDateTime(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const dateOptions: Intl.DateTimeFormatOptions = {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  };
  return `${date.toLocaleString("id-ID", dateOptions)} WIB`;
}

const STATUS_LABELS: Record<string, string> = {
  pending: "Menunggu",
  in_progress: "Sedang Diproses",
  approved: "Disetujui",
  rejected: "Ditolak",
  responded: "Ditanggapi",
};

function statusLabel(value?: string | null): string {
  if (!value) return "—";
  return STATUS_LABELS[value] ?? value.replace(/_/g, " ");
}

function durationSeconds(start?: string | null, end?: string | null): number | null {
  if (!start) return null;
  const startMs = new Date(start).getTime();
  const endMs = end ? new Date(end).getTime() : Number.NaN;
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null;
  return Math.max(0, (endMs - startMs) / 1000);
}

function formatDuration(totalSeconds: number | null): string {
  if (totalSeconds === null || !Number.isFinite(totalSeconds)) return "Tidak tercatat";
  const safeSeconds = Math.max(0, totalSeconds);
  if (safeSeconds < 60) return "<1 menit";
  const roundedMinutes = Math.round(safeSeconds / 60);
  const days = Math.floor(roundedMinutes / (24 * 60));
  const hours = Math.floor((roundedMinutes % (24 * 60)) / 60);
  const minutes = roundedMinutes % 60;
  return [
    days > 0 ? `${String(days)} hari` : null,
    hours > 0 ? `${String(hours)} jam` : null,
    minutes > 0 ? `${String(minutes)} menit` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

function useMinuteTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setTick((value) => value + 1);
    }, 60_000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);
  return tick;
}

function Header({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <header className="app-header">
      <h1>{title}</h1>
      <p>{subtitle}</p>
    </header>
  );
}

function Notice({ state, onRetry }: { state: ReadState; onRetry: () => void }) {
  if (state.status === "denied") {
    return (
      <div className="notice notice--denied" role="alert">
        <strong>{t("ui.akses-ditolak.e7bf45ff")}</strong> Data ini bukan milik sesi warga Anda.
      </div>
    );
  }
  if (state.status === "unavailable") {
    return (
      <div className="notice notice--failed" role="alert">
        <strong>{t("ui.layanan-instansi-tidak-tersedia.6857067f")}</strong>{" "}
        {state.message ?? "Coba lagi nanti."}
        <button type="button" onClick={onRetry}>
          {t("ui.coba-lagi.3a4d28a1")}
        </button>
      </div>
    );
  }
  if (state.status === "empty" || (state.items?.length ?? 0) === 0) {
    return (
      <div className="notice notice--empty" role="status">
        <strong>{t("ui.tidak-ada-hasil.9727002b")}</strong> Periksa kembali nomor tiket atau NIK
        yang Anda masukkan.
      </div>
    );
  }
  return null;
}

function StatusApp({ initial }: { initial: ReadState | null }) {
  const [state, setState] = useState<ReadState | null>(initial);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const queryRef = useRef("");
  useMinuteTick();
  const [clockAnchor, setClockAnchor] = useState({
    serverMs: Date.now(),
    localMs: Date.now(),
  });

  useEffect(() => {
    setClockAnchor({
      serverMs: state?.server_now ? new Date(state.server_now).getTime() : Date.now(),
      localMs: Date.now(),
    });
  }, [state?.server_now]);

  const nowMs = clockAnchor.serverMs + (Date.now() - clockAnchor.localMs);
  const nowIso = new Date(nowMs).toISOString();

  const load = useCallback(async (value: string, page = 1) => {
    setLoading(true);
    const trimmed = value.trim();
    const args: Record<string, unknown> = /^\d{16}$/.test(trimmed)
      ? { nik: trimmed, page, page_size: 5 }
      : trimmed
        ? { ticket_number: trimmed }
        : { page, page_size: 5 };
    try {
      const next = await readState(args);
      if (next) setState(next);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initial) setState(initial);
  }, [initial]);

  useEffect(() => {
    void load("");
  }, [load]);

  const items = state?.items ?? [];
  const page = state?.page ?? 1;
  const totalPages = state?.total_pages ?? 0;

  return (
    <div className="read-app">
      <Header
        title="Status pengajuan"
        subtitle="Lacak tiket induk dan keberatan. Setiap tahap berasal dari instansi."
      />
      <div className="toolbar">
        <label htmlFor="status-query">{t("ui.nomor-tiket-atau-nik.f5e84600")}</label>
        <input
          id="status-query"
          value={query}
          inputMode="numeric"
          placeholder="Tiket atau 16 digit NIK"
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            queryRef.current = query;
            void load(query);
          }}
        />
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            queryRef.current = query;
            void load(query);
          }}
        >
          {loading ? "Memuat…" : "Cari"}
        </button>
      </div>
      {state ? <Notice state={state} onRetry={() => void load(queryRef.current, page)} /> : null}
      <ul className="items">
        {items.map((item) => (
          <li key={`${item.record_type ?? "ticket"}-${item.ticket_number ?? ""}`} className="card">
            <div className="card__head">
              <strong>{item.ticket_number ?? "Tanpa tiket"}</strong>
              <span className="badge">{statusLabel(item.status)}</span>
            </div>
            <p>{item.rincian_informasi ?? item.objection_reason ?? "—"}</p>
            <dl>
              <div>
                <dt>{t("ui.jenis.fabb2b5c")}</dt>
                <dd>{item.record_type === "objection" ? "Keberatan" : "Permohonan"}</dd>
              </div>
              {item.parent_ticket_number ? (
                <div>
                  <dt>{t("ui.tiket-induk.949835e7")}</dt>
                  <dd>{item.parent_ticket_number}</dd>
                </div>
              ) : null}
              {item.objection_type ? (
                <div>
                  <dt>{t("ui.jenis-keberatan.03918eb5")}</dt>
                  <dd>{item.objection_type}</dd>
                </div>
              ) : null}
              <div>
                <dt>{t("ui.diajukan.2c509d53")}</dt>
                <dd>{formatDateTime(item.created_at)}</dd>
              </div>
              <div>
                <dt>{t("ui.mulai-diproses.7333e644")}</dt>
                <dd>
                  {item.first_responded_at
                    ? formatDateTime(item.first_responded_at)
                    : item.status === "pending"
                      ? "Belum diproses"
                      : "Tidak tercatat"}
                </dd>
              </div>
              <div>
                <dt>{t("ui.selesai.94388531")}</dt>
                <dd>
                  {item.processed_at
                    ? formatDateTime(item.processed_at)
                    : item.status === "in_progress"
                      ? "Berjalan"
                      : "—"}
                </dd>
              </div>
              <div>
                <dt>{t("ui.waktu-respons-pertama.82ae6591")}</dt>
                <dd>
                  {item.first_responded_at
                    ? formatDuration(durationSeconds(item.created_at, item.first_responded_at))
                    : item.status === "pending"
                      ? `Menunggu ${formatDuration(durationSeconds(item.created_at, nowIso))}`
                      : "Tidak tercatat"}
                </dd>
              </div>
              <div>
                <dt>{t("ui.waktu-penyelesaian.13060188")}</dt>
                <dd>
                  {item.processed_at
                    ? formatDuration(durationSeconds(item.created_at, item.processed_at))
                    : `Berjalan ${formatDuration(durationSeconds(item.created_at, nowIso))}`}
                </dd>
              </div>
            </dl>
            {item.status === "in_progress" && item.first_responded_at ? (
              <p className="response">
                <strong>{t("ui.sedang-diproses.b8c5d75f")}</strong> Petugas PPID mulai memproses
                pengajuan Anda pada {formatDateTime(item.first_responded_at)}.
              </p>
            ) : null}
            {item.admin_response ? (
              <p className="response">
                <strong>{t("ui.respons-resmi.97f68813")}</strong> {item.admin_response}
              </p>
            ) : null}
            {item.rejection_reason ? (
              <p className="response response--rejected">
                <strong>{t("ui.alasan-penolakan.a46ff933")}</strong> {item.rejection_reason}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      {totalPages > 1 ? (
        <nav className="pager" aria-label="Halaman hasil">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => void load(queryRef.current, page - 1)}
          >
            {t("ui.sebelumnya.c9caf74c")}
          </button>
          <span>
            {t("ui.halaman.33006587")}
            {page} dari {totalPages}
          </span>
          <button
            type="button"
            disabled={page >= totalPages || loading}
            onClick={() => void load(queryRef.current, page + 1)}
          >
            {t("ui.berikutnya.1b4ac3d4")}
          </button>
        </nav>
      ) : null}
    </div>
  );
}

let latestState: ReadState | null = null;
let root: Root | null = null;

app.addEventListener("toolresult", (params) => {
  const state = readStateEnvelope(params.structuredContent);
  if (!state) return;
  latestState = state;
  window.dispatchEvent(new CustomEvent("mcp-app-state", { detail: state }));
});

app.onteardown = () => {
  root?.unmount();
  root = null;
  latestState = null;
  return {};
};

function ReadApp() {
  const [initial, setInitial] = useState<ReadState | null>(latestState);
  useEffect(() => {
    const handler = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const next = readStateFrom(event.detail);
      if (next) setInitial(next);
    };
    window.addEventListener("mcp-app-state", handler);
    return () => {
      window.removeEventListener("mcp-app-state", handler);
    };
  }, []);
  return <StatusApp initial={initial} />;
}

const container = document.getElementById("root");

void app
  .connect()
  .then(() => {
    if (!container) return;
    root = createRoot(container);
    root.render(
      <StrictMode>
        <ReadApp />
      </StrictMode>,
    );
  })
  .catch(() => {
    if (container) container.textContent = "Aplikasi tidak dapat dimuat. Lanjutkan melalui chat.";
  });
