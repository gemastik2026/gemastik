/** Platform-only owner filter for management collections. The options are
 * resolved and validated server-side; the select submits a plain GET that the
 * page re-parses against All/Platform/each institution. Not rendered for
 * workspace portals, which always scope to the exact owner. */
export function ResourceOwnerFilter({
  owner,
  ownerOptions,
  name = "owner",
  label = "Pemilik",
  allLabel = "Semua",
  alwaysShow = false,
}: {
  owner?: string;
  ownerOptions?: Array<{ value: string; label: string }>;
  name?: string;
  label?: string;
  allLabel?: string;
  alwaysShow?: boolean;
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
        <option value="platform">Platform</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
