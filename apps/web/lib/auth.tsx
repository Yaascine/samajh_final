"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

export interface Account {
  id: number;
  username: string;
  role: "teacher" | "admin";
  display_name: string;
  school_name: string | null;
  preferred_language: "en" | "ur";
  must_change_password: boolean;
  teacher_id: number | null;
}

const AuthContext = createContext<{
  account: Account | null;
  loading: boolean;
  refresh: () => Promise<Account | null>;
  logout: () => Promise<void>;
}>({ account: null, loading: true, refresh: async () => null, logout: async () => undefined });

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/auth/me?fresh=${Date.now()}`, {
        cache: "no-store",
        credentials: "same-origin",
        headers: { "cache-control": "no-cache" },
      });
      if (!response.ok) { setAccount(null); return null; }
      const next = await response.json() as Account;
      setAccount(next);
      return next;
    } catch {
      setAccount(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const logout = useCallback(async () => {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => undefined);
    setAccount(null);
    window.location.assign("/login");
  }, []);
  const value = useMemo(() => ({ account, loading, refresh, logout }), [account, loading, refresh, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() { return useContext(AuthContext); }
