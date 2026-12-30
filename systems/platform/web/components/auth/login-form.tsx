"use client";

import { useState, useTransition } from "react";
import Button from "@atlaskit/button/default/button";
import SectionMessage from "@atlaskit/section-message";
import TextField from "@atlaskit/textfield";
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
      className="login-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit(new FormData(event.currentTarget));
      }}
    >
      {error ? (
        <div role="alert" className="login-form__alert">
          <SectionMessage appearance="error" title={t("ui.login-gagal.5efd2a09")}>
            <p>{error}</p>
          </SectionMessage>
        </div>
      ) : null}
      <div className="login-form__field">
        <label htmlFor="email">{t("ui.email.84add5b2")}</label>
        <TextField
          aria-invalid={Boolean(error)}
          autoComplete="email"
          id="email"
          isInvalid={Boolean(error)}
          name="email"
          type="email"
        />
      </div>
      <div className="login-form__field">
        <label htmlFor="password">{t("ui.password.8be3c943")}</label>
        <TextField
          aria-invalid={Boolean(error)}
          autoComplete="current-password"
          id="password"
          isInvalid={Boolean(error)}
          name="password"
          type="password"
        />
      </div>
      <Button type="submit" appearance="primary" isLoading={isPending}>
        {t("ui.masuk.f2dd3073")}
      </Button>
    </form>
  );
}
