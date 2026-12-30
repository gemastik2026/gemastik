"use client";

import { AdsSelect } from "@/components/ui/ads-select";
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
  placeholder = "Pilih pemilik resource",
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
    <div className="flex flex-col gap-1.5 text-sm font-medium">
      <span>{label}</span>
      <AdsSelect
        ariaLabel={label}
        value={valueForRequest(value)}
        onChange={(next) => {
          if (!next) return;
          onChange(
            next === "platform"
              ? { kind: "platform" }
              : { kind: "institution", institutionId: next },
          );
        }}
        options={options.map((option) => ({
          value: option.value,
          label: option.label,
          isDisabled: option.disabled,
        }))}
        placeholder={placeholder}
        isDisabled={disabled}
      />
      <span className="text-xs font-normal text-muted-foreground">{description}</span>
    </div>
  );
}
