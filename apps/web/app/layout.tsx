import type { Metadata, Viewport } from "next";
import "./globals.css";
import { LanguageProvider } from "@/lib/i18n";
import { AuthProvider } from "@/lib/auth";
import { AppFrame } from "@/components/AppFrame";

export const metadata: Metadata = {
  title: "Samajh | Local classroom insight",
  description: "Classroom misconception radar for Grade 5 mathematics.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#f4f6f2",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <LanguageProvider>
          <AuthProvider><AppFrame>{children}</AppFrame></AuthProvider>
        </LanguageProvider>
      </body>
    </html>
  );
}
