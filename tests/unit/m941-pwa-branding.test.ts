/**
 * M9.4.1 (WP-2) — Uji unit Favicon, Ikon Aplikasi, Web App Manifest, dan keamanan (tanpa Service Worker).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";
import { config as proxyConfig } from "@/proxy";

const ROOT = process.cwd();
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPngSize(relPath: string): { width: number; height: number } {
  const buf = readFileSync(path.join(ROOT, relPath));
  expect(buf.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe("M9.4.1 WP-2 — Favicon, Ikon, & Web App Manifest", () => {
  it("manifest memenuhi spesifikasi branding Absen Digital & Add to Home Screen", () => {
    const m = manifest();
    expect(m.name).toBe("Absen Digital");
    expect(m.short_name).toBe("Absen");
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/");
    expect(m.scope).toBe("/");
    expect(m.theme_color).toBe("#101D30");
    expect(m.background_color).toBe("#0B1220");
    const srcs = (m.icons ?? []).map((i) => `${i.src}:${i.sizes}:${i.purpose ?? ""}`);
    expect(srcs).toContain("/icons/icon-192.png:192x192:any");
    expect(srcs).toContain("/icons/icon-512.png:512x512:any");
    expect(srcs).toContain("/icons/icon-maskable-512.png:512x512:maskable");
  });

  it("seluruh aset PNG (180/192/512) dan multi-frame favicon.ico valid & berdimensi eksak", () => {
    expect(readPngSize("public/icons/icon-192.png")).toEqual({ width: 192, height: 192 });
    expect(readPngSize("public/icons/icon-512.png")).toEqual({ width: 512, height: 512 });
    expect(readPngSize("public/icons/icon-maskable-512.png")).toEqual({ width: 512, height: 512 });
    expect(readPngSize("public/icons/apple-touch-icon.png")).toEqual({ width: 180, height: 180 });
    expect(readPngSize("src/app/apple-icon.png")).toEqual({ width: 180, height: 180 });

    const ico = readFileSync(path.join(ROOT, "src/app/favicon.ico"));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1); // ICO type
    expect(ico.readUInt16LE(4)).toBe(2); // 16x16 & 32x32 frames
    expect(ico.readUInt8(6)).toBe(16);
    expect(ico.readUInt8(22)).toBe(32);

    const svg = readFileSync(path.join(ROOT, "src/app/icon.svg"), "utf8");
    expect(svg).toContain("#101D30");
    expect(svg).toContain("#C5A66D");
  });

  it("proxy matcher mengecualikan manifest & ikon dan tidak ada Service Worker yang menyimpan data sensitif", () => {
    const src = String(proxyConfig.matcher[0]!.source);
    expect(src).toContain("manifest.webmanifest");
    expect(src).toContain("favicon.ico");
    expect(src).toContain("icon.svg");
    expect(src).toContain("apple-icon.png");
    expect(src).toContain("icons/");
    expect(existsSync(path.join(ROOT, "public/sw.js"))).toBe(false);
    expect(existsSync(path.join(ROOT, "public/service-worker.js"))).toBe(false);
  });
});
