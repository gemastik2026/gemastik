import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { AUTH_UNAUTHORIZED_EVENT, getCurrentAdmin, login as apiLogin, logout as apiLogout, type AdminUser } from "./api";

type AuthContextValue = { user: AdminUser | null; isLoading: boolean; isAuthenticated: boolean; login: (username: string, password: string) => Promise<void>; logout: () => Promise<void> };
const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AdminUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    const clearSession = () => setUser(null);
    window.addEventListener(AUTH_UNAUTHORIZED_EVENT, clearSession);
    getCurrentAdmin()
      .then(setUser)
      .catch(() => setUser(null))
      .finally(() => { if (!controller.signal.aborted) setIsLoading(false); });
    return () => { controller.abort(); window.removeEventListener(AUTH_UNAUTHORIZED_EVENT, clearSession); };
  }, []);
  const value = useMemo<AuthContextValue>(() => ({
    user,
    isLoading,
    isAuthenticated: user !== null,
    login: async (username, password) => setUser(await apiLogin(username, password)),
    logout: async () => { try { await apiLogout(); } finally { setUser(null); } },
  }), [isLoading, user]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth harus digunakan di dalam AuthProvider");
  return value;
}
