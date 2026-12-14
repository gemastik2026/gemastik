"use client";

import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  PlatformOwnerSelect,
  type PlatformOwnerOption,
} from "@/components/admin/platform-owner-select";
import type { PlatformOwnerRequest } from "@/lib/resources/owner-target";

export type ConnectionFormInput = {
  id?: string;
  name: string;
  endpoint: string;
  authType: "none" | "bearer_token";
  bearerToken?: string;
  referenceAdapter: boolean;
  owner?: PlatformOwnerRequest;
};

/** Save actions return this shape so a rejected endpoint, name conflict or
 * permission failure can be shown inline instead of surfacing as a 500. */
export type ConnectionSaveResult = { ok: true; id: string } | { ok: false; message: string };

export function isFailedSave(value: unknown): value is { ok: false; message: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "ok" in value &&
    (value as { ok?: unknown }).ok === false &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

export type EditableConnection = Omit<ConnectionFormInput, "bearerToken" | "owner"> & {
  id: string;
  credentialStored: boolean;
};

const authItems = [
  { label: "none", value: "none" },
  { label: "bearer_token", value: "bearer_token" },
] as const;

export function ConnectionForm({
  connection,
  onSubmit,
  allowReferenceAdapter = false,
  ownerOptions = [],
  institutionName,
  ownerName,
}: {
  connection?: EditableConnection;
  onSubmit: (input: ConnectionFormInput) => unknown;
  allowReferenceAdapter?: boolean;
  ownerOptions?: PlatformOwnerOption[];
  institutionName?: string;
  ownerName?: string;
}) {
  const [owner, setOwner] = useState<PlatformOwnerRequest | null>(null);
  const [name, setName] = useState(connection?.name ?? "");
  const [endpoint, setEndpoint] = useState(connection?.endpoint ?? "");
  const [authType, setAuthType] = useState<ConnectionFormInput["authType"]>(
    connection?.authType ?? "none",
  );
  const [referenceAdapter, setReferenceAdapter] = useState(connection?.referenceAdapter ?? false);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const nameRef = useRef<HTMLInputElement>(null);
  const endpointRef = useRef<HTMLInputElement>(null);
  const bearerRef = useRef<HTMLInputElement>(null);

  function submit() {
    const trimmedName = name.trim();
    const trimmedEndpoint = endpoint.trim();
    if (!trimmedName || !trimmedEndpoint) {
      setError("Nama dan endpoint wajib diisi.");
      return;
    }
    if (!connection && ownerOptions.length > 0 && !owner) {
      setError("Pilih pemilik koneksi (instansi atau platform).");
      return;
    }
    const token = bearerRef.current?.value.trim();
    if (authType === "bearer_token" && !connection?.credentialStored && !token) {
      setError("Bearer token diperlukan.");
      return;
    }
    const payload: ConnectionFormInput = {
      ...(connection ? { id: connection.id } : {}),
      name: trimmedName,
      endpoint: trimmedEndpoint,
      authType,
      referenceAdapter: allowReferenceAdapter ? referenceAdapter : false,
      ...(!connection && ownerOptions.length && owner ? { owner } : {}),
      ...(token ? { bearerToken: token } : {}),
    };
    setError("");
    startTransition(async () => {
      try {
        const result = await onSubmit(payload);
        if (isFailedSave(result)) {
          setError(result.message);
          return;
        }
        toast.success(
          connection ? "Koneksi MCP berhasil diperbarui." : "Koneksi MCP berhasil disimpan.",
        );
      } catch {
        setError("Koneksi MCP tidak dapat disimpan.");
      }
    });
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <FieldGroup>
        {institutionName ? (
          <div className="rounded-lg border border-border bg-muted/40 p-3">
            <p className="text-xs text-muted-foreground">Instansi</p>
            <p className="text-sm font-medium">{institutionName}</p>
            <FieldDescription>
              Pemilik koneksi dicatat otomatis dari keanggotaan aktif Anda pada instansi ini.
            </FieldDescription>
          </div>
        ) : null}
        {connection && ownerName ? (
          <div className="rounded-lg border border-border bg-muted/40 p-3">
            <p className="text-xs text-muted-foreground">Pemilik</p>
            <p className="text-sm font-medium">{ownerName}</p>
            <FieldDescription>
              Pemilik terkunci. Pemindahan pemilik hanya dilakukan melalui migrasi data resmi.
            </FieldDescription>
          </div>
        ) : null}
        {!connection && ownerOptions.length ? (
          <PlatformOwnerSelect
            value={owner}
            options={ownerOptions}
            onChange={setOwner}
            placeholder="Pilih pemilik koneksi"
            description="Pilih instansi pemilik atau Platform untuk utilitas platform. Pilihan ini tidak dapat diubah lewat formulir edit."
          />
        ) : null}
        <Field>
          <FieldLabel htmlFor="mcp-name">Nama koneksi</FieldLabel>
          <Input
            id="mcp-name"
            ref={nameRef}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
            required
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="mcp-endpoint">Endpoint</FieldLabel>
          <Input
            id="mcp-endpoint"
            ref={endpointRef}
            value={endpoint}
            onChange={(event) => {
              setEndpoint(event.target.value);
            }}
            type="url"
            required
            placeholder="https://mcp.example.go.id/mcp"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="mcp-auth">Autentikasi</FieldLabel>
          <Select
            value={authType}
            onValueChange={(value) => {
              setAuthType(value as ConnectionFormInput["authType"]);
            }}
            items={authItems}
          >
            <SelectTrigger id="mcp-auth" aria-label="Autentikasi">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {authItems.map((item) => (
                  <SelectItem key={item.value} value={item.value} data-value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        {authType === "bearer_token" ? (
          <Field>
            <FieldLabel htmlFor="mcp-bearer">Bearer token</FieldLabel>
            <Input id="mcp-bearer" ref={bearerRef} type="password" autoComplete="new-password" />
            {connection?.credentialStored ? (
              <FieldDescription>Token tersimpan. Isi hanya untuk mengganti.</FieldDescription>
            ) : null}
          </Field>
        ) : null}
        {allowReferenceAdapter ? (
          <Field orientation="horizontal">
            <Switch
              id="mcp-reference"
              checked={referenceAdapter}
              onCheckedChange={setReferenceAdapter}
            />
            <FieldLabel htmlFor="mcp-reference">Mode adapter referensi loopback</FieldLabel>
          </Field>
        ) : null}
        {error ? <FieldError>{error}</FieldError> : null}
        <Button disabled={pending} type="submit" variant={connection ? "outline" : "default"}>
          {pending ? <Spinner data-icon="inline-start" /> : null}
          {pending ? "Menyimpan…" : "Simpan koneksi"}
        </Button>
      </FieldGroup>
    </form>
  );
}
