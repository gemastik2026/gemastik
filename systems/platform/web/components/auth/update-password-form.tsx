"use client";

import { useState, useTransition } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { updatePassword } from "@/lib/auth/actions";

type UpdatePasswordFormProps = {
  invitationToken?: string;
  resetToken?: string;
};

export function UpdatePasswordForm({
  invitationToken,
  resetToken,
}: UpdatePasswordFormProps) {
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit(formData: FormData) {
    const password = String(formData.get("password") ?? "");
    if (password.length < 12) {
      setError("Password minimal 12 karakter.");
      return;
    }
    startTransition(async () => {
      const result = await updatePassword(formData);
      setError(result?.error ?? null);
    });
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit(new FormData(event.currentTarget));
      }}
    >
      <FieldGroup>
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Password belum diperbarui</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {invitationToken ? (
          <Input name="invitationToken" type="hidden" value={invitationToken} />
        ) : null}
        {resetToken ? (
          <Input name="resetToken" type="hidden" value={resetToken} />
        ) : null}
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="password">Password baru</FieldLabel>
          <Input
            aria-invalid={Boolean(error)}
            autoComplete="new-password"
            id="password"
            name="password"
            type="password"
          />
        </Field>
        <Button disabled={isPending} type="submit">Simpan password</Button>
      </FieldGroup>
    </form>
  );
}
