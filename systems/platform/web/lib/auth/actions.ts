"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { apiServerRequest } from "@/lib/api/server-request";
import { apiServerRequestData } from "@/lib/api/parsed-request";

const loginSchema = z.object({
  email: z.email(),
  password: z.string().min(8).max(200),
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

const sessionUserSchema: z.ZodType<SessionUser> = z.object({
  user: z.object({
    userId: z.string(),
    email: z.string(),
    displayName: z.string().nullable(),
    globalRole: z.enum(["platform_admin"]).nullable(),
    memberships: z.array(
      z.object({
        institutionSlug: z.string(),
        institutionStatus: z.enum(["active", "inactive"]),
        membershipStatus: z.enum(["active", "inactive"]),
        role: z.literal("institution_admin"),
      }),
    ),
  }),
});

export async function login(formData: FormData) {
  const input = loginSchema.safeParse(Object.fromEntries(formData));
  if (!input.success) return { error: "Email atau password tidak valid." };

  const result = await apiServerRequestData("/api/auth/login", sessionUserSchema, {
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
    (item) => item.membershipStatus === "active" && item.institutionStatus === "active",
  );
  if (membership) redirect(`/workspace/${membership.institutionSlug}`);
  return { error: "Workspace belum aktif." };
}

export async function logout() {
  const result = await apiServerRequest("/api/auth/logout", {
    method: "POST",
  });
  if (!result.ok) throw new Error("Sesi tidak dapat diakhiri.");
  redirect("/login?logout=success");
}
