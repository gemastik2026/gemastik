"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { inviteInstitutionAdmin } from "@/app/(management)/platform/actions";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function InvitationForm({
  institutionId,
  institutionName,
}: {
  institutionId: string;
  institutionName: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit(form: HTMLFormElement) {
    const formData = new FormData(form);
    const email = String(formData.get("email") ?? "").trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      setError("Email admin harus valid.");
      return;
    }
    formData.set("email", email);
    setError(null);
    startTransition(async () => {
      const result = await inviteInstitutionAdmin(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      form.reset();
      toast.success(`Undangan untuk ${institutionName} berhasil dikirim.`);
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
      <input name="institutionId" type="hidden" value={institutionId} />
      <FieldGroup>
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="institution-admin-email">Email admin instansi</FieldLabel>
          <Input
            aria-invalid={Boolean(error)}
            autoComplete="email"
            id="institution-admin-email"
            name="email"
            required
            type="email"
          />
        </Field>
        {error ? <FieldError>{error}</FieldError> : null}
        <Button disabled={isPending} type="submit">Kirim undangan</Button>
      </FieldGroup>
    </form>
  );
}
