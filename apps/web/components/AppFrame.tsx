"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { LanguageSwitch, useLanguage } from "@/lib/i18n";

const PUBLIC = new Set(["/", "/login", "/setup", "/privacy", "/camera-test"]);
const teacherNav = [
  ["/dashboard", "Home", "ہوم"], ["/sessions", "Sessions", "سیشن"],
  ["/scan", "Scan", "سکین"], ["/review", "Review", "جائزہ"],
  ["/lessons", "Lessons", "اسباق"], ["/reports", "Reports", "رپورٹس"],
  ["/settings", "Settings", "ترتیبات"],
];
const adminNav = [
  ["/admin", "Overview", "خلاصہ"], ["/admin/users", "Teachers", "اساتذہ"],
  ["/admin/jobs", "Jobs", "کام"], ["/admin/system", "System", "نظام"],
  ["/settings", "Settings", "ترتیبات"],
];

function titleFor(pathname: string, ur: boolean) {
  if (/^\/sessions\/\d+/.test(pathname)) return ur ? "سیشن کی تفصیل" : "Session workspace";
  const row = [...teacherNav, ...adminNav].find(([href]) => href === pathname);
  return row ? (ur ? row[2] : row[1]) : "Samajh";
}

export function AppFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { account, loading, logout } = useAuth();
  const { language } = useLanguage();
  const ur = language === "ur";
  const [online, setOnline] = useState<"checking" | "ok" | "ai-down" | "down">("checking");
  const isPublic = PUBLIC.has(pathname);

  useEffect(() => {
    if (!loading && !isPublic && !account) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    if (!loading && account?.role === "teacher" && pathname.startsWith("/admin")) router.replace("/dashboard");
    if (!loading && account?.must_change_password && pathname !== "/settings") router.replace("/settings");
  }, [account, isPublic, loading, pathname, router]);
  useEffect(() => {
    if (isPublic || !account) return;
    let active = true;
    void Promise.all([fetch("/api/health", { cache: "no-store" }), fetch("/api/health/ai", { cache: "no-store" })])
      .then(async ([api, ai]) => { const aiBody = ai.ok ? await ai.json() as { available?: boolean } : null; if (active) setOnline(!api.ok ? "down" : aiBody?.available ? "ok" : "ai-down"); })
      .catch(() => { if (active) setOnline("down"); });
    return () => { active = false; };
  }, [account, isPublic, pathname]);

  if (isPublic) return <>{children}</>;
  if (loading || !account) return <main className="auth-loading" aria-live="polite">{ur ? "محفوظ سیشن کی جانچ…" : "Checking secure session…"}</main>;

  const nav = account.role === "admin" ? adminNav : teacherNav;
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link className="brand" href={account.role === "admin" ? "/admin" : "/dashboard"}><span>س</span><b>Samajh</b></Link>
        <nav aria-label="Primary navigation">
          {nav.map(([href, en, اردو]) => <Link key={href} className={pathname === href || (href !== "/dashboard" && pathname.startsWith(`${href}/`)) ? "active" : ""} href={href}>{ur ? اردو : en}</Link>)}
        </nav>
        <div className="sidebar-foot">
          <div className="identity"><span>{account.display_name.slice(0, 1).toUpperCase()}</span><div><b>{account.display_name}</b><small>{account.role}</small></div></div>
          <button className="text-button" onClick={() => void logout()}>{ur ? "لاگ آؤٹ" : "Log out"}</button>
        </div>
      </aside>
      <div className="app-column">
        <header className="app-header">
          <div><small>{ur ? "استاد کی جگہ" : account.role === "admin" ? "Local administration" : "Teacher workspace"}</small><h1>{titleFor(pathname, ur)}</h1></div>
          <div className="header-tools"><span className={`system-chip ${online}`}><i />{online === "ok" ? (ur ? "Ollama تیار" : "Ollama ready") : online === "ai-down" ? (ur ? "Ollama آف لائن" : "Ollama offline") : online === "down" ? (ur ? "API آف لائن" : "API offline") : (ur ? "جانچ" : "Checking")}</span><LanguageSwitch /></div>
        </header>
        <main className="app-content">{children}</main>
      </div>
      <nav className="mobile-nav" aria-label="Mobile navigation">
        {nav.slice(0, 5).map(([href, en, اردو]) => <Link key={href} className={pathname === href ? "active" : ""} href={href}>{ur ? اردو : en}</Link>)}
      </nav>
    </div>
  );
}
