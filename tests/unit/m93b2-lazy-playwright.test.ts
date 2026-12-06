/**
 * M9.3B.2 — penjaga regresi HTTP 500 /dokumen di Netlify: tidak boleh ada impor NILAI `playwright` di tingkat atas
 * kode aplikasi (`src/`). playwright-core membaca `browsers.json` lewat require dinamis saat dimuat; berkas itu tidak
 * terlacak bundler serverless sehingga modul yang mengimpornya gagal dimuat. Render PDF memuat playwright secara malas.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../../src");
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) return n === "generated" ? [] : files(p);
    return /\.(ts|tsx|mts)$/.test(n) ? [p] : [];
  });
}

describe("playwright dimuat malas", () => {
  it("tidak ada `import … from \"playwright\"` bernilai (hanya `import type`) di src/", () => {
    const offenders = files(SRC).filter((f) => /^\s*import\s+(?!type\b)[^;]*?from\s+["']playwright(-core)?["']/m.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
  });
  it("renderer & bank tanda tangan uji memakai import() dinamis", () => {
    const renderer = readFileSync(path.join(SRC, "modules/documents/infrastructure/chromium-renderer.ts"), "utf8");
    const sig = readFileSync(path.join(SRC, "modules/documents/poc/signatures.ts"), "utf8");
    expect(renderer).toMatch(/import\("playwright"\)/);
    expect(sig).toMatch(/import\("playwright"\)/);
  });
});
