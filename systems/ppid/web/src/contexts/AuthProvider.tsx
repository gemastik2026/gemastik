import { useEffect, useMemo, useState } from "react";
import { apiFetch, AUTH_UNAUTHORIZED_EVENT } from "@/lib/api";
import { authLoginResponseSchema, authUserSchema } from "@/lib/schemas";
import type { AuthUser } from "@/types/api";
import { AuthContext, type AuthContextValue } from "@/contexts/AuthContext";

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    const clearExpiredSession = () => {
      setUser(null);
    };
    window.addEventListener(AUTH_UNAUTHORIZED_EVENT, clearExpiredSession);
    apiFetch("/api/auth/me", { signal: controller.signal })
      .then((value) => authUserSchema.parse(value))
      .then(setUser)
      .catch(() => {
        setUser(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
    return () => {
      controller.abort();
      window.removeEventListener(AUTH_UNAUTHORIZED_EVENT, clearExpiredSession);
    };
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isAuthenticated: user !== null,
      isLoading,
      login: async (username, password) => {
        const response = authLoginResponseSchema.parse(
          await apiFetch("/api/auth/login", {
            method: "POST",
            body: JSON.stringify({ username, password }),
          }),
        );
        setUser(response.user);
      },
      logout: async () => {
        try {
          await apiFetch("/api/auth/logout", { method: "POST" });
        } finally {
          setUser(null);
        }
      },
    }),
    [isLoading, user],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
