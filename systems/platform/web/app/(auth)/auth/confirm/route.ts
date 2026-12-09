import { NextResponse, type NextRequest } from "next/server";

function token(value: string | null): string | null {
  return value && value.length >= 16 && value.length <= 512 ? value : null;
}

export async function GET(request: NextRequest) {
  const invitation = token(request.nextUrl.searchParams.get("invitation"));
  const resetToken = token(request.nextUrl.searchParams.get("token"));

  if (invitation) {
    const destination = new URL("/update-password", request.url);
    destination.searchParams.set("invitation", invitation);
    return NextResponse.redirect(destination);
  }
  if (resetToken) {
    const destination = new URL("/update-password", request.url);
    destination.searchParams.set("token", resetToken);
    return NextResponse.redirect(destination);
  }
  return NextResponse.redirect(new URL("/login?error=invalid-link", request.url));
}
