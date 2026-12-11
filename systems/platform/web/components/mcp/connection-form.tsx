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
}: {
  connection?: EditableConnection;
  onSubmit: (input: ConnectionFormInput) => unknown;
  allowReferenceAdapter?: boolean;
  ownerOptions?: PlatformOwnerOption[];
  institutionName?: string;
}) {
  const [owner, setOwner] = useState<PlatformOwnerRequest>({ kind: "platform" });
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
    const name = nameRef.current?.value.trim() ?? "";
    const endpoint = endpointRef.current?.value.trim() ?? "";
    if (!name || !endpoint) {
      setError("Nama dan endpoint wajib diisi.");
      return;
    }
    const token = bearerRef.current?.value.trim();
    if (authType === "bearer_token" && !connection?.credentialStored && !token) {
      setError("Bearer token diperlukan.");
      return;
    }
    const payload: ConnectionFormInput = {
      ...(connection ? { id: connection.id } : {}),
      name,
      endpoint,
      authType,
      referenceAdapter: allowReferenceAdapter ? referenceAdapter : false,
      ...(!connection && ownerOptions.length ? { owner } : {}),
      ...(token ? { bearerToken: token } : {}),
    };
    setError("");
    startTransition(async () => {
      try {
        await onSubmit(payload);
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
        {!connection && ownerOptions.length ? (
          <PlatformOwnerSelect value={owner} options={ownerOptions} onChange={setOwner} />
        ) : null}
        <Field>
          <FieldLabel htmlFor="mcp-name">Nama koneksi</FieldLabel>
          <Input id="mcp-name" ref={nameRef} defaultValue={connection?.name} required />
        </Field>
        <Field>
          <FieldLabel htmlFor="mcp-endpoint">Endpoint</FieldLabel>
          <Input
            id="mcp-endpoint"
            ref={endpointRef}
            defaultValue={connection?.endpoint}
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
