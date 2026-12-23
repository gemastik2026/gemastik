"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createInstitution } from "@/app/(management)/platform/actions";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";

export function InstitutionForm() {
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit(form: HTMLFormElement) {
    const formData = new FormData(form);
    const nameEntry = formData.get("name");
    const slugEntry = formData.get("slug");
    const name = typeof nameEntry === "string" ? nameEntry.trim() : "";
    const slug = typeof slugEntry === "string" ? slugEntry.trim().toLowerCase() : "";
    if (!name) {
      setError("Nama instansi wajib diisi");
      return;
    }
    let validSlug =
      slug.length > 0 && !slug.startsWith("-") && !slug.endsWith("-") && !slug.includes("--");
    if (validSlug) {
      for (const character of slug) {
        if (!/[a-z0-9-]/.test(character)) {
          validSlug = false;
          break;
        }
      }
    }
    if (!validSlug) {
      setError("Slug harus menggunakan huruf kecil, angka, dan tanda hubung.");
      return;
    }
    formData.set("name", name);
    formData.set("slug", slug);
    setError(null);
    startTransition(async () => {
      const result = await createInstitution(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      form.reset();
      toast.success("Instansi berhasil dibuat.");
    });
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit(event.currentTarget);
      }}
    >
      <FieldGroup>
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="institution-name">{t("ui.nama-instansi.d7e81c93")}</FieldLabel>
          <Input
            aria-invalid={Boolean(error)}
            autoComplete="organization"
            id="institution-name"
            name="name"
            required
          />
        </Field>
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="institution-slug">{t("ui.slug.094da9b9")}</FieldLabel>
          <Input
            aria-invalid={Boolean(error)}
            id="institution-slug"
            name="slug"
            pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
            required
          />
        </Field>
        {error ? <FieldError>{error}</FieldError> : null}
        <Button disabled={isPending} type="submit">
          {t("ui.buat-instansi.a7dd8526")}
        </Button>
      </FieldGroup>
    </form>
  );
}
