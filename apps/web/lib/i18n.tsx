"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";

export type Language = "en" | "ur";

const LanguageContext = createContext<{
  language: Language;
  setLanguage: (language: Language) => void;
}>({ language: "en", setLanguage: () => undefined });

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguageState] = useState<Language>("en");
  useEffect(() => {
    const saved = window.localStorage.getItem("samajh-language");
    if (saved === "ur" || saved === "en") setLanguageState(saved);
  }, []);
  useEffect(() => {
    document.documentElement.lang = language === "ur" ? "ur" : "en";
    document.documentElement.dir = language === "ur" ? "rtl" : "ltr";
    window.localStorage.setItem("samajh-language", language);
  }, [language]);
  const value = useMemo(() => ({
    language,
    setLanguage: (next: Language) => setLanguageState(next),
  }), [language]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  return useContext(LanguageContext);
}

export function LanguageSwitch() {
  const { language, setLanguage } = useLanguage();
  return (
    <div className="language-switch" role="group" aria-label="Language">
      <button type="button" className={language === "en" ? "active" : ""} onClick={() => setLanguage("en")}>English</button>
      <span aria-hidden="true">|</span>
      <button type="button" lang="ur" className={language === "ur" ? "active" : ""} onClick={() => setLanguage("ur")}>اردو</button>
    </div>
  );
}
