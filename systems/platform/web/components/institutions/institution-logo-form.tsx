"use client";

import { useState, useTransition } from "react";
import Image from "next/image";
import { toast } from "sonner";
import { updateInstitutionLogo } from "@/app/(management)/platform/actions";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";

type InstitutionLogoFormProps = {
  institutionId: string;
  institutionName: string;
  logoUrl: string;
};

export function InstitutionLogoForm({
  institutionId,
  institutionName,
  logoUrl,
}: InstitutionLogoFormProps) {
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit(form: HTMLFormElement) {
    const formData = new FormData(form);
    formData.set("institutionId", institutionId);
    setError(null);
    startTransition(async () => {
      const result = await updateInstitutionLogo(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      form.reset();
      toast.success(`Logo ${institutionName} diperbarui.`);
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
      <FieldGroup className="max-w-xl">
        <div className="management-logo-preview">
          <Image
            src={logoUrl}
            alt={`Logo ${institutionName}`}
            width={112}
            height={112}
            unoptimized
          />
        </div>
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="institution-logo">{t("ui.ganti-logo.e82f38ca")}</FieldLabel>
          <Input
            accept="image/png,image/jpeg,image/webp"
            aria-describedby="institution-logo-help"
            aria-invalid={Boolean(error)}
            id="institution-logo"
            name="logo"
            required
            type="file"
          />
          <FieldDescription id="institution-logo-help">
            {t("ui.png-jpeg-atau-webp-hingga-2-mib.c4847169")}
          </FieldDescription>
        </Field>
        {error ? <FieldError>{error}</FieldError> : null}
        <Button disabled={isPending} type="submit">
          {isPending ? "Mengunggah..." : "Simpan logo"}
        </Button>
      </FieldGroup>
    </form>
  );
}
