# Supabase Invitation Token-Hash Handoff Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make institution-admin invitations and password-recovery emails open the password setup page through the existing server-side `verifyOtp` callback instead of failing with `invalid-link` after Supabase returns an implicit-flow URL fragment.

**Architecture:** Keep `app/(auth)/auth/confirm/route.ts` as the only authentication handoff endpoint. Supabase Invite and Recovery email templates will link directly to the callback with `token_hash` and the correct OTP `type`; the callback verifies the one-time token, stores the resulting session in SSR cookies, and redirects to `/update-password`. Do not add a browser-side access-token/refresh-token fragment bridge.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript 6, Supabase JS 2.110.7, `@supabase/ssr` 0.12.3, Supabase CLI configuration, Vitest 4, Testing Library.

## Global Constraints

- Keep the existing password minimum of 12 characters.
- Keep authorization decisions on the server; do not use `user_metadata` for authorization.
- Never log, commit, paste into tests, or place in shell history an access token, refresh token, Supabase secret key, or real invitation token hash.
- The access token and refresh token already shared in the bug report are compromised and must be revoked before a replacement invitation is accepted.
- Preserve the dynamic `invitation` UUID in the Invite redirect so `updatePassword()` can call `accept_invitation` after setting the password.
- Invite links must use `type=invite`; password-recovery links must use `type=recovery`.
- Do not use `{{ .ConfirmationURL }}` for these two SSR email flows.
- Do not add dependencies or change the pinned Supabase package versions.
- Do not run `supabase config push` against the hosted project: the checked-in local configuration intentionally contains loopback `site_url` values. Apply hosted email-template changes narrowly through Authentication → Email Templates in the Supabase Dashboard.
- A repository-only change is not proof that the hosted flow is fixed. Completion requires a newly issued hosted invitation to reach `/update-password` without a `#access_token` fragment.

---

## File Structure

- Create `supabase/templates/invite.html`: version-controlled Invite email body that sends `RedirectTo`, `TokenHash`, and `type=invite` to the SSR callback.
- Create `supabase/templates/recovery.html`: version-controlled Recovery email body that sends `RedirectTo`, `TokenHash`, and `type=recovery` to the SSR callback.
- Modify `supabase/config.toml`: activate the two templates for local Supabase Auth.
- Create `tests/unit/auth-email-template.test.ts`: enforce the template/config contract and exercise both rendered links through the real callback route with a mocked Supabase boundary.
- Create `tests/components/login-page.test.tsx`: cover the user-facing invalid-link state.
- Modify `app/(auth)/login/page.tsx`: display a specific expired/invalid-link message while preserving existing forbidden and password-updated states.
- Modify `docs/operations/agent-management-local.md`: record the exact hosted Dashboard configuration, compromised-session response, affected-account cleanup boundary, and acceptance evidence.
- Read only `app/(auth)/auth/confirm/route.ts`, `lib/auth/actions.ts`, and `lib/institutions/service.ts`: their existing interfaces are the contract under test; no production changes are planned in these files.

---

### Task 1: Version and Verify SSR Auth Email Templates

**Files:**
- Create: `supabase/templates/invite.html`
- Create: `supabase/templates/recovery.html`
- Modify: `supabase/config.toml:246-255`
- Create: `tests/unit/auth-email-template.test.ts`
- Read: `app/(auth)/auth/confirm/route.ts`

**Interfaces:**
- Consumes: `GET(request: NextRequest): Promise<NextResponse>` from `app/(auth)/auth/confirm/route.ts`, `createServerSupabase().auth.verifyOtp({ token_hash, type })`, and Supabase Go-template variables `{{ .RedirectTo }}` and `{{ .TokenHash }}`.
- Produces: local template files whose first anchor resolves to an absolute callback URL containing `token_hash` and `type`; active `[auth.email.template.invite]` and `[auth.email.template.recovery]` configuration blocks.

- [ ] **Step 1: Write the failing template-to-route contract tests**

Create `tests/unit/auth-email-template.test.ts` with:

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    auth: { verifyOtp: mocks.verifyOtp },
  }),
}));

import { GET } from "@/app/(auth)/auth/confirm/route";

const invitationId = "00000000-0000-4000-8000-000000000011";

function readProjectFile(path: string) {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

function renderTemplate(
  templateName: "invite" | "recovery",
  values: { redirectTo: string; tokenHash: string },
) {
  return readProjectFile(`supabase/templates/${templateName}.html`)
    .replaceAll("{{ .RedirectTo }}", values.redirectTo)
    .replaceAll("{{ .TokenHash }}", values.tokenHash);
}

function firstHref(html: string) {
  const match = html.match(/href="([^"]+)"/);
  if (!match) throw new Error("Auth email template must contain an href.");
  return match[1].replaceAll("&amp;", "&");
}

describe("Supabase SSR auth email templates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyOtp.mockResolvedValue({ error: null });
  });

  it("activates both version-controlled templates in local config", () => {
    const config = readProjectFile("supabase/config.toml");

    expect(config).toContain(
      `[auth.email.template.invite]\nsubject = "Undangan administrator Gov-Agent"\ncontent_path = "./supabase/templates/invite.html"`,
    );
    expect(config).toContain(
      `[auth.email.template.recovery]\nsubject = "Atur ulang password Gov-Agent"\ncontent_path = "./supabase/templates/recovery.html"`,
    );
  });

  it("hands an invitation token hash to the server callback and preserves its invitation id", async () => {
    const html = renderTemplate("invite", {
      redirectTo:
        `http://localhost:3000/auth/confirm?next=/update-password&invitation=${invitationId}`,
      tokenHash: "invite-token-hash",
    });
    const href = firstHref(html);

    expect(html).not.toContain("{{ .ConfirmationURL }}");
    expect(href).not.toContain("#");

    const response = await GET(new NextRequest(href));

    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      token_hash: "invite-token-hash",
      type: "invite",
    });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      `http://localhost:3000/update-password?invitation=${invitationId}`,
    );
  });

  it("hands a recovery token hash to the same server callback", async () => {
    const html = renderTemplate("recovery", {
      redirectTo: "http://localhost:3000/auth/confirm?next=/update-password",
      tokenHash: "recovery-token-hash",
    });
    const href = firstHref(html);

    expect(html).not.toContain("{{ .ConfirmationURL }}");
    expect(href).not.toContain("#");

    const response = await GET(new NextRequest(href));

    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      token_hash: "recovery-token-hash",
      type: "recovery",
    });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/update-password",
    );
  });
});
```

- [ ] **Step 2: Run the focused test and confirm the red state**

Run:

```bash
npm test -- tests/unit/auth-email-template.test.ts
```

Expected: FAIL because the active config blocks and `supabase/templates/invite.html` / `recovery.html` do not exist yet. The failure must occur before `verifyOtp` can satisfy both link tests.

- [ ] **Step 3: Create the Invite template**

Create `supabase/templates/invite.html` with:

```html
<!doctype html>
<html lang="id">
  <body>
    <h2>Undangan administrator instansi</h2>
    <p>Anda diundang untuk membuat akun administrator instansi Gov-Agent.</p>
    <p>
      <a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=invite">
        Buat akun admin
      </a>
    </p>
    <p>Tautan ini bersifat pribadi dan akan kedaluwarsa.</p>
  </body>
</html>
```

- [ ] **Step 4: Create the Recovery template**

Create `supabase/templates/recovery.html` with:

```html
<!doctype html>
<html lang="id">
  <body>
    <h2>Atur ulang password</h2>
    <p>Kami menerima permintaan untuk mengatur ulang password akun Gov-Agent Anda.</p>
    <p>
      <a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=recovery">
        Buat password baru
      </a>
    </p>
    <p>Abaikan email ini jika Anda tidak meminta pengaturan ulang password.</p>
  </body>
</html>
```

- [ ] **Step 5: Activate both templates in local Supabase configuration**

Replace the commented template example at `supabase/config.toml:246-255` with:

```toml
[auth.email.template.invite]
subject = "Undangan administrator Gov-Agent"
content_path = "./supabase/templates/invite.html"

[auth.email.template.recovery]
subject = "Atur ulang password Gov-Agent"
content_path = "./supabase/templates/recovery.html"

# Uncomment to customize notification email template
# [auth.email.notification.password_changed]
# enabled = true
# subject = "Your password has been changed"
# content_path = "./templates/password_changed_notification.html"
```

- [ ] **Step 6: Run the focused contract tests and confirm the green state**

Run:

```bash
npm test -- tests/unit/auth-email-template.test.ts
```

Expected: PASS with 3 tests. Both rendered links call `verifyOtp` using the expected type, neither contains a fragment, and the Invite flow preserves the invitation UUID.

- [ ] **Step 7: Commit the template contract**

```bash
git add supabase/config.toml supabase/templates/invite.html supabase/templates/recovery.html tests/unit/auth-email-template.test.ts
git commit -m "fix: use token hash auth email handoff"
```

---

### Task 2: Explain Invalid or Expired Links on the Login Page

**Files:**
- Create: `tests/components/login-page.test.tsx`
- Modify: `app/(auth)/login/page.tsx:13-39`

**Interfaces:**
- Consumes: `searchParams: Promise<{ error?: string; password?: string }>` and the existing callback redirect `/login?error=invalid-link`.
- Produces: a destructive alert titled `Tautan tidak valid` with a stable Indonesian recovery instruction; existing forbidden/workspace and password-updated messages remain unchanged.

- [ ] **Step 1: Write the failing invalid-link rendering test**

Create `tests/components/login-page.test.tsx` with:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/auth/login-form", () => ({
  LoginForm: () => <form aria-label="Form masuk" />,
}));

import LoginPage from "@/app/(auth)/login/page";

describe("LoginPage", () => {
  it("explains that an invalid auth link must be replaced", async () => {
    render(
      await LoginPage({
        searchParams: Promise.resolve({ error: "invalid-link" }),
      }),
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Tautan tidak valid");
    expect(alert).toHaveTextContent(
      "Tautan undangan atau pemulihan tidak valid atau sudah kedaluwarsa. Minta tautan baru.",
    );
  });
});
```

- [ ] **Step 2: Run the focused page test and confirm the red state**

Run:

```bash
npm test -- tests/components/login-page.test.tsx
```

Expected: FAIL with Testing Library unable to find `role="alert"`, because `invalid-link` currently maps to no message.

- [ ] **Step 3: Implement the explicit invalid-link state**

Replace `app/(auth)/login/page.tsx` with:

```tsx
import Link from "next/link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { LoginForm } from "@/components/auth/login-form";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; password?: string }>;
}) {
  const params = await searchParams;
  const errorMessage =
    params.error === "invalid-link"
      ? "Tautan undangan atau pemulihan tidak valid atau sudah kedaluwarsa. Minta tautan baru."
      : params.error === "forbidden" || params.error === "workspace-blocked"
        ? "Akun ini tidak memiliki akses ke halaman tersebut."
        : null;
  const successMessage =
    params.password === "updated"
      ? "Password berhasil diperbarui. Silakan masuk."
      : null;
  const message = errorMessage ?? successMessage;
  const alertTitle =
    params.error === "invalid-link"
      ? "Tautan tidak valid"
      : errorMessage
        ? "Akses ditolak"
        : "Password diperbarui";

  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Masuk ke Gov-Agent</CardTitle>
          <CardDescription>Gunakan akun undangan administrator Anda.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {message ? (
            <Alert variant={errorMessage ? "destructive" : "default"}>
              <AlertTitle>{alertTitle}</AlertTitle>
              <AlertDescription>{message}</AlertDescription>
            </Alert>
          ) : null}
          <LoginForm />
        </CardContent>
        <CardFooter>
          <Link className="text-primary underline-offset-4 hover:underline" href="/reset-password">
            Lupa password?
          </Link>
        </CardFooter>
      </Card>
    </main>
  );
}
```

- [ ] **Step 4: Run the page and existing login-form tests**

Run:

```bash
npm test -- tests/components/login-page.test.tsx tests/components/login-form.test.tsx
```

Expected: PASS with 2 tests. The invalid-link alert is destructive and the login form behavior is unchanged.

- [ ] **Step 5: Commit the error-state UI**

```bash
git add 'app/(auth)/login/page.tsx' tests/components/login-page.test.tsx
git commit -m "fix: explain invalid authentication links"
```

---

### Task 3: Document the Hosted Template Rollout and Credential Response

**Files:**
- Modify: `docs/operations/agent-management-local.md:27-36`

**Interfaces:**
- Consumes: the exact Invite and Recovery HTML created in Task 1 and `APP_URL`-based redirect targets emitted by `lib/institutions/service.ts` and `lib/auth/actions.ts`.
- Produces: an operator procedure for narrowly updating hosted Auth templates, revoking the compromised session, reissuing the invitation, and collecting acceptance evidence without exposing credentials.

- [ ] **Step 1: Confirm the runbook does not yet contain the hosted handoff procedure**

Run:

```bash
rg -n "^## Configure hosted Auth email handoff$" docs/operations/agent-management-local.md
```

Expected: exit code 1 with no matches.

- [ ] **Step 2: Add the hosted Auth email handoff section**

Insert this section immediately after the bootstrap-platform-admin paragraph in `docs/operations/agent-management-local.md`:

````markdown
## Configure hosted Auth email handoff

The application callback at `/auth/confirm` is server-side and requires `token_hash` plus an OTP `type`. Supabase's default `{{ .ConfirmationURL }}` completes an implicit flow and returns access and refresh tokens in the URL fragment, which browsers never send to the server. Keep hosted Invite and Recovery templates aligned with `supabase/templates/invite.html` and `supabase/templates/recovery.html`.

Do not run `supabase config push` against the hosted project: this repository's local `supabase/config.toml` contains loopback Auth URLs. In the Supabase Dashboard for the confirmed development project, open Authentication → Email Templates → Invite user and set the subject to `Undangan administrator Gov-Agent` and the body to:

```html
<!doctype html>
<html lang="id">
  <body>
    <h2>Undangan administrator instansi</h2>
    <p>Anda diundang untuk membuat akun administrator instansi Gov-Agent.</p>
    <p>
      <a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=invite">
        Buat akun admin
      </a>
    </p>
    <p>Tautan ini bersifat pribadi dan akan kedaluwarsa.</p>
  </body>
</html>
```

Open Authentication → Email Templates → Reset password and set the subject to `Atur ulang password Gov-Agent` and the body to:

```html
<!doctype html>
<html lang="id">
  <body>
    <h2>Atur ulang password</h2>
    <p>Kami menerima permintaan untuk mengatur ulang password akun Gov-Agent Anda.</p>
    <p>
      <a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=recovery">
        Buat password baru
      </a>
    </p>
    <p>Abaikan email ini jika Anda tidak meminta pengaturan ulang password.</p>
  </body>
</html>
```

Before handling an invitation whose access or refresh token has been disclosed, select the affected user in Authentication → Users and revoke all of that user's sessions. Never paste the disclosed tokens into a ticket, test, source file, screenshot, or shell command. The current platform UI cannot revoke a delivered pending application invitation, so do not claim that the affected address can simply be invited again. Confirm that the half-completed Auth user has no membership or owned data, then request separate explicit approval before deleting that Auth user or changing the pending invitation row. Use a fresh disposable address for the acceptance test below.

For acceptance, use a fresh disposable development invitee. Open the new email without copying its secret URL into logs. The link must reach `/update-password` with `invitation` equal to the created invitation's UUID, without `error=invalid-link`, and without an `#access_token` fragment. Set a password of at least 12 characters, confirm the invitation becomes accepted, sign in with the new password, and confirm the user reaches only the assigned institution workspace. Repeat the handoff through Lupa password and confirm it reaches `/update-password` without an invitation UUID. Record only the result, timestamp, environment, and fixture identifier; never record the link or tokens.

References: [Supabase Email Templates](https://supabase.com/docs/guides/auth/auth-email-templates), [Supabase implicit flow](https://supabase.com/docs/guides/auth/sessions/implicit-flow), and [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls).
````

- [ ] **Step 3: Verify the runbook contains both hosted template types and the no-fragment acceptance rule**

Run:

```bash
rg -n '^## Configure hosted Auth email handoff$|type=invite|type=recovery|without an `#access_token` fragment' docs/operations/agent-management-local.md
```

Expected: 4 matches: one section heading, one Invite template line, one Recovery template line, and one no-fragment acceptance rule. If `rg` reports a different count because a formatter wraps prose, inspect the matched lines and require all four semantic items before continuing.

- [ ] **Step 4: Commit the operator runbook**

```bash
git add docs/operations/agent-management-local.md
git commit -m "docs: add hosted auth template rollout"
```

---

### Task 4: Run Repository Verification and Hosted Acceptance

**Files:**
- Verify only: all files changed in Tasks 1-3
- Hosted configuration: Supabase Dashboard → Authentication → Email Templates for the confirmed development project

**Interfaces:**
- Consumes: the committed local templates/tests/runbook and a confirmed non-production Supabase project.
- Produces: passing repository checks plus evidence that newly issued Invite and Recovery emails complete the SSR token-hash handoff.

- [ ] **Step 1: Run all focused Auth regression tests**

```bash
npm test -- tests/unit/auth-email-template.test.ts tests/components/login-page.test.tsx tests/components/login-form.test.tsx tests/unit/auth-actions.test.ts tests/integration/auth-invitation.test.ts
```

Expected: all selected tests PASS. If the hosted-only integration test skips because its explicit environment gates are absent, record the skip and continue to the gated hosted step rather than weakening the gate.

- [ ] **Step 2: Run static verification**

```bash
npm run typecheck
npm run lint
```

Expected: both commands exit 0 with no TypeScript or ESLint errors.

- [ ] **Step 3: Run the full unit/component suite**

```bash
npm test
```

Expected: exit 0 with no failing tests.

- [ ] **Step 4: Build the production application**

```bash
npm run build
```

Expected: exit 0 and Next.js completes the production build without route or type errors.

- [ ] **Step 5: Revoke the disclosed session and apply the two hosted templates**

Follow Task 3's runbook against the exact development project resolved from `NEXT_PUBLIC_SUPABASE_URL`. Confirm the project reference visually before any change. Revoke all sessions for the affected invitee, leave its delivered pending application invitation unchanged during this change set, then update only the hosted Invite user and Reset password templates. Do not modify Site URL, redirect allow-list, SMTP, token lifetime, or unrelated Auth templates during this task. Cleanup of the half-completed Auth user and pending invitation is a separate destructive operation requiring explicit approval after confirming that the user has no membership or owned data.

Expected: the Dashboard shows the exact subjects and bodies from Task 1 and no active Auth session remains for the affected invitee.

- [ ] **Step 6: Issue a new invitation and verify the full hosted path**

From the platform UI, invite a fresh disposable email to one active development institution. Open the received email and complete password setup.

Expected:

- The browser reaches `/update-password` with `invitation` equal to the UUID created for the fresh test invitation.
- The URL contains neither `error=invalid-link` nor `#access_token`.
- A password shorter than 12 characters is rejected locally.
- A valid password accepts the invitation and the invitation row changes to `accepted`.
- Signing in routes the invitee only to its assigned active workspace.

- [ ] **Step 7: Verify the hosted recovery path**

Sign out, use Lupa password for the same disposable account, open the Recovery email, set a new password, and sign in again.

Expected:

- The browser reaches `/update-password` without an `invitation` query parameter.
- The URL contains neither `error=invalid-link` nor `#access_token`.
- Password update succeeds and the account can sign in with the new password.

- [ ] **Step 8: Review the final diff and record sanitized evidence**

```bash
git status --short
git diff --check
git log -3 --oneline
```

Expected: `git diff --check` exits 0; only intended task files are changed or committed. Record test command results and hosted acceptance outcomes without URLs, emails, tokens, passwords, or secret values.
