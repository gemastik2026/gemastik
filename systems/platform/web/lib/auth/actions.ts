"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { serverEnv } from "@/lib/env";
import { createServerSupabase } from "@/lib/supabase/server";

const loginSchema = z.object({
  email: z.email(),
  password: z.string().min(8).max(200),
});
const emailSchema = z.object({ email: z.email() });
const passwordSchema = z.object({
  password: z.string().min(12).max(200),
  invitationId: z.uuid().optional(),
});

export async function login(formData: FormData) {
  const input = loginSchema.safeParse(Object.fromEntries(formData));
  if (!input.success) return { error: "Email atau password tidak valid." };

  const supabase = await createServerSupabase();
  const { error } = await supabase.auth.signInWithPassword(input.data);
  if (error) return { error: "Email atau password tidak valid." };

  const { data: authData, error: userError } = await supabase.auth.getUser();
  if (userError || !authData.user) {
    await supabase.auth.signOut();
    return { error: "Email atau password tidak valid." };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("global_role,disabled_at")
    .eq("id", authData.user.id)
    .single();
  if (profile?.disabled_at) {
    await supabase.auth.signOut();
    return { error: "Akun dinonaktifkan." };
  }
  if (profile?.global_role === "platform_admin") redirect("/platform");

  const { data: membership } = await supabase
    .from("institution_members")
    .select("status,institutions!inner(slug,status)")
    .eq("user_id", authData.user.id)
    .eq("status", "active")
    .limit(1)
    .maybeSingle();
  if (membership?.institutions.status === "active") {
    redirect(`/workspace/${membership.institutions.slug}`);
  }
  return { error: "Workspace belum aktif." };
}

export async function requestPasswordReset(formData: FormData) {
  const input = emailSchema.safeParse(Object.fromEntries(formData));
  if (input.success) {
    try {
      const supabase = await createServerSupabase();
      const { error } = await supabase.auth.resetPasswordForEmail(input.data.email, {
        redirectTo: `${serverEnv().APP_URL}/auth/confirm?next=/update-password`,
      });
      if (error) return { error: "Email pemulihan tidak dapat dikirim. Coba lagi nanti." };
    } catch {
      return { error: "Email pemulihan tidak dapat dikirim. Coba lagi nanti." };
    }
  }
  return { success: "Jika akun terdaftar, email pemulihan telah dikirim." };
}

export async function updatePassword(formData: FormData) {
  const input = passwordSchema.safeParse(Object.fromEntries(formData));
  if (!input.success) return { error: "Password minimal 12 karakter." };

  const supabase = await createServerSupabase();
  const { error } = await supabase.auth.updateUser({ password: input.data.password });
  if (error) return { error: "Password tidak dapat diperbarui." };
  if (input.data.invitationId) {
    const { error: invitationError } = await supabase.rpc("accept_invitation", {
      invitation_id: input.data.invitationId,
    });
    if (invitationError) {
      return { error: "Undangan tidak valid atau sudah kedaluwarsa." };
    }
  }
  redirect("/login?password=updated");
}

export async function logout() {
  const supabase = await createServerSupabase();
  const { error } = await supabase.auth.signOut();
  if (error) throw new Error("Sesi tidak dapat diakhiri.");
  redirect("/login?logout=success");
}
