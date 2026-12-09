"use client";

import type { PlatformOwnerRequest } from "@/lib/resources/owner-target";

export type PlatformOwnerOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

function valueForRequest(request: PlatformOwnerRequest) {
  return request.kind === "platform" ? "platform" : request.institutionId;
}

export function PlatformOwnerSelect({
  value,
  options,
  onChange,
  label = "Pemilik resource",
  description = "Resource baru akan dibuat pada owner ini.",
  disabled = false,
}: {
  value: PlatformOwnerRequest;
  options: PlatformOwnerOption[];
  onChange: (value: PlatformOwnerRequest) => void;
  label?: string;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-medium">
      {label}
      <select
        aria-label={label}
        value={valueForRequest(value)}
        onChange={(event) => {
          const next = event.currentTarget.value;
          onChange(
            next === "platform"
              ? { kind: "platform" }
              : { kind: "institution", institutionId: next },
          );
        }}
        disabled={disabled}
        className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs transition-colors"
      >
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
