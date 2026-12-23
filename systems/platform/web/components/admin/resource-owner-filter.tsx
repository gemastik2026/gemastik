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
    <label className="flex flex-col gap-1.5 text-sm font-medium">
      {label}
      <select
        name={name}
        defaultValue={owner ?? ""}
        className="flex h-9 w-full rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors"
      >
        <option value="">{allLabel}</option>
        <option value="platform">{t("ui.platform.123a7f2f")}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
