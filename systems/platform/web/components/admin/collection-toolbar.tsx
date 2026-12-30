"use client";

import type { ReactNode } from "react";
import SearchIcon from "@atlaskit/icon/core/search";
import Button from "@atlaskit/button/default/button";
import TextField from "@atlaskit/textfield";
import { t } from "@/lib/i18n";

export function CollectionToolbar({
  search,
  searchLabel,
  filters,
  hidden,
}: {
  search?: string | undefined;
  searchLabel: string;
  filters?: ReactNode | undefined;
  hidden?: Record<string, string> | undefined;
}) {
  return (
    <form
      role="search"
      method="get"
      className="management-frame--wide management-toolbar flex flex-col gap-3 rounded-[20px] border border-border p-4 lg:flex-row lg:items-end"
    >
      {Object.entries(hidden ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <label className="management-toolbar__search flex min-w-0 flex-1 flex-col gap-1.5 text-sm font-medium">
        {searchLabel}
        <TextField
          name="search"
          defaultValue={search}
          aria-label={searchLabel}
          elemBeforeInput={<SearchIcon label="" size="small" />}
        />
      </label>
      {filters}
      <Button type="submit">{t("ui.terapkan.9ff8760b")}</Button>
    </form>
  );
}
