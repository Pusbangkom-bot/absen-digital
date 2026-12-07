import type { MetadataRoute } from "next";

/**
 * M9.4.1 (WP-2) — Web App Manifest Absen Digital untuk Add to Home Screen & ikon aplikasi.
 * Tidak mendaftarkan Service Worker dan tidak menyimpan data sensitif/offline.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Absen Digital",
    short_name: "Absen",
    description: "Administrasi kehadiran Pusbangkom SDM Legislatif.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#0B1220",
    theme_color: "#101D30",
    lang: "id",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
  };
}
