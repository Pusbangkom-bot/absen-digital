import "@fontsource-variable/inter";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { NonceBridge } from "@/shared/ui/nonce-bridge";
import { ThemeSync } from "@/shared/ui/theme";
import { THEME_INIT_SCRIPT } from "@/shared/ui/theme-script";

export const metadata: Metadata = {
  title: { default: "Absen Digital", template: "%s · Absen Digital" },
  description: "Administrasi kehadiran Pusbangkom SDM Legislatif.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F4F6F9" },
    { media: "(prefers-color-scheme: dark)", color: "#0B1220" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="id" suppressHydrationWarning>
      <head>
        {/* Konstanta statis tanpa data pengguna; harus inline agar tema diterapkan sebelum paint. */}
        {/* eslint-disable-next-line react/no-danger */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh">
        <ThemeSync />
        <NonceBridge />
        {children}
      </body>
    </html>
  );
}
