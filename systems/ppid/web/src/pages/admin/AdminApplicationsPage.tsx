import { type SyntheticEvent, useEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { Eye, Search } from "lucide-react";
import { CollectionShell } from "@/components/admin/collection-shell";
import { CollectionTabs } from "@/components/admin/collection-tabs";
import { PageHeader } from "@/components/admin/page-header";
import { AdminStatusBadge } from "@/components/admin/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useQueueSummaryOptional } from "@/contexts/QueueSummaryContext";
import { apiFetch, formatDate } from "@/lib/api";
import type { ApplicationSummary, PaginatedResponse } from "@/types/api";

const PAGE_SIZE = 10;

function ApplicationTable({
  items,
  mode,
  returnTo,
}: {
  items: ApplicationSummary[];
  mode: "queue" | "history";
  returnTo: string;
}) {
  return (
    <div className="hidden overflow-x-auto @min-[900px]:block">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Nomor Tiket</TableHead>
            <TableHead>Nama Pemohon</TableHead>
            <TableHead>Topik Permohonan</TableHead>
            {mode === "history" ? <TableHead>Status</TableHead> : null}
            <TableHead>Tanggal Masuk</TableHead>
            <TableHead className="text-right">Aksi</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <TableRow key={item.id}>
              <TableCell className="whitespace-nowrap">
                <Badge
                  variant="outline"
                  className="rounded-full px-2.5 py-1 font-mono text-xs font-semibold"
                >
                  {item.ticket_number}
                </Badge>
              </TableCell>
              <TableCell className="font-medium text-foreground">{item.nama_lengkap}</TableCell>
              <TableCell className="max-w-xs truncate text-muted-foreground">
                {item.rincian_informasi}
              </TableCell>
              {mode === "history" ? (
                <TableCell>
                  <AdminStatusBadge kind="application" status={item.status} />
                </TableCell>
              ) : null}
              <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                {formatDate(item.created_at)}
              </TableCell>
              <TableCell className="text-right">
                <Button asChild variant="ghost" size="sm">
                  <Link to={`/admin/permohonan/${String(item.id)}`} state={{ from: returnTo }}>
                    <Eye data-icon="inline-start" />
                    Detail
                  </Link>
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function ApplicationMobileCards({
  items,
  mode,
  returnTo,
}: {
  items: ApplicationSummary[];
  mode: "queue" | "history";
  returnTo: string;
}) {
  return (
    <div
      className="flex flex-col gap-3 p-4 @min-[900px]:hidden"
      role="list"
      aria-label="Daftar permohonan mobile"
    >
      {items.map((item) => (
        <Card key={item.id} className="gap-3 rounded-lg py-0 shadow-none" role="listitem">
          <CardContent className="flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge
                variant="outline"
                className="rounded-full px-2.5 py-1 font-mono text-xs font-semibold"
              >
                {item.ticket_number}
              </Badge>
              {mode === "history" ? (
                <AdminStatusBadge kind="application" status={item.status} />
              ) : null}
            </div>

            <div className="flex flex-col gap-1">
              <p className="font-medium text-foreground">{item.nama_lengkap}</p>
              <p className="line-clamp-3 text-sm text-muted-foreground">{item.rincian_informasi}</p>
              <p className="text-sm text-muted-foreground">
                Tanggal masuk: {formatDate(item.created_at)}
              </p>
            </div>

            <Button asChild variant="outline" size="sm" className="w-full">
              <Link to={`/admin/permohonan/${String(item.id)}`} state={{ from: returnTo }}>
                <Eye data-icon="inline-start" />
                Detail
              </Link>
            </Button>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export default function AdminApplicationsPage({ mode }: { mode: "queue" | "history" }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const queueSummary = useQueueSummaryOptional();
  const summary = queueSummary?.summary ?? null;
  const page = Math.max(1, Number(searchParams.get("page")) || 1);
  const search = searchParams.get("search") ?? "";
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<PaginatedResponse<ApplicationSummary>>({ items: [], total: 0 });
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const status = mode === "queue" ? "pending" : "approved,rejected";
  const requestKey = `${status}|${String(page)}|${search}|${String(refreshKey)}`;
  const loading = loadedKey !== requestKey;
  const returnTo = `${location.pathname}${location.search}`;
  const tabSearch = search ? `?search=${encodeURIComponent(search)}` : "";

  useEffect(() => {
    const controller = new AbortController();
    const key = `${status}|${String(page)}|${search}|${String(refreshKey)}`;
    const params = new URLSearchParams({
      status,
      page: String(page),
      page_size: String(PAGE_SIZE),
    });

    if (search) {
      params.set("search", search);
    }

    apiFetch<PaginatedResponse<ApplicationSummary>>(`/api/admin/permohonan?${params.toString()}`, {
      signal: controller.signal,
    })
      .then((next) => {
        setData(next);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (!(caught instanceof DOMException && caught.name === "AbortError")) {
          setError(caught instanceof Error ? caught.message : "Data gagal dimuat.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadedKey(key);
        }
      });

    return () => {
      controller.abort();
    };
  }, [page, search, status, refreshKey]);

  const totalPages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  const emptyMessage = search
    ? "Permohonan tidak ditemukan."
    : mode === "queue"
      ? "Tidak ada permohonan dalam antrean."
      : "Belum ada riwayat permohonan.";
  const scopeTotal =
    summary === null ? null : mode === "queue" ? summary.pending : summary.approved + summary.rejected;
  const countText = search
    ? scopeTotal === null
      ? `${String(data.total)} hasil pencarian`
      : `${String(data.total)} hasil pencarian dari ${String(scopeTotal)} permohonan`
    : `Menampilkan ${String((page - 1) * PAGE_SIZE + 1)}–${String(
        Math.min(page * PAGE_SIZE, data.total),
      )} dari ${String(data.total)} permohonan`;

  const submitSearch = (event: SyntheticEvent) => {
    event.preventDefault();

    const term = searchInputRef.current?.value.trim() ?? "";
    const next = new URLSearchParams();
    if (term) {
      next.set("search", term);
    }
    next.set("page", "1");
    setError(null);
    setSearchParams(next);
  };

  const changePage = (value: number) => {
    const next = new URLSearchParams(searchParams);
    next.set("page", String(value));
    setError(null);
    setSearchParams(next);
  };

  return (
    <div className="flex flex-col gap-4 py-1 md:gap-5 md:py-2">
      <PageHeader
        title={mode === "queue" ? "Antrian Permohonan" : "Riwayat Permohonan"}
        description={
          mode === "queue"
            ? "Permohonan yang sedang menunggu tindakan admin."
            : "Permohonan yang telah disetujui atau ditolak."
        }
      />

      <CollectionShell
        loading={loading}
        className="w-full"
        toolbar={
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <CollectionTabs
                ariaLabel="Tampilan permohonan"
                tabs={[
                  {
                    label: "Antrean",
                    to: `/admin/permohonan/antrian${tabSearch}`,
                    active: mode === "queue",
                    count: summary?.pending,
                  },
                  {
                    label: "Riwayat",
                    to: `/admin/permohonan/riwayat${tabSearch}`,
                    active: mode === "history",
                  },
                ]}
              />

              <form onSubmit={submitSearch} className="flex w-full gap-2 lg:max-w-md" role="search">
                <div className="relative flex-1">
                  <label htmlFor="application-search" className="sr-only">
                    Cari permohonan
                  </label>
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    key={search}
                    id="application-search"
                    ref={searchInputRef}
                    className="pl-9"
                    defaultValue={search}
                    placeholder="Cari tiket, nama, atau topik"
                  />
                </div>
                <Button type="submit">Cari</Button>
              </form>
            </div>
          </div>
        }
        error={
          error ? (
            <div className="flex flex-col gap-3">
              <p>{error}</p>
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setError(null);
                    setRefreshKey((value) => value + 1);
                  }}
                >
                  Coba lagi
                </Button>
              </div>
            </div>
          ) : null
        }
        empty={!loading && data.items.length === 0 ? emptyMessage : null}
        pagination={
          !loading && data.total > 0 ? (
            <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {countText}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => {
                    changePage(page - 1);
                  }}
                >
                  Sebelumnya
                </Button>
                <span className="px-1 text-sm text-muted-foreground">
                  {page} / {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages}
                  onClick={() => {
                    changePage(page + 1);
                  }}
                >
                  Berikutnya
                </Button>
              </div>
            </div>
          ) : null
        }
      >
        <div>
          <ApplicationTable items={data.items} mode={mode} returnTo={returnTo} />
          <ApplicationMobileCards items={data.items} mode={mode} returnTo={returnTo} />
        </div>
      </CollectionShell>
    </div>
  );
}
