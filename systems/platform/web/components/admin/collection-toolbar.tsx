import type { ReactNode } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
      className="management-frame--wide flex flex-col gap-3 rounded-[20px] border border-border p-4 lg:flex-row lg:items-end"
    >
      {Object.entries(hidden ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm font-medium">
        {searchLabel}
        <span className="relative">
          <Search
            aria-hidden="true"
            className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input name="search" defaultValue={search} className="pl-9" />
        </span>
      </label>
      {filters}
      <Button type="submit" variant="outline">
        {t("ui.terapkan.9ff8760b")}
      </Button>
    </form>
  );
}
