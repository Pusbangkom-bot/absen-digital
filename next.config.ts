import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Build uji terpisah (mis. NEXT_DIST_DIR=.next-e2e) agar build `.next` milik server operasional tidak ditimpa.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Build uji memeriksa tipe dengan konfigurasi yang TIDAK menyertakan artefak `.next` server operasional (tetap ketat).
  ...(process.env.NEXT_DIST_DIR ? { typescript: { tsconfigPath: "tsconfig.typecheck.json" } } : {}),
  reactStrictMode: true,
  typedRoutes: false,
  // Paket native/berat hanya di server (tidak di-bundle).
  // M8 Final Validation (TD-M8-27): exceljs eksternal — unzipper 0.12 memuat @aws-sdk/client-s3 secara opsional (lazy, tidak dipakai).
  serverExternalPackages: ["playwright", "playwright-core", "@node-rs/argon2", "pg", "exceljs"],
  async headers() {
    // M4: halaman & API publik pengisian — tidak diindeks, tidak di-cache, tanpa referrer (token di path halaman).
    const publicHeaders = [
      { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
      { key: "Cache-Control", value: "no-store, max-age=0" },
    ];
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/h/:path*", headers: publicHeaders },
      // M7: halaman pengisian ulang individual (token di path) — perlakuan sama dengan /h.
      { source: "/k/:path*", headers: publicHeaders },
      { source: "/api/public/:path*", headers: publicHeaders },
    ];
  },
};

export default nextConfig;
