"use client";

import type { PlatformOwnerRequest } from "@/lib/resources/owner-target";

export type PlatformOwnerOption = {
  value: string;
  label: string;
  disabled?: boolean | undefined;
};

function valueForRequest(request: PlatformOwnerRequest | null) {
  if (!request) return "";
  return request.kind === "platform" ? "platform" : request.institutionId;
}

export function PlatformOwnerSelect({
  value,
  options,
  onChange,
  label = "Pemilik resource",
  description = "Resource baru akan dibuat pada owner ini.",
  disabled = false,
  placeholder,
}: {
  value: PlatformOwnerRequest | null;
  options: PlatformOwnerOption[];
  onChange: (value: PlatformOwnerRequest) => void;
  label?: string | undefined;
  description?: string | undefined;
  disabled?: boolean | undefined;
  placeholder?: string | undefined;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-medium">
      {label}
      <select
        aria-label={label}
        value={valueForRequest(value)}
        onChange={(event) => {
          const next = event.currentTarget.value;
          if (!next) return;
          onChange(
            next === "platform"
              ? { kind: "platform" }
              : { kind: "institution", institutionId: next },
          );
        }}
        disabled={disabled}
        required={Boolean(placeholder)}
        className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs transition-colors"
      >
        {placeholder ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      <span className="text-xs font-normal text-muted-foreground">{description}</span>
    </label>
  );
}
