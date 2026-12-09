"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { apiServerRequest } from "@/lib/api/server-request";

const loginSchema = z.object({
  email: z.email(),
  password: z.string().min(8).max(200),
});
const emailSchema = z.object({ email: z.email() });
const invitationSchema = z.object({
  token: z.string().min(16).max(512),
  password: z.string().min(12).max(200),
  displayName: z.string().min(1).max(160).optional(),
});
const passwordSchema = z.object({
  password: z.string().min(12).max(200),
  invitationToken: z.string().min(16).max(512).optional(),
  resetToken: z.string().min(16).max(512).optional(),
});

type SessionUser = {
  user: {
    userId: string;
    email: string;
    displayName: string | null;
    globalRole: "platform_admin" | null;
    memberships: Array<{
      institutionSlug: string;
      institutionStatus: "active" | "inactive";
      membershipStatus: "active" | "inactive";
      role: "institution_admin";
    }>;
  };
};

export async function login(formData: FormData) {
  const input = loginSchema.safeParse(Object.fromEntries(formData));
  if (!input.success) return { error: "Email atau password tidak valid." };

  const result = await apiServerRequest<SessionUser>("/api/auth/login", {
    method: "POST",
    body: input.data,
  });
  if (!result.ok || !result.data?.user) {
    if (result.error === "ACCOUNT_DISABLED") {
      return { error: "Akun dinonaktifkan." };
    }
    if (result.error === "API_UNAVAILABLE") {
      return { error: "Layanan autentikasi tidak tersedia. Coba lagi nanti." };
    }
    return { error: "Email atau password tidak valid." };
  }

  const user = result.data.user;
  if (user.globalRole === "platform_admin") redirect("/platform");

  const membership = user.memberships.find(
    (item) =>
      item.membershipStatus === "active" &&
      item.institutionStatus === "active",
  );
  if (membership) redirect(`/workspace/${membership.institutionSlug}`);
  return { error: "Workspace belum aktif." };
}

export async function requestPasswordReset(formData: FormData) {
  const input = emailSchema.safeParse(Object.fromEntries(formData));
  if (input.success) {
    const result = await apiServerRequest<{ accepted: true }>(
      "/api/auth/password-reset",
      { method: "POST", body: input.data },
    );
    if (!result.ok) {
      return { error: "Email pemulihan tidak dapat dikirim. Coba lagi nanti." };
    }
  }
  return { success: "Jika akun terdaftar, email pemulihan telah dikirim." };
}

export async function acceptInvitation(formData: FormData) {
  const input = invitationSchema.safeParse(Object.fromEntries(formData));
  if (!input.success) return { error: "Password minimal 12 karakter." };

  const result = await apiServerRequest<SessionUser>(
    "/api/auth/invitations/accept",
    {
      method: "POST",
      body: {
        token: input.data.token,
        password: input.data.password,
        displayName: input.data.displayName,
      },
    },
  );
  if (!result.ok) {
    if (result.error === "INVALID_INVITATION") {
      return { error: "Undangan tidak valid atau sudah kedaluwarsa." };
    }
    if (result.error === "API_UNAVAILABLE") {
      return { error: "Layanan autentikasi tidak tersedia. Coba lagi nanti." };
    }
    return { error: "Undangan tidak dapat diterima. Coba lagi nanti." };
  }
  redirect("/login?password=updated");
}

export async function updatePassword(formData: FormData) {
  const input = passwordSchema.safeParse(Object.fromEntries(formData));
  if (!input.success) return { error: "Password minimal 12 karakter." };

  if (input.data.resetToken) {
    const result = await apiServerRequest<{ ok: true }>(
      "/api/auth/password-reset/confirm",
      {
        method: "POST",
        body: { token: input.data.resetToken, password: input.data.password },
      },
    );
    if (!result.ok) {
      if (result.error === "INVALID_RESET_TOKEN") {
        return { error: "Tautan pemulihan tidak valid atau sudah kedaluwarsa." };
      }
      return { error: "Password tidak dapat diperbarui." };
    }
    redirect("/login?password=updated");
  }

  if (input.data.invitationToken) {
    return acceptInvitation(
      toFormData({
        token: input.data.invitationToken,
        password: input.data.password,
      }),
    );
  }

  return { error: "Tautan tidak valid. Minta tautan baru." };
}

function toFormData(values: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [key, value] of Object.entries(values)) formData.set(key, value);
  return formData;
}

export async function logout() {
  const result = await apiServerRequest<{ ok: true }>("/api/auth/logout", {
    method: "POST",
  });
  if (!result.ok) throw new Error("Sesi tidak dapat diakhiri.");
  redirect("/login?logout=success");
}
