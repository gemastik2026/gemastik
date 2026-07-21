import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createServerSupabase } from "@/lib/supabase/server";

const confirmationSchema = z.object({
  token_hash: z.string().min(1).max(2048),
  type: z.enum(["signup", "invite", "magiclink", "recovery", "email_change", "email"]),
  next: z.string().startsWith("/update-password"),
  invitation: z.uuid().optional(),
});

function loginError(request: NextRequest) {
  return NextResponse.redirect(new URL("/login?error=invalid-link", request.url));
}

export async function GET(request: NextRequest) {
  const input = confirmationSchema.safeParse(
    Object.fromEntries(request.nextUrl.searchParams),
  );
  if (!input.success) return loginError(request);

  const supabase = await createServerSupabase();
  const { error } = await supabase.auth.verifyOtp({
    token_hash: input.data.token_hash,
    type: input.data.type as EmailOtpType,
  });
  if (error) return loginError(request);

  const destination = new URL("/update-password", request.url);
  if (input.data.invitation) {
    destination.searchParams.set("invitation", input.data.invitation);
  }
  return NextResponse.redirect(destination);
}
