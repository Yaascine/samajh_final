"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useEffect, useState } from "react";
import { Account, useAuth } from "@/lib/auth";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const { refresh } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/setup/status", { cache: "no-store" })
      .then(async (response) => response.ok ? await response.json() as { required: boolean } : null)
      .then((state) => { if (state?.required) router.replace("/setup"); })
      .catch(() => undefined);
  }, [router]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!username.trim() || !password) { setError("Enter your username and password."); return; }
    setBusy(true);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (!response.ok) {
        setError(response.status === 401 ? "The username or password is incorrect." : "Login is unavailable. Check the local API and try again.");
        return;
      }
      const account = await response.json() as Account;
      await refresh();
      const requested = params.get("next");
      router.replace(requested?.startsWith("/") ? requested : account.role === "admin" ? "/admin" : "/dashboard");
    } catch {
      setError("The local API could not be reached.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page" dir="ltr">
      <section className="login-intro"><Link className="brand" href="/"><span>س</span><b>Samajh</b></Link><div><p className="kicker">Secure local access</p><h1>Return to your classroom evidence.</h1><p>Teachers and administrators use the same form. Your role determines the workspace after login.</p></div><small>No cloud identity provider. Sessions stay on this machine.</small></section>
      <section className="login-panel">
        <form onSubmit={submit} noValidate>
          <div><h2>Log in</h2><p>Use the account created by your local administrator.</p></div>
          <label>Username<input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} aria-invalid={Boolean(error)} /></label>
          <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} aria-invalid={Boolean(error)} /></label>
          {error ? <p className="form-error" role="alert">{error}</p> : null}
          <button className="button primary" disabled={busy} type="submit">{busy ? "Signing in…" : "Log in"}</button>
          <Link href="/">Back to Samajh</Link>
        </form>
      </section>
    </main>
  );
}

export default function LoginPage() {
  return <Suspense fallback={<main className="auth-loading">Loading secure login…</main>}><LoginForm /></Suspense>;
}
