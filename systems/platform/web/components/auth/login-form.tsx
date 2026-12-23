"use client";

import { useState, useTransition } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { login } from "@/lib/auth/actions";
import { t } from "@/lib/i18n";

export function LoginForm() {
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit(formData: FormData) {
    const email = formData.get("email");
    const password = formData.get("password");
    if (
      typeof email !== "string" ||
      typeof password !== "string" ||
      !/^\S+@\S+\.\S+$/.test(email) ||
      password.length < 8
    ) {
      setError("Email atau password tidak valid.");
      return;
    }
    startTransition(async () => {
      const result = await login(formData);
      setError(result.error);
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
            <AlertTitle>{t("ui.login-gagal.5efd2a09")}</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="email">{t("ui.email.84add5b2")}</FieldLabel>
          <Input
            aria-invalid={Boolean(error)}
            autoComplete="email"
            id="email"
            name="email"
            type="email"
          />
        </Field>
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="password">{t("ui.password.8be3c943")}</FieldLabel>
          <Input
            aria-invalid={Boolean(error)}
            autoComplete="current-password"
            id="password"
            name="password"
            type="password"
          />
        </Field>
        <Button disabled={isPending} type="submit">
          {t("ui.masuk.f2dd3073")}
        </Button>
      </FieldGroup>
    </form>
  );
}
