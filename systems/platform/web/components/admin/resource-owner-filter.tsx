"use client";

import { AdsSelect } from "@/components/ui/ads-select";
import { t } from "@/lib/i18n";

export function ResourceOwnerFilter({
  owner,
  ownerOptions,
  name = "owner",
  label = "Pemilik",
  allLabel = "Semua",
  alwaysShow = false,
}: {
  owner?: string | undefined;
  ownerOptions?: Array<{ value: string; label: string }> | undefined;
  name?: string | undefined;
  label?: string | undefined;
  allLabel?: string | undefined;
  alwaysShow?: boolean | undefined;
}) {
  const options = ownerOptions ?? [];
  if (!options.length && !alwaysShow) return null;
  return (
    <div className="flex flex-col gap-1.5 text-sm font-medium">
      <span>{label}</span>
      <AdsSelect
        ariaLabel={label}
        name={name}
        defaultValue={owner ?? ""}
        options={[
          { value: "", label: allLabel },
          { value: "platform", label: t("ui.platform.123a7f2f") },
          ...options,
        ]}
      />
    </div>
  );
}
