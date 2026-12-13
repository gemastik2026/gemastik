import { App } from "@modelcontextprotocol/ext-apps";
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

type StatusItem = {
  record_type?: string;
  ticket_number?: string;
  parent_ticket_number?: string | null;
  rincian_informasi?: string;
  objection_type?: string | null;
  objection_reason?: string | null;
  status?: string;
  created_at?: string;
  first_responded_at?: string | null;
  processed_at?: string | null;
  admin_response?: string | null;
  rejection_reason?: string | null;
  service_code?: string;
  applicant?: string;
  updated_at?: string;
  events?: Array<{ status?: string; reason?: string | null; created_at?: string }>;
};

type SearchItem = {
  ticket_number?: string;
  rincian_informasi?: string;
  status?: string;
  created_at?: string;
  processed_at?: string;
};

type ReadState = {
  kind?: "status" | "search";
  status?: "ok" | "empty" | "denied" | "unavailable";
  message?: string;
  items?: Array<StatusItem | SearchItem>;
  statistics?: {
    information_requests?: { total: number; pending: number; approved: number; rejected: number };
    objections?: { total: number; pending: number; responded: number };
  };
  server_now?: string;
  page?: number;
  page_size?: number;
  total_items?: number;
  total_pages?: number;
  years?: number[];
  query?: {
    search?: string;
    decision?: string;
    year?: string;
    nik?: string;
    ticket_number?: string;
  };
};

const kind = document.body.dataset.view === "search" ? "search" : "status";

const app = new App(
  { name: kind === "search" ? "Informasi Publik PPID" : "Status layanan", version: "2.0.0" },
  { tools: {} },
  { autoResize: false },
);

async function readState(args: Record<string, unknown>): Promise<ReadState | null> {
  const result = await app.callServerTool({ name: "read_app_state", arguments: args });
  if (result.isError) return null;
  const structured = result.structuredContent as { state?: ReadState } | undefined;
  return structured?.state ?? null;
}

function formatDate(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("id-ID");
}

function formatDateTime(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })} WIB`;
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
  return STATUS_LABELS[value] ?? value.replaceAll("_", " ");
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
        <strong>Akses ditolak.</strong> Data ini bukan milik sesi warga Anda.
      </div>
    );
  }
  if (state.status === "unavailable") {
    return (
      <div className="notice notice--failed" role="alert">
        <strong>Layanan instansi tidak tersedia.</strong> {state.message ?? "Coba lagi nanti."}
        <button type="button" onClick={onRetry}>
          Coba lagi
        </button>
      </div>
    );
  }
  if (state.status === "empty" || (state.items?.length ?? 0) === 0) {
    return (
      <div className="notice notice--empty" role="status">
        <strong>Tidak ada hasil.</strong>{" "}
        {kind === "search"
          ? "Anda dapat mengajukan permohonan informasi untuk data yang belum tersedia."
          : "Periksa kembali nomor tiket atau NIK yang Anda masukkan."}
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
  const tick = useMinuteTick();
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

  void tick;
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

  const items = (state?.items ?? []) as StatusItem[];
  const page = state?.page ?? 1;
  const totalPages = state?.total_pages ?? 0;

  return (
    <div className="read-app">
      <Header
        title="Status pengajuan"
        subtitle="Lacak tiket induk dan keberatan. Setiap tahap berasal dari instansi."
      />
      <div className="toolbar">
        <label htmlFor="status-query">Nomor tiket atau NIK</label>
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
                <dt>Jenis</dt>
                <dd>{item.record_type === "objection" ? "Keberatan" : "Permohonan"}</dd>
              </div>
              {item.parent_ticket_number ? (
                <div>
                  <dt>Tiket induk</dt>
                  <dd>{item.parent_ticket_number}</dd>
                </div>
              ) : null}
              {item.objection_type ? (
                <div>
                  <dt>Jenis keberatan</dt>
                  <dd>{item.objection_type}</dd>
                </div>
              ) : null}
              <div>
                <dt>Diajukan</dt>
                <dd>{formatDateTime(item.created_at)}</dd>
              </div>
              <div>
                <dt>Mulai diproses</dt>
                <dd>
                  {item.first_responded_at
                    ? formatDateTime(item.first_responded_at)
                    : item.status === "pending"
                      ? "Belum diproses"
                      : "Tidak tercatat"}
                </dd>
              </div>
              <div>
                <dt>Selesai</dt>
                <dd>
                  {item.processed_at
                    ? formatDateTime(item.processed_at)
                    : item.status === "in_progress"
                      ? "Berjalan"
                      : "—"}
                </dd>
              </div>
              <div>
                <dt>Waktu respons pertama</dt>
                <dd>
                  {item.first_responded_at
                    ? formatDuration(durationSeconds(item.created_at, item.first_responded_at))
                    : item.status === "pending"
                      ? `Menunggu ${formatDuration(durationSeconds(item.created_at, nowIso))}`
                      : "Tidak tercatat"}
                </dd>
              </div>
              <div>
                <dt>Waktu penyelesaian</dt>
                <dd>
                  {item.processed_at
                    ? formatDuration(durationSeconds(item.created_at, item.processed_at))
                    : `Berjalan ${formatDuration(durationSeconds(item.created_at, nowIso))}`}
                </dd>
              </div>
            </dl>
            {item.status === "in_progress" && item.first_responded_at ? (
              <p className="response">
                <strong>Sedang Diproses.</strong> Petugas PPID mulai memproses pengajuan Anda pada{" "}
                {formatDateTime(item.first_responded_at)}.
              </p>
            ) : null}
            {item.admin_response ? (
              <p className="response">
                <strong>Respons resmi:</strong> {item.admin_response}
              </p>
            ) : null}
            {item.rejection_reason ? (
              <p className="response response--rejected">
                <strong>Alasan penolakan:</strong> {item.rejection_reason}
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
            Sebelumnya
          </button>
          <span>
            Halaman {page} dari {totalPages}
          </span>
          <button
            type="button"
            disabled={page >= totalPages || loading}
            onClick={() => void load(queryRef.current, page + 1)}
          >
            Berikutnya
          </button>
        </nav>
      ) : null}
    </div>
  );
}

function SearchApp({ initial }: { initial: ReadState | null }) {
  const [state, setState] = useState<ReadState | null>(initial);
  const [search, setSearch] = useState("");
  const [decision, setDecision] = useState("all");
  const [year, setYear] = useState("");
  const [loading, setLoading] = useState(false);
  const filters = useRef({ search: "", decision: "all", year: "" });

  const load = useCallback(async (page = 1) => {
    setLoading(true);
    try {
      const next = await readState({
        search: filters.current.search,
        decision: filters.current.decision,
        year: filters.current.year || undefined,
        page,
        page_size: 10,
      });
      if (next) setState(next);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initial) setState(initial);
  }, [initial]);

  useEffect(() => {
    void load();
  }, [load]);

  const items = (state?.items ?? []) as SearchItem[];
  const stats = state?.statistics;
  const page = state?.page ?? 1;
  const totalPages = state?.total_pages ?? 0;
  const years = useMemo(() => state?.years ?? [], [state]);

  return (
    <div className="read-app">
      <Header
        title="Informasi publik PPID"
        subtitle="Cari arsip permohonan yang telah selesai diputuskan."
      />
      <section className="stats" aria-label="Statistik layanan">
        <div>
          <strong>{stats?.information_requests?.total ?? "—"}</strong>
          <span>Permohonan</span>
        </div>
        <div>
          <strong>{stats?.information_requests?.approved ?? "—"}</strong>
          <span>Disetujui</span>
        </div>
        <div>
          <strong>{stats?.objections?.total ?? "—"}</strong>
          <span>Keberatan</span>
        </div>
      </section>
      <div className="toolbar toolbar--grid">
        <label htmlFor="search-query">Kata kunci</label>
        <input
          id="search-query"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            filters.current = { search, decision, year };
            void load();
          }}
          placeholder="Laporan, anggaran, dokumen…"
        />
        <label htmlFor="search-decision">Keputusan</label>
        <select
          id="search-decision"
          value={decision}
          onChange={(event) => {
            setDecision(event.target.value);
          }}
        >
          <option value="all">Semua</option>
          <option value="approved">Disetujui</option>
          <option value="rejected">Ditolak</option>
        </select>
        <label htmlFor="search-year">Tahun</label>
        <select
          id="search-year"
          value={year}
          onChange={(event) => {
            setYear(event.target.value);
          }}
        >
          <option value="">Semua tahun</option>
          {years.map((item) => (
            <option key={item} value={String(item)}>
              {item}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={loading}
          onClick={() => {
            filters.current = { search, decision, year };
            void load();
          }}
        >
          {loading ? "Mencari…" : "Cari arsip"}
        </button>
      </div>
      {state ? <Notice state={state} onRetry={() => void load(page)} /> : null}
      <ul className="items">
        {items.map((item) => (
          <li key={item.ticket_number} className="card">
            <div className="card__head">
              <strong>{item.ticket_number ?? "Tanpa tiket"}</strong>
              <span className={`badge badge--${item.status ?? "unknown"}`}>
                {statusLabel(item.status)}
              </span>
            </div>
            <p>{item.rincian_informasi ?? "—"}</p>
            <dl>
              <div>
                <dt>Diajukan</dt>
                <dd>{formatDate(item.created_at)}</dd>
              </div>
              <div>
                <dt>Diputuskan</dt>
                <dd>{formatDate(item.processed_at)}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
      {state?.status === "empty" ? (
        <button
          type="button"
          className="primary"
          onClick={() =>
            void app
              .sendMessage({
                role: "user",
                content: [
                  {
                    type: "text",
                    text: "Saya ingin mengajukan permohonan informasi karena arsip yang saya cari tidak tersedia.",
                  },
                ],
              })
              .catch(() => undefined)
          }
        >
          Ajukan permohonan informasi
        </button>
      ) : null}
      {totalPages > 1 ? (
        <nav className="pager" aria-label="Halaman hasil">
          <button type="button" disabled={page <= 1 || loading} onClick={() => void load(page - 1)}>
            Sebelumnya
          </button>
          <span>
            Halaman {page} dari {totalPages}
          </span>
          <button
            type="button"
            disabled={page >= totalPages || loading}
            onClick={() => void load(page + 1)}
          >
            Berikutnya
          </button>
        </nav>
      ) : null}
    </div>
  );
}

// eslint-disable-next-line @typescript-eslint/no-deprecated -- ext-apps still supports setters; the app is removed with its iframe.
app.ontoolresult = (params) => {
  const structured = params.structuredContent as { state?: ReadState } | undefined;
  if (!structured?.state) return;
  // The host pushes the initial state; read views then own their filters.
  window.dispatchEvent(new CustomEvent("mcp-app-state", { detail: structured.state }));
};

function ReadApp() {
  const [initial, setInitial] = useState<ReadState | null>(null);
  useEffect(() => {
    const handler = (event: Event) => {
      setInitial((event as CustomEvent<ReadState>).detail);
    };
    window.addEventListener("mcp-app-state", handler);
    return () => {
      window.removeEventListener("mcp-app-state", handler);
    };
  }, []);
  return kind === "search" ? <SearchApp initial={initial} /> : <StatusApp initial={initial} />;
}

const container = document.getElementById("root");

void app
  .connect()
  .then(() => {
    if (!container) return;
    createRoot(container).render(
      <StrictMode>
        <ReadApp />
      </StrictMode>,
    );
  })
  .catch(() => {
    if (container) container.textContent = "Aplikasi tidak dapat dimuat. Lanjutkan melalui chat.";
  });
