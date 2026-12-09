import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/api/proxy-session";

export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    "/login/:path*",
    "/reset-password/:path*",
    "/update-password/:path*",
    "/auth/:path*",
    "/platform/:path*",
    "/workspace/:path*",
  ],
};
