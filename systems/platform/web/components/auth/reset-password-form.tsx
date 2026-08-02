"use client";

import { useState, useTransition } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { requestPasswordReset } from "@/lib/auth/actions";

export function ResetPasswordForm() {
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit(formData: FormData) {
    const email = String(formData.get("email") ?? "");
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      setMessage(null);
      setError("Masukkan alamat email yang valid.");
      return;
    }
    startTransition(async () => {
      try {
        const result = await requestPasswordReset(formData);
        setError(result.error ?? null);
        setMessage(result.success ?? null);
      } catch {
        setMessage(null);
        setError("Email pemulihan tidak dapat dikirim. Coba lagi nanti.");
      }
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
        {message ? (
          <Alert>
            <AlertTitle>Periksa email Anda</AlertTitle>
            <AlertDescription>{message}</AlertDescription>
          </Alert>
        ) : null}
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>
              {error === "Masukkan alamat email yang valid." ? "Email tidak valid" : "Pengiriman gagal"}
            </AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="email">Email</FieldLabel>
          <Input
            aria-invalid={Boolean(error)}
            autoComplete="email"
            id="email"
            name="email"
            type="email"
          />
        </Field>
        <Button disabled={isPending} type="submit">Kirim tautan pemulihan</Button>
      </FieldGroup>
    </form>
  );
}
