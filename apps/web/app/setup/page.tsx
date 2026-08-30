"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";

export default function SetupPage() {
  const router = useRouter();
  const { refresh } = useAuth();
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/setup/status", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const state = await response.json() as { required: boolean };
        if (!state.required) router.replace("/login");
        else setChecking(false);
      })
      .catch(() => {
        setError("The local API is not ready. Keep the launcher open and retry.");
        setChecking(false);
      });
  }, [router]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const form = new FormData(event.currentTarget);
    const username = String(form.get("username") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const confirmation = String(form.get("confirmation") ?? "");
    if (password !== confirmation) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/setup/admin", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { detail?: string } | null;
        throw new Error(body?.detail ?? "Administrator setup could not be completed.");
      }
      await refresh();
      router.replace("/admin");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Administrator setup could not be completed.");
      setBusy(false);
    }
  }

  if (checking) return <main className="auth-loading" aria-live="polite">Checking this installation…</main>;

  return (
    <main className="setup-page" dir="ltr">
      <section className="setup-intro">
        <Link className="brand" href="/"><span>س</span><b>Samajh</b></Link>
        <div><p className="kicker">First-time setup</p><h1>Create the local administrator.</h1><p>This one account manages teachers and system health. It exists only in the SQLite database on this computer.</p></div>
        <ul><li>No universal default password</li><li>Argon2id password hashing</li><li>No cloud identity or student account</li></ul>
      </section>
      <section className="setup-panel">
        <form onSubmit={submit} noValidate>
          <div><h2>Secure this installation</h2><p>Use a memorable username and a password of at least 12 characters.</p></div>
          <label>Administrator username<input name="username" minLength={3} maxLength={80} required autoComplete="username" /></label>
          <label>Password<input name="password" type="password" minLength={12} maxLength={256} required autoComplete="new-password" /></label>
          <label>Confirm password<input name="confirmation" type="password" minLength={12} maxLength={256} required autoComplete="new-password" /></label>
          {error ? <p className="form-error" role="alert">{error}</p> : null}
          <button className="button primary" type="submit" disabled={busy}>{busy ? "Creating administrator…" : "Create administrator"}</button>
          <small>After this step, initial setup is permanently disabled.</small>
        </form>
      </section>
    </main>
  );
}
