import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ResourceOwnerFilter } from "@/components/admin/resource-owner-filter";
import type { AuditOwnerOption } from "@/lib/audit/service";
import { t } from "@/lib/i18n";

type Values = Partial<
  Record<"actor" | "action" | "object" | "result" | "start" | "end" | "owner", string>
>;

export function AuditFilters({
  values = {},
  ownerOptions,
}: {
  values?: Values | undefined;
  ownerOptions?: AuditOwnerOption[] | undefined;
}) {
  return (
    <form method="get">
      <FieldGroup className="grid gap-4 md:grid-cols-3">
        {ownerOptions ? (
          <ResourceOwnerFilter
            owner={values.owner}
            ownerOptions={ownerOptions}
            label="Pemilik aktivitas"
            allLabel="Semua pemilik"
            alwaysShow
          />
        ) : null}
        {(
          [
            { name: "actor", label: "Aktor" },
            { name: "action", label: "Aksi" },
            { name: "object", label: "Objek" },
            { name: "result", label: "Hasil" },
          ] as const
        ).map(({ name, label }) => (
          <Field key={name}>
            <FieldLabel htmlFor={`audit-${name}`}>{label}</FieldLabel>
            <Input id={`audit-${name}`} name={name} defaultValue={values[name]} />
          </Field>
        ))}
        <Field>
          <FieldLabel htmlFor="audit-start">{t("ui.mulai-iso-8601.65cdf320")}</FieldLabel>
          <Input
            id="audit-start"
            name="start"
            placeholder="2026-07-19T00:00:00+07:00"
            defaultValue={values.start}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="audit-end">{t("ui.selesai-iso-8601.dc2c4362")}</FieldLabel>
          <Input
            id="audit-end"
            name="end"
            placeholder="2026-07-20T00:00:00+07:00"
            defaultValue={values.end}
          />
        </Field>
        <Field>
          <Button type="submit">{t("ui.terapkan-filter.90df737f")}</Button>
        </Field>
      </FieldGroup>
    </form>
  );
}
