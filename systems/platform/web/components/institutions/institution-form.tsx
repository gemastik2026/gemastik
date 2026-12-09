"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createInstitution } from "@/app/(management)/platform/actions";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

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
    if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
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
          <FieldLabel htmlFor="institution-name">Nama instansi</FieldLabel>
          <Input
            aria-invalid={Boolean(error)}
            autoComplete="organization"
            id="institution-name"
            name="name"
            required
          />
        </Field>
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="institution-slug">Slug</FieldLabel>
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
          Buat instansi
        </Button>
      </FieldGroup>
    </form>
  );
}
