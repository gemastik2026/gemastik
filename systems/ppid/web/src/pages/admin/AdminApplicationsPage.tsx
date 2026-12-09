import { type SyntheticEvent, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Eye, Search } from "lucide-react";
import { CollectionShell } from "@/components/admin/collection-shell";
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
import { apiFetch, formatDate } from "@/lib/api";
import type { ApplicationSummary, PaginatedResponse } from "@/types/api";

const PAGE_SIZE = 10;

function ApplicationTable({ items }: { items: ApplicationSummary[] }) {
  return (
    <div className="hidden overflow-x-auto md:block">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Nomor Tiket</TableHead>
            <TableHead>Nama Pemohon</TableHead>
            <TableHead>Rincian Informasi</TableHead>
            <TableHead>Status</TableHead>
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
              <TableCell>
                <AdminStatusBadge kind="application" status={item.status} />
              </TableCell>
              <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                {formatDate(item.created_at)}
              </TableCell>
              <TableCell className="text-right">
                <Button asChild variant="ghost" size="sm">
                  <Link to={`/admin/permohonan/${String(item.id)}`}>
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

function ApplicationMobileCards({ items }: { items: ApplicationSummary[] }) {
  return (
    <div
      className="flex flex-col gap-3 p-4 md:hidden"
      role="list"
      aria-label="Daftar permohonan mobile"
    >
      {items.map((item) => (
        <Card key={item.id} className="py-0" role="listitem">
          <CardContent className="flex flex-col gap-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Badge
                variant="outline"
                className="rounded-full px-2.5 py-1 font-mono text-xs font-semibold"
              >
                {item.ticket_number}
              </Badge>
              <AdminStatusBadge kind="application" status={item.status} />
            </div>

            <div className="flex flex-col gap-1">
              <p className="font-medium text-foreground">{item.nama_lengkap}</p>
              <p className="text-sm text-muted-foreground">{item.rincian_informasi}</p>
              <p className="text-sm text-muted-foreground">
                Tanggal masuk: {formatDate(item.created_at)}
              </p>
            </div>

            <Button asChild variant="outline" size="sm" className="w-full">
              <Link to={`/admin/permohonan/${String(item.id)}`}>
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
      ? "Tidak ada permohonan dalam antrian."
      : "Belum ada riwayat permohonan.";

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
    <div className="flex flex-col gap-6 py-4 md:py-6 lg:py-8">
      <CollectionShell
        loading={loading}
        className="w-full"
        toolbar={
          <div className="flex flex-col gap-4">
            <PageHeader
              title={mode === "queue" ? "Antrian Permohonan" : "Riwayat Permohonan"}
              description={
                mode === "queue"
                  ? "Permohonan yang masih menunggu tindakan admin."
                  : "Permohonan yang telah disetujui atau ditolak."
              }
            />

            <form onSubmit={submitSearch} className="flex max-w-xl gap-2" role="search">
              <div className="relative flex-1">
                <label htmlFor="application-search" className="sr-only">
                  Cari permohonan
                </label>
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  key={search}
                  id="application-search"
                  ref={searchInputRef}
                  className="pl-9"
                  defaultValue={search}
                  placeholder="Cari tiket, nama, atau rincian"
                />
              </div>
              <Button type="submit">Cari</Button>
            </form>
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
              <p className="text-sm text-muted-foreground">
                Menampilkan {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, data.total)}{" "}
                dari {data.total}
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
        <ApplicationTable items={data.items} />
        <ApplicationMobileCards items={data.items} />
      </CollectionShell>
    </div>
  );
}
