"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { StatusBadge, type VisibleStatus } from "@/components/admin/status-badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  KNOWLEDGE_UPLOAD_ACCEPT,
  sanitizePastedText,
  textSourceSchema,
  validateKnowledgeBatch,
} from "@/lib/knowledge/schema";
import type { KnowledgeBatchResult } from "@/lib/knowledge/types";
import { arrayOf, isRecord } from "@/lib/validation";
import type { PlatformOwnerRequest } from "@/lib/resources/owner-target";
import {
  PlatformOwnerSelect,
  type PlatformOwnerOption,
} from "@/components/admin/platform-owner-select";
import { t } from "@/lib/i18n";

export type AddSourceInput =
  | { kind: "file"; title: string; files: File[]; owner?: PlatformOwnerRequest | undefined }
  | { kind: "text"; title: string; text: string; owner?: PlatformOwnerRequest | undefined };

export function AddSourceForm({
  onSubmit,
  status,
  allowDelete = false,
  onDelete,
  ownerOptions = [],
  institutionName,
  batchBasePath,
}: {
  onSubmit: (input: AddSourceInput) => unknown;
  status?: VisibleStatus | undefined;
  allowDelete?: boolean | undefined;
  onDelete?: (() => unknown) | undefined;
  ownerOptions?: PlatformOwnerOption[] | undefined;
  institutionName?: string | undefined;
  batchBasePath?: string | undefined;
}) {
  const [kind, setKind] = useState<AddSourceInput["kind"]>("file");
  const [error, setError] = useState("");
  const [perFileErrors, setPerFileErrors] = useState<Array<{ name: string; error: string }>>([]);
  const [result, setResult] = useState<KnowledgeBatchResult | null>(null);
  const [pending, startTransition] = useTransition();
  const [owner, setOwner] = useState<PlatformOwnerRequest>({ kind: "platform" });
  const title = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);

  function handleFileChange() {
    const files = Array.from(file.current?.files ?? []);
    if (files.length === 0) {
      setError("");
      setPerFileErrors([]);
      return;
    }
    const validation = validateKnowledgeBatch(files);
    if (!validation.ok) {
      setError(validation.error);
      setPerFileErrors(validation.errors ?? []);
    } else {
      setError("");
      setPerFileErrors([]);
    }
  }

  function submit() {
    const currentTitle = title.current?.value ?? "";
    let payload: AddSourceInput | null = null;
    if (kind === "file") {
      const selectedFiles = Array.from(file.current?.files ?? []);
      const validation = validateKnowledgeBatch(selectedFiles);
      if (!validation.ok) {
        setError(validation.error);
        setPerFileErrors(validation.errors ?? []);
      } else {
        payload = {
          kind,
          title: currentTitle,
          files: selectedFiles,
          ...(ownerOptions.length ? { owner } : {}),
        };
      }
    } else {
      const parsed = textSourceSchema.safeParse({
        title: currentTitle,
        text: text.current?.value ?? "",
      });
      if (!parsed.success) setError(parsed.error.issues[0]?.message ?? "Isi sumber tidak valid.");
      else
        payload = {
          kind,
          ...requiredValue(parsed.data),
          text: sanitizePastedText(parsed.data.text),
          ...(ownerOptions.length ? { owner } : {}),
        };
    }
    if (!payload) return;
    setError("");
    startTransition(async () => {
      try {
        const submitted = readBatchResult(await onSubmit(payload));
        if (submitted) setResult(submitted);
        if (file.current) file.current.value = "";
      } catch {
        setError("Sumber tidak dapat ditambahkan.");
      }
    });
  }

  if (result) {
    const successCount = result.files.filter((item) => item.sourceId).length;
    const errorCount = result.files.filter((item) => item.error).length;
    return (
      <div className="flex flex-col gap-4">
        {status && (
          <p className="text-sm">
            {t("ui.status.f8c824ee")}
            <StatusBadge status={status} />
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          {successCount} file berhasil diunggah.{" "}
          {errorCount > 0 && `${String(errorCount)} file gagal.`}
        </p>
        {result.batchId && (
          <p className="text-sm">
            {t("ui.id-batch.96f33f1e")}{" "}
            {batchBasePath ? (
              <Link
                className="text-primary underline underline-offset-4"
                href={`${batchBasePath}/${result.batchId}`}
              >
                {result.batchId}
              </Link>
            ) : (
              <code className="rounded bg-muted px-1 py-0.5">{result.batchId}</code>
            )}
          </p>
        )}
        {result.files
          .filter((item) => item.error)
          .map((item) => (
            <p key={item.name} className="text-sm text-destructive">
              {item.name}: {item.error}
            </p>
          ))}
        <Button
          variant="outline"
          onClick={() => {
            setResult(null);
          }}
        >
          {t("ui.unggah-lagi.c478a39b")}
        </Button>
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {status && (
        <p className="text-sm">
          {t("ui.status.f8c824ee")}
          <StatusBadge status={status} />
        </p>
      )}
      {institutionName ? (
        <div className="rounded-lg border border-border bg-muted/40 p-3">
          <p className="text-xs text-muted-foreground">{t("ui.instansi.5bc3fcaa")}</p>
          <p className="text-sm font-medium">{institutionName}</p>
          <p className="text-xs text-muted-foreground">
            {t("ui.sumber-baru-dicatat-sebagai-mili.80621890")}
          </p>
        </div>
      ) : null}
      <Tabs
        value={kind}
        onValueChange={(next: unknown) => {
          if (next === "file" || next === "text") setKind(next);
          setError("");
        }}
      >
        <TabsList>
          <TabsTrigger value="file">{t("ui.file.2c3cafa4")}</TabsTrigger>
          <TabsTrigger value="text">{t("ui.teks.90b12586")}</TabsTrigger>
        </TabsList>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label htmlFor="knowledge-title">{t("ui.judul-sumber.3a2dd349")}</Label>
            <Input id="knowledge-title" ref={title} />
          </div>
          <TabsContent value="file" className="space-y-2">
            <Label htmlFor="knowledge-file">{t("ui.file-sumber.374e8b38")}</Label>
            <Input
              id="knowledge-file"
              ref={file}
              type="file"
              multiple
              accept={KNOWLEDGE_UPLOAD_ACCEPT}
              onChange={handleFileChange}
              disabled={pending}
            />
            <p className="text-sm text-muted-foreground">
              {t("ui.maksimal-20-file-masing-masing-m.4c3e80e5")}
            </p>
          </TabsContent>
          <TabsContent value="text" className="space-y-2">
            <Label htmlFor="knowledge-text">{t("ui.isi-sumber.62977604")}</Label>
            <Textarea id="knowledge-text" ref={text} rows={8} />
          </TabsContent>
        </div>
      </Tabs>
      {ownerOptions.length ? (
        <PlatformOwnerSelect value={owner} options={ownerOptions} onChange={setOwner} />
      ) : null}
      {(perFileErrors.length > 0 || error) && (
        <div role="alert" className="space-y-1 text-sm text-destructive">
          {perFileErrors.map((item) => (
            <p key={item.name}>
              {item.name}: {item.error}
            </p>
          ))}
          {error && <p>{error}</p>}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button disabled={pending} type="submit">
          {pending ? "Menambahkan…" : "Tambahkan sumber"}
        </Button>
        {allowDelete && (
          <AlertDialog>
            <AlertDialogTrigger
              render={<Button type="button" variant="destructive" disabled={pending} />}
            >
              {t("ui.hapus-sumber.b7c8af3e")}
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("ui.hapus-sumber.8f8c22ed")}</AlertDialogTitle>
                <AlertDialogDescription>
                  {t("ui.sumber-langsung-tidak-lagi-dipak.decd4b5b")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("ui.batal.1433539c")}</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={() => onDelete?.()}>
                  {t("ui.hapus-sumber.b7c8af3e")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
    </form>
  );
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function readBatchResult(value: unknown): KnowledgeBatchResult | null {
  if (!isRecord(value) || typeof value["batchId"] !== "string") return null;
  if (!Array.isArray(value["files"])) return null;
  const files: KnowledgeBatchResult["files"] = [];
  for (const raw of arrayOf(value["files"])) {
    if (!isRecord(raw) || typeof raw["name"] !== "string") return null;
    const sourceId = raw["sourceId"];
    const error = raw["error"];
    files.push({
      name: raw["name"],
      ...(typeof sourceId === "string" ? { sourceId } : {}),
      ...(typeof error === "string" ? { error } : {}),
    });
  }
  return { batchId: value["batchId"], files };
}
