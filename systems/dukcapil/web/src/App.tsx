import { useEffect, useState, type ReactNode, type SyntheticEvent } from "react";
import DecisionDialog from "./components/DecisionDialog";
import {
  ApiError,
  decideApplication,
  downloadApplicationDocument,
  getApplication,
  getDashboardSummary,
  listApplications,
  type ApplicationDetail,
  type ApplicationListItem,
  type Summary,
} from "./api";
import { AuthProvider } from "./auth";
import { useAuth } from "./auth-context";
import "./styles.css";

const serviceLabels: Record<string, string> = {
  birth_certificate: "Akta Kelahiran",
  e_ktp: "KTP Elektronik",
  migration: "Pindah Domisili",
};
const statusLabels: Record<string, string> = {
  submitted: "Diterima",
  under_review: "Sedang ditinjau",
  approved: "Disetujui",
  rejected: "Ditolak",
};
const date = (value?: string) =>
  value
    ? new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(value),
      )
    : "-";

function navigate(path: string) {
  window.history.pushState({}, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
function usePath() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const update = () => {
      setPath(window.location.pathname);
    };
    window.addEventListener("popstate", update);
    return () => {
      window.removeEventListener("popstate", update);
    };
  }, []);
  return path;
}

function Loading() {
  return (
    <div className="center-state" role="status">
      <span className="spinner" /> Memuat workspace…
    </div>
  );
}
function ErrorState({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="state-card error-state" role="alert">
      <strong>Workspace belum dapat dimuat.</strong>
      <p>{message}</p>
      <button className="button secondary" onClick={retry}>
        Coba lagi
      </button>
    </div>
  );
}
function EmptyState() {
  return (
    <div className="state-card">
      <strong>Belum ada pengajuan.</strong>
      <p>Antrean akan muncul setelah pengajuan diterima melalui kanal resmi.</p>
    </div>
  );
}

function LoginPage() {
  const { isAuthenticated, isLoading, login } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!isLoading && isAuthenticated) navigate("/admin");
  }, [isAuthenticated, isLoading]);
  async function submit(event: SyntheticEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await login(username.trim(), password);
      setPassword("");
      navigate("/admin");
    } catch (caught) {
      setPassword("");
      setError(caught instanceof Error ? caught.message : "Login gagal. Silakan coba lagi.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login-layout">
      <section className="login-panel">
        <div className="login-card">
          <span className="eyebrow">RUANG KERJA PETUGAS</span>
          <h1>Masuk ke Workspace Admin Dukcapil</h1>
          <p className="muted">Gunakan akun internal yang disiapkan pengelola sistem.</p>
          <form
            onSubmit={(event) => {
              void submit(event);
            }}
            noValidate
          >
            {error && (
              <div className="alert" role="alert">
                {error}
              </div>
            )}
            <label htmlFor="admin-username">
              Username
              <input
                id="admin-username"
                autoComplete="username"
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                }}
                required
                autoFocus
              />
            </label>
            <label htmlFor="admin-password">
              Password
              <input
                id="admin-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                }}
                required
              />
            </label>
            <button className="button primary full" type="submit" disabled={busy}>
              {busy ? "Memproses…" : "Masuk ke workspace"}
            </button>
          </form>
        </div>
      </section>
      <aside className="login-aside">
        <div className="aside-mark">D</div>
        <p>Administrasi kependudukan diproses oleh petugas yang berwenang.</p>
        <span>DUKCAPIL · INTERNAL</span>
      </aside>
    </main>
  );
}

function AdminShell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const path = usePath();
  const [menu, setMenu] = useState(false);
  return (
    <div className="admin-shell">
      <aside className={`sidebar ${menu ? "open" : ""}`}>
        <div className="sidebar-brand">
          <span className="brand-mark">D</span>
          <span>
            <strong>Dukcapil</strong>
            <small>Workspace Admin Dukcapil</small>
          </span>
        </div>
        <nav aria-label="Navigasi workspace">
          <button
            className={path === "/admin" ? "active" : ""}
            onClick={() => {
              navigate("/admin");
            }}
          >
            Ringkasan
          </button>
          <button
            className={path.startsWith("/admin/applications") ? "active" : ""}
            onClick={() => {
              navigate("/admin/applications");
            }}
          >
            Antrean pengajuan
          </button>
        </nav>
        <div className="sidebar-note">
          <span className="dot" /> Kanal MCP aktif
          <br />
          <small>Data operasional privat</small>
        </div>
      </aside>
      <div className="workspace-area">
        <header className="admin-topbar">
          <button
            className="menu-button"
            aria-label="Buka navigasi"
            onClick={() => {
              setMenu(!menu);
            }}
          >
            ☰
          </button>
          <div>
            <span className="eyebrow">DUKCAPIL BOJONEGORO</span>
            <strong>Ruang Kerja Petugas</strong>
          </div>
          <div className="account">
            <span>{user?.username}</span>
            <button
              className="button ghost"
              onClick={() =>
                void logout().then(() => {
                  navigate("/admin/login");
                })
              }
            >
              Keluar
            </button>
          </div>
        </header>
        <main className="admin-main">{children}</main>
      </div>
    </div>
  );
}

function DashboardPage() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [page, setPage] = useState<ApplicationListItem[]>([]);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [loadedKey, setLoadedKey] = useState<number | null>(null);
  const loading = loadedKey !== refreshKey;
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([getDashboardSummary(), listApplications()])
      .then(([nextSummary, nextPage]) => {
        if (controller.signal.aborted) return;
        setSummary(nextSummary);
        setPage(nextPage.items);
        setError("");
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setError(caught instanceof Error ? caught.message : "Coba lagi beberapa saat.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadedKey(refreshKey);
      });
    return () => {
      controller.abort();
    };
  }, [refreshKey]);
  if (loading) return <Loading />;
  if (error)
    return (
      <ErrorState
        message={error}
        retry={() => {
          setError("");
          setRefreshKey((value) => value + 1);
        }}
      />
    );
  const cards = summary
    ? [
        { key: "total", label: "Total pengajuan", value: summary.total },
        { key: "queued", label: "Antrean baru", value: summary.queued },
        { key: "under_review", label: "Sedang ditinjau", value: summary.under_review },
        { key: "approved", label: "Disetujui", value: summary.approved },
      ]
    : [];
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">01 · IKHTISAR OPERASIONAL</span>
          <h1>Ringkasan pengajuan</h1>
          <p>Angka dan antrean yang bersumber dari data instansi.</p>
        </div>
        <button
          className="button primary"
          onClick={() => {
            navigate("/admin/applications");
          }}
        >
          Buka antrean <span>↗</span>
        </button>
      </div>
      <div className="indigo-callout">
        <div>
          <span className="eyebrow light">DUKCAPIL · HARI INI</span>
          <h2>Semua keputusan tercatat.</h2>
          <p>Periksa berkas dan simpan alasan pada setiap perubahan status.</p>
        </div>
        <span className="callout-arrow">↗</span>
      </div>
      <section className="metric-grid" aria-label="Statistik pengajuan">
        {cards.map((card) => (
          <div className="metric-card" key={card.key}>
            <span>{card.label}</span>
            <strong>{card.value}</strong>
          </div>
        ))}
      </section>
      <section className="section-block">
        <div className="section-title">
          <div>
            <span className="eyebrow">02 · TERBARU</span>
            <h2>Pengajuan terakhir</h2>
          </div>
          <button
            className="button link"
            onClick={() => {
              navigate("/admin/applications");
            }}
          >
            Lihat semua →
          </button>
        </div>
        {page.length ? <ApplicationTable items={page} /> : <EmptyState />}
      </section>
    </>
  );
}

function ApplicationTable({ items }: { items: ApplicationListItem[] }) {
  return (
    <div className="table-wrap">
      <table>
        <caption className="sr-only">Daftar pengajuan terbaru</caption>
        <thead>
          <tr>
            <th>Tiket</th>
            <th>Layanan</th>
            <th>Pemohon</th>
            <th>Status</th>
            <th>Diperbarui</th>
            <th>
              <span className="sr-only">Aksi</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.ticket_number}>
              <td className="mono">{item.ticket_number}</td>
              <td>{serviceLabels[item.service_code] ?? item.service_code}</td>
              <td>{item.applicant}</td>
              <td>
                <span className={`status ${item.status}`}>
                  {statusLabels[item.status] ?? item.status}
                </span>
              </td>
              <td className="muted">{date(item.updated_at)}</td>
              <td>
                <button
                  className="table-action"
                  aria-label={`Buka detail ${item.ticket_number}`}
                  onClick={() => {
                    navigate(`/admin/applications/${item.ticket_number}`);
                  }}
                >
                  Detail
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ApplicationsPage() {
  const [items, setItems] = useState<ApplicationListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState("");
  const [service, setService] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const requestKey = `${status}|${service}|${query}|${String(refreshKey)}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const loading = loadedKey !== requestKey;
  useEffect(() => {
    const controller = new AbortController();
    void listApplications({ status, serviceCode: service, search: query })
      .then((result) => {
        if (controller.signal.aborted) return;
        setItems(result.items);
        setTotal(result.total);
        setError("");
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setError(caught instanceof Error ? caught.message : "Coba lagi beberapa saat.");
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadedKey(`${status}|${service}|${query}|${String(refreshKey)}`);
        }
      });
    return () => {
      controller.abort();
    };
  }, [query, refreshKey, service, status]);
  const applyFilters = () => {
    setQuery(search);
    setRefreshKey((value) => value + 1);
  };
  return (
    <>
      <div className="page-heading compact">
        <div>
          <span className="eyebrow">02 · ANTREAN</span>
          <h1>Antrean pengajuan</h1>
          <p>{total} pengajuan ditemukan. Gunakan filter untuk mempersempit antrean.</p>
        </div>
      </div>
      <div className="filter-bar">
        <label htmlFor="search">
          Cari tiket
          <input
            id="search"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") applyFilters();
            }}
            placeholder="DKP-2026-…"
          />
        </label>
        <label htmlFor="status-filter">
          Status
          <select
            id="status-filter"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setQuery(search);
            }}
          >
            <option value="">Semua status</option>
            <option value="submitted">Diterima</option>
            <option value="under_review">Sedang ditinjau</option>
            <option value="approved">Disetujui</option>
            <option value="rejected">Ditolak</option>
          </select>
        </label>
        <label htmlFor="service-filter">
          Layanan
          <select
            id="service-filter"
            value={service}
            onChange={(event) => {
              setService(event.target.value);
              setQuery(search);
            }}
          >
            <option value="">Semua layanan</option>
            {Object.entries(serviceLabels).map(([key, value]) => (
              <option value={key} key={key}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <button className="button primary filter-button" onClick={applyFilters}>
          Terapkan
        </button>
      </div>
      {loading ? (
        <Loading />
      ) : error ? (
        <ErrorState
          message={error}
          retry={() => {
            setError("");
            setRefreshKey((value) => value + 1);
          }}
        />
      ) : items.length ? (
        <ApplicationTable items={items} />
      ) : (
        <EmptyState />
      )}
    </>
  );
}

function ApplicationDetailPage({ ticketNumber }: { ticketNumber: string }) {
  const [detail, setDetail] = useState<ApplicationDetail | null>(null);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [decisionError, setDecisionError] = useState("");
  const [downloadingDocumentId, setDownloadingDocumentId] = useState<string | null>(null);
  const [documentError, setDocumentError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const requestKey = `${ticketNumber}|${String(refreshKey)}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const loading = loadedKey !== requestKey;
  useEffect(() => {
    const controller = new AbortController();
    void getApplication(ticketNumber)
      .then((next) => {
        if (controller.signal.aborted) return;
        setDetail(next);
        setError("");
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setError(caught instanceof Error ? caught.message : "Detail belum dapat dimuat.");
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadedKey(`${ticketNumber}|${String(refreshKey)}`);
        }
      });
    return () => {
      controller.abort();
    };
  }, [refreshKey, ticketNumber]);
  if (loading) return <Loading />;
  if (error || !detail)
    return (
      <ErrorState
        message={error || "Pengajuan tidak ditemukan."}
        retry={() => {
          setError("");
          setRefreshKey((value) => value + 1);
        }}
      />
    );
  const application = detail;
  const canReview = detail.status === "submitted";
  const canDecide = detail.status === "under_review";
  async function submitDecision(status: "under_review" | "approved" | "rejected", reason: string) {
    setBusy(true);
    setDecisionError("");
    try {
      setDetail(await decideApplication(application.ticket_number, status, reason));
      setDialog(false);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setDecisionError("Status sudah berubah. Detail dimuat ulang.");
        setRefreshKey((value) => value + 1);
      } else
        setDecisionError(caught instanceof Error ? caught.message : "Keputusan belum tersimpan.");
    } finally {
      setBusy(false);
    }
  }
  async function downloadDocument(document: ApplicationDetail["documents"][number]) {
    if (!document.document_id) return;
    setDownloadingDocumentId(document.document_id);
    setDocumentError("");
    try {
      await downloadApplicationDocument(
        application.ticket_number,
        document.document_id,
        document.filename,
      );
    } catch (caught) {
      setDocumentError(caught instanceof Error ? caught.message : "Berkas belum dapat diunduh.");
    } finally {
      setDownloadingDocumentId(null);
    }
  }
  return (
    <>
      <button
        className="back-link"
        onClick={() => {
          navigate("/admin/applications");
        }}
      >
        ← Kembali ke antrean
      </button>
      <div className="page-heading detail-heading">
        <div>
          <span className="eyebrow">PENGAJUAN · {detail.ticket_number}</span>
          <h1>Detail pengajuan</h1>
          <p>
            {serviceLabels[detail.service_code] ?? detail.service_code} · pemohon {detail.applicant}
          </p>
        </div>
        <span className={`status large ${detail.status}`}>
          {statusLabels[detail.status] ?? detail.status}
        </span>
      </div>
      {decisionError && (
        <div className="alert" role="alert">
          {decisionError}
        </div>
      )}
      <div className="detail-grid">
        <section className="detail-card">
          <div className="section-title">
            <h2>Data pengajuan</h2>
            <span className="mono">{detail.ticket_number}</span>
          </div>
          <dl className="data-list">
            {Object.entries(detail.payload).map(([key, value]) => (
              <div key={key}>
                <dt>{key.replaceAll("_", " ")}</dt>
                <dd>{String(value)}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="detail-card">
          <div className="section-title">
            <h2>Berkas metadata</h2>
          </div>
          {documentError && (
            <p className="field-error" role="alert">
              {documentError}
            </p>
          )}
          {detail.documents.length ? (
            <ul className="document-meta">
              {detail.documents.map((document) => (
                <li key={document.document_id ?? document.field_key}>
                  <span>↳</span>
                  <div className="document-info">
                    <strong>{document.filename}</strong>
                    <small>
                      {document.mime_type} · {Math.ceil(document.size_bytes / 1024)} KB
                    </small>
                  </div>
                  {document.document_id ? (
                    <button
                      className="button secondary document-download"
                      aria-label={`Unduh ${document.filename}`}
                      disabled={downloadingDocumentId === document.document_id}
                      onClick={() => void downloadDocument(document)}
                    >
                      {downloadingDocumentId === document.document_id ? "Mengunduh…" : "Unduh"}
                    </button>
                  ) : (
                    <small className="document-unavailable">Berkas belum tersedia</small>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Tidak ada metadata berkas.</p>
          )}
        </section>
      </div>
      <section className="detail-card timeline-card">
        <div className="section-title">
          <h2>Timeline keputusan</h2>
          <div className="decision-actions">
            {canReview && (
              <button
                className="button primary"
                onClick={() => {
                  setDialog(true);
                }}
              >
                Tinjau pengajuan
              </button>
            )}
            {canDecide && (
              <button
                className="button primary"
                onClick={() => {
                  setDialog(true);
                }}
              >
                Catat keputusan
              </button>
            )}
          </div>
        </div>
        <ol className="timeline">
          {detail.events.map((event) => (
            <li key={`${event.status}-${event.created_at}`}>
              <span className="timeline-dot" />
              <div>
                <strong>{statusLabels[event.status] ?? event.status}</strong>
                <p>{event.reason}</p>
                <small>{date(event.created_at)}</small>
              </div>
            </li>
          ))}
        </ol>
      </section>
      <DecisionDialog
        application={detail}
        open={dialog}
        onClose={() => {
          setDialog(false);
        }}
        onSubmit={submitDecision}
        busy={busy}
        error={decisionError}
      />
    </>
  );
}

function Workspace() {
  const { isAuthenticated, isLoading } = useAuth();
  const path = usePath();
  useEffect(() => {
    if (!isLoading && !isAuthenticated && path !== "/admin/login") navigate("/admin/login");
    else if (!isLoading && isAuthenticated && path === "/") navigate("/admin");
  }, [isAuthenticated, isLoading, path]);
  if (isLoading) return <Loading />;
  if (!isAuthenticated) return <LoginPage />;
  let page: ReactNode = <DashboardPage />;
  if (path === "/admin/applications") page = <ApplicationsPage />;
  else if (path.startsWith("/admin/applications/"))
    page = <ApplicationDetailPage ticketNumber={decodeURIComponent(path.split("/").pop() ?? "")} />;
  else if (path === "/admin/login") {
    navigate("/admin");
    page = <DashboardPage />;
  } else if (path !== "/" && path !== "/admin")
    page = (
      <div className="state-card">
        <h1>Halaman tidak ditemukan</h1>
        <p>Rute workspace ini tidak tersedia.</p>
      </div>
    );
  return <AdminShell>{page}</AdminShell>;
}

export default function App() {
  return (
    <AuthProvider>
      <Workspace />
    </AuthProvider>
  );
}
