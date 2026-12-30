"use client";

import type { ReactNode } from "react";
import SectionMessage from "@atlaskit/section-message";
import { t } from "@/lib/i18n";

export function LoginCard({
  title,
  description,
  errorMessage,
  children,
}: {
  title: string;
  description: string;
  errorMessage: string | null;
  children: ReactNode;
}) {
  return (
    <main className="login-page">
      <section className="login-card" aria-labelledby="login-title">
        <header className="login-card__header">
          <h1 id="login-title">{title}</h1>
          <p>{description}</p>
        </header>
        {errorMessage ? (
          <div role="alert" className="login-card__alert">
            <SectionMessage appearance="error" title={t("ui.akses-ditolak.bf73a0e8")}>
              <p>{errorMessage}</p>
            </SectionMessage>
          </div>
        ) : null}
        <div className="login-card__body">{children}</div>
      </section>
    </main>
  );
}
