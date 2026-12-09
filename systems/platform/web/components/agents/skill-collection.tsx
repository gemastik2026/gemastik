"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  ArchiveIcon,
  ArrowUpDownIcon,
  CopyIcon,
  EyeIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { hrefWithQuery } from "@/lib/management/query";
import { paginationHref, type PageMeta } from "@/lib/management/pagination";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";
import { ResourceOwnerLabel } from "@/components/admin/resource-owner-label";
import { ResourceOwnerFilter } from "@/components/admin/resource-owner-filter";

export type SkillCollectionItem = {
  id: string;
  name: string;
  description: string;
  publicationStatus: "published" | "unpublished";
  archivedAt: string | null;
  activePackageRevisionId: string;
  lockVersion: number;
  updatedAt: string;
  owner?: ResourceOwnerSummary;
};

type SkillCollectionFilter = "all" | "published" | "unpublished" | "archived";

function skillFilter(item: SkillCollectionItem, filter: SkillCollectionFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "published":
      return item.publicationStatus === "published";
    case "unpublished":
      return item.publicationStatus === "unpublished" && item.archivedAt === null;
    case "archived":
      return item.archivedAt !== null;
  }
}

export function SkillCollection({
  items,
  skillsBasePath,
  onPublish,
  onUnpublish,
  onArchive,
  onRestore,
  onHardDelete,
  onDuplicate,
  onReloadCollection,
  ownerFilter,
  ownerOptions,
  searchValue,
  statusValue,
  pagination,
  pathname,
}: {
  items: SkillCollectionItem[];
  skillsBasePath: string;
  onPublish: (skillId: string, lockVersion: number) => Promise<unknown>;
  onUnpublish: (skillId: string, lockVersion: number) => Promise<unknown>;
  onArchive: (skillId: string, lockVersion: number) => Promise<unknown>;
  onRestore: (skillId: string, lockVersion: number) => Promise<unknown>;
  onHardDelete: (skillId: string, lockVersion: number) => Promise<unknown>;
  onDuplicate: (skillId: string, lockVersion: number) => Promise<unknown>;
  onReloadCollection?: () => Promise<unknown>;
  ownerFilter?: string;
  ownerOptions?: Array<{ value: string; label: string }>;
  searchValue?: string;
  statusValue?: SkillCollectionFilter;
  pagination?: PageMeta;
  pathname?: string;
}) {
  const router = useRouter();
  const serverDriven =
    pagination !== undefined || searchValue !== undefined || statusValue !== undefined;
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<SkillCollectionFilter>("all");
  const [hardDeleteTarget, setHardDeleteTarget] = useState<SkillCollectionItem | null>(null);
  const [mutationResult, setMutationResult] = useState<{
    skillId: string;
    status: string;
    message: string;
  } | null>(null);
  const [conflictDialog, setConflictDialog] = useState<{ skillId: string; message: string } | null>(
    null,
  );
  const [pending, startTransition] = useTransition();

  const currentFilter = serverDriven ? (statusValue ?? "all") : filter;

  const filtered = useMemo(() => {
    if (serverDriven) return items;
    const lower = search.toLowerCase();
    return items.filter((item) => {
      if (!skillFilter(item, filter)) return false;
      if (!search) return true;
      return (
        item.name.toLowerCase().includes(lower) || item.description.toLowerCase().includes(lower)
      );
    });
  }, [items, search, filter, serverDriven]);

  const filterHref = (nextFilter: SkillCollectionFilter) =>
    hrefWithQuery(
      pathname ?? skillsBasePath,
      {
        search: searchValue,
        status: nextFilter === "all" ? undefined : nextFilter,
        owner: ownerFilter,
      },
      {},
    );

  const runMutation = (
    skillId: string,
    lockVersion: number,
    action: (skillId: string, lockVersion: number) => Promise<unknown>,
  ) => {
    startTransition(async () => {
      const result = await action(skillId, lockVersion);
      if (result && typeof result === "object" && "status" in result) {
        const r = result as { status: string; message?: string };
        if (r.status === "conflict") {
          setConflictDialog({
            skillId,
            message: r.message ?? "Skill telah berubah.",
          });
          return;
        }
        setMutationResult({
          skillId,
          status: r.status,
          message: r.message ?? "",
        });
        if (r.status === "success" || r.status === "cleanup_pending") {
          if (typeof router.refresh === "function") router.refresh();
        }
      }
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        {serverDriven ? (
          <form
            method="get"
            action={pathname ?? skillsBasePath}
            className="flex items-end gap-2"
            role="search"
          >
            {ownerFilter ? <input type="hidden" name="owner" value={ownerFilter} /> : null}
            {statusValue && statusValue !== "all" ? (
              <input type="hidden" name="status" value={statusValue} />
            ) : null}
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Cari Skill
              <Input
                name="search"
                defaultValue={searchValue}
                placeholder="Cari Skill..."
                className="max-w-xs"
                aria-label="Cari Skill"
              />
            </label>
            <Button type="submit" variant="outline">
              Terapkan
            </Button>
          </form>
        ) : (
          <Input
            placeholder="Cari Skill..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
            className="max-w-xs"
            aria-label="Cari Skill"
          />
        )}
        <div className="flex items-center gap-2">
          <Button render={<a href={`${skillsBasePath}/new`} />}>
            <PlusIcon data-icon="inline-start" />
            Tambah Skill
          </Button>
        </div>
      </div>

      {ownerOptions?.length ? (
        <form method="get" action={pathname ?? skillsBasePath} className="flex items-end gap-3">
          {searchValue ? <input type="hidden" name="search" value={searchValue} /> : null}
          {statusValue && statusValue !== "all" ? (
            <input type="hidden" name="status" value={statusValue} />
          ) : null}
          <ResourceOwnerFilter owner={ownerFilter} ownerOptions={ownerOptions} />
          <Button type="submit" variant="outline">
            Terapkan
          </Button>
        </form>
      ) : null}

      <Tabs
        value={currentFilter}
        onValueChange={(value) => {
          if (serverDriven) {
            router.push(filterHref(value as SkillCollectionFilter));
            return;
          }
          setFilter(value as SkillCollectionFilter);
        }}
      >
        <TabsList>
          <TabsTrigger value="all">All</TabsTrigger>
          <TabsTrigger value="published">Published</TabsTrigger>
          <TabsTrigger value="unpublished">Unpublished</TabsTrigger>
          <TabsTrigger value="archived">Archived</TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Nama</TableHead>
              <TableHead>Deskripsi</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Terakhir diperbarui</TableHead>
              <TableHead>
                <span className="sr-only">Tindakan</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((item) => (
              <TableRow key={item.id}>
                <TableCell className="font-medium">
                  {item.name}
                  {item.owner ? (
                    <div className="mt-1">
                      <ResourceOwnerLabel owner={item.owner} />
                    </div>
                  ) : null}
                </TableCell>
                <TableCell className="max-w-xs truncate text-muted-foreground">
                  {item.description}
                </TableCell>
                <TableCell>
                  <StatusBadge
                    publicationStatus={item.publicationStatus}
                    archivedAt={item.archivedAt}
                  />
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {new Date(item.updatedAt).toLocaleDateString("id-ID", {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                  })}
                </TableCell>
                <TableCell>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Buka tindakan ${item.name}`}
                        >
                          <MoreHorizontalIcon />
                        </Button>
                      }
                    />
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onClick={() => {
                          router.push(`${skillsBasePath}/${item.id}`);
                        }}
                      >
                        <EyeIcon />
                        Buka
                      </DropdownMenuItem>
                      {item.archivedAt === null ? (
                        item.publicationStatus === "published" ? (
                          <DropdownMenuItem
                            onClick={() => {
                              runMutation(item.id, item.lockVersion, onUnpublish);
                            }}
                          >
                            <ArrowUpDownIcon />
                            Turunkan publikasi
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem
                            onClick={() => {
                              runMutation(item.id, item.lockVersion, onPublish);
                            }}
                          >
                            <ArrowUpDownIcon />
                            Publikasikan
                          </DropdownMenuItem>
                        )
                      ) : (
                        <DropdownMenuItem
                          onClick={() => {
                            runMutation(item.id, item.lockVersion, onRestore);
                          }}
                        >
                          <RotateCcwIcon />
                          Pulihkan
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        onClick={() => {
                          runMutation(item.id, item.lockVersion, onDuplicate);
                        }}
                      >
                        <CopyIcon />
                        Duplikasi
                      </DropdownMenuItem>
                      {item.archivedAt === null ? (
                        <DropdownMenuItem
                          onClick={() => {
                            runMutation(item.id, item.lockVersion, onArchive);
                          }}
                        >
                          <ArchiveIcon />
                          Arsipkan
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => {
                          setHardDeleteTarget(item);
                        }}
                      >
                        <Trash2Icon />
                        Hapus permanen
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            ))}
            {filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                  Tidak ada Skill yang ditemukan.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>

      {pagination ? (
        <NumberedPagination
          page={pagination.page}
          pageSize={pagination.pageSize}
          totalItems={pagination.totalItems}
          hrefForPage={(page) =>
            paginationHref(
              pathname ?? skillsBasePath,
              {
                search: searchValue,
                status: statusValue === "all" ? undefined : statusValue,
                owner: ownerFilter,
              },
              "page",
              page,
            )
          }
          showSinglePage
        />
      ) : null}

      {mutationResult && mutationResult.status === "cleanup_pending" ? (
        <div role="alert" className="text-sm text-muted-foreground">
          {mutationResult.message}
        </div>
      ) : null}

      <AlertDialog
        open={hardDeleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setHardDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Hapus permanen {hardDeleteTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              <p>Tindakan ini permanen</p>
              <p>Histori paket Skill akan dihapus</p>
              {hardDeleteTarget?.publicationStatus === "published" ? (
                <p>Perubahan runtime berlaku langsung</p>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Batal</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              onClick={() => {
                if (!hardDeleteTarget) return;
                const target = hardDeleteTarget;
                setHardDeleteTarget(null);
                runMutation(target.id, target.lockVersion, onHardDelete);
              }}
            >
              Konfirmasi hapus permanen
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={conflictDialog !== null}
        onOpenChange={(open) => {
          if (!open) setConflictDialog(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Konflik penyimpanan</AlertDialogTitle>
            <AlertDialogDescription>{conflictDialog?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Tutup</AlertDialogCancel>
            {onReloadCollection ? (
              <AlertDialogAction
                onClick={() => {
                  setConflictDialog(null);
                  void onReloadCollection();
                }}
              >
                Muat ulang data
              </AlertDialogAction>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function StatusBadge({
  publicationStatus,
  archivedAt,
}: {
  publicationStatus: "published" | "unpublished";
  archivedAt: string | null;
}) {
  if (archivedAt !== null) {
    return <Badge variant="outline">Archived</Badge>;
  }
  return publicationStatus === "published" ? (
    <Badge>Published</Badge>
  ) : (
    <Badge variant="secondary">Unpublished</Badge>
  );
}
