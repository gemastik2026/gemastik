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
import type { ObjectionSummary, PaginatedResponse } from "@/types/api";

const PAGE_SIZE = 10;

function ObjectionTable({
  items,
  mode,
  returnTo,
}: {
  items: ObjectionSummary[];
  mode: "queue" | "history";
  returnTo: string;
}) {
  return (
    <div className="hidden overflow-x-auto @min-[900px]:block">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>No. Registrasi</TableHead>
            <TableHead>No. Permohonan</TableHead>
            <TableHead>Nama Pemohon</TableHead>
            <TableHead>Jenis Keberatan</TableHead>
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
              <TableCell className="whitespace-nowrap">
                <Badge
                  variant="outline"
                  className="rounded-full px-2.5 py-1 font-mono text-xs font-semibold"
                >
                  {item.nomor_permohonan}
                </Badge>
              </TableCell>
              <TableCell className="font-medium text-foreground">{item.nama_lengkap}</TableCell>
              <TableCell className="max-w-xs text-muted-foreground">
                <p className="line-clamp-2">{item.jenis_keberatan}</p>
              </TableCell>
              {mode === "history" ? (
                <TableCell>
                  <AdminStatusBadge kind="objection" status={item.status} />
                </TableCell>
              ) : null}
              <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                {formatDate(item.created_at)}
              </TableCell>
              <TableCell className="text-right">
                <Button asChild variant="ghost" size="sm">
                  <Link to={`/admin/keberatan/${String(item.id)}`} state={{ from: returnTo }}>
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

function ObjectionMobileCards({
  items,
  mode,
  returnTo,
}: {
  items: ObjectionSummary[];
  mode: "queue" | "history";
  returnTo: string;
}) {
  return (
    <div
      className="flex flex-col gap-3 p-4 @min-[900px]:hidden"
      role="list"
      aria-label="Daftar keberatan mobile"
    >
      {items.map((item) => (
        <Card key={item.id} className="gap-3 rounded-lg py-0 shadow-none" role="listitem">
          <CardContent className="flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Badge
                variant="outline"
                className="rounded-full px-2.5 py-1 font-mono text-xs font-semibold"
              >
                {item.ticket_number}
              </Badge>
              {mode === "history" ? (
                <AdminStatusBadge kind="objection" status={item.status} />
              ) : null}
            </div>

            <div className="flex flex-col gap-1">
              <p className="font-medium text-foreground">{item.nama_lengkap}</p>
              <p className="text-sm text-muted-foreground">
                No. Permohonan: {item.nomor_permohonan}
              </p>
              <p className="line-clamp-3 text-sm text-muted-foreground">{item.jenis_keberatan}</p>
              <p className="text-sm text-muted-foreground">
                Tanggal masuk: {formatDate(item.created_at)}
              </p>
            </div>

            <Button asChild variant="outline" size="sm" className="w-full">
              <Link to={`/admin/keberatan/${String(item.id)}`} state={{ from: returnTo }}>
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

export default function AdminObjectionsPage({ mode }: { mode: "queue" | "history" }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const summary = useQueueSummaryOptional()?.summary ?? null;
  const page = Math.max(1, Number(searchParams.get("page")) || 1);
  const search = searchParams.get("search") ?? "";
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<PaginatedResponse<ObjectionSummary>>({ items: [], total: 0 });
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const status = mode === "queue" ? "pending" : "responded";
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

    apiFetch<PaginatedResponse<ObjectionSummary>>(`/api/admin/keberatan?${params.toString()}`, {
      signal: controller.signal,
    })
      .then((next) => {
        setData(next);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (!(caught instanceof DOMException && caught.name === "AbortError")) {
          setError(caught instanceof Error ? caught.message : "Data keberatan gagal dimuat.");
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
    ? "Keberatan tidak ditemukan."
    : mode === "queue"
      ? "Tidak ada keberatan dalam antrean."
      : "Belum ada riwayat keberatan.";
  const scopeTotal =
    summary === null
      ? null
      : mode === "queue"
        ? summary.objections_pending
        : summary.objections_responded;
  const countText = search
    ? scopeTotal === null
      ? `${String(data.total)} hasil pencarian`
      : `${String(data.total)} hasil pencarian dari ${String(scopeTotal)} keberatan`
    : `Menampilkan ${String((page - 1) * PAGE_SIZE + 1)}–${String(
        Math.min(page * PAGE_SIZE, data.total),
      )} dari ${String(data.total)} keberatan`;

  const submitSearch = (event: SyntheticEvent) => {
    event.preventDefault();

    const term = searchInputRef.current?.value.trim() ?? "";
    const next = new URLSearchParams({ page: "1" });
    if (term) {
      next.set("search", term);
    }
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
        title={mode === "queue" ? "Antrian Keberatan" : "Riwayat Keberatan"}
        description={
          mode === "queue"
            ? "Keberatan yang menunggu tanggapan Atasan PPID."
            : "Keberatan yang telah selesai ditanggapi."
        }
      />

      <CollectionShell
        loading={loading}
        className="w-full"
        toolbar={
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <CollectionTabs
                ariaLabel="Tampilan keberatan"
                tabs={[
                  {
                    label: "Antrean",
                    to: `/admin/keberatan/antrian${tabSearch}`,
                    active: mode === "queue",
                    count: summary?.objections_pending,
                  },
                  {
                    label: "Riwayat",
                    to: `/admin/keberatan/riwayat${tabSearch}`,
                    active: mode === "history",
                  },
                ]}
              />

              <form onSubmit={submitSearch} className="flex w-full gap-2 lg:max-w-md" role="search">
                <div className="relative flex-1">
                  <label htmlFor="objection-search" className="sr-only">
                    Cari keberatan
                  </label>
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    key={search}
                    id="objection-search"
                    ref={searchInputRef}
                    className="pl-9"
                    defaultValue={search}
                    placeholder="Cari registrasi, pemohon, atau no. permohonan"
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
          <ObjectionTable items={data.items} mode={mode} returnTo={returnTo} />
          <ObjectionMobileCards items={data.items} mode={mode} returnTo={returnTo} />
        </div>
      </CollectionShell>
    </div>
  );
}
