/**
 * M9.4.2 — Uji unit WP-1 (Clean Cutover Master Checksum & Guard), WP-2 (Navigasi Arsip), dan WP-3 (Isolasi CSS Print).
 */
import { describe, expect, it } from "vitest";
import { NAV_GROUPS } from "@/app/(admin)/_components/nav-items";
import { documentPrintCss, scopePrintRouteCss } from "@/modules/documents";
import {
  assertDistinctEndpoints,
  computeMasterDigest,
  digestsEqual,
  resolveEndpoint,
  type PersonTransferRow,
  type WorkUnitTransferRow,
} from "../../scripts/cloud/clean-cutover-master";

describe("M9.4.2 WP-3 — Isolasi ketat CSS halaman /cetak/dokumen/style.css", () => {
  it("menyekop seluruh aturan root html/body/html.dark dan template dokumen agar tidak bocor ke halaman admin", () => {
    for (const orientation of ["portrait", "landscape"] as const) {
      const raw = documentPrintCss(orientation);
      const scoped = scopePrintRouteCss(raw, orientation === "landscape" ? 267 : 180);

      // @page tetap ada untuk A4 Portrait/Landscape.
      expect(scoped).toContain(`@page { size: A4 ${orientation}; margin: 15mm; }`);

      // Tidak boleh ada selector root global tak tersekop yang memengaruhi halaman admin.
      const lines = scoped.split(/\r?\n/).map((l) => l.trim());
      for (const line of lines) {
        expect(line).not.toMatch(/^html\s*,\s*body\b/i);
        expect(line).not.toMatch(/^body\s*\{/i);
        expect(line).not.toMatch(/^\*\s*\{/);
        expect(line).not.toMatch(/^html\.dark\s*[,{]/i);
        expect(line).not.toMatch(/^table\.(grid|identity)\b/);
        expect(line).not.toMatch(/^\.(title|section|kop|note|sig)\s*[,{]/);
      }

      // Selector layar & cetak harus terikat pada .print-page-shell / data-print-page="1" / .print-sheet.
      expect(scoped).toContain("html:has(.print-page-shell)");
      expect(scoped).toContain('html[data-print-page="1"]');
      expect(scoped).toContain(".print-sheet table.grid");
      expect(scoped).toContain(".print-sheet .kop");
      expect(scoped).toContain("@media print");
    }
  });
});

describe("M9.4.2 WP-2 — Penyederhanaan Navigasi Sidebar Arsip", () => {
  it("mengubah label sidebar 'Dokumen & Arsip' menjadi 'Arsip' dengan route /dokumen tetap kompatibel", () => {
    const allItems = NAV_GROUPS.flatMap((g) => g.items);
    const arsip = allItems.find((i) => i.href === "/dokumen");
    expect(arsip).toBeDefined();
    expect(arsip?.label).toBe("Arsip");
    expect(allItems.some((i) => i.label === "Dokumen & Arsip")).toBe(false);
    expect(allItems.some((i) => i.href === "/kegiatan" && i.label === "Kegiatan")).toBe(true);
    expect(allItems.some((i) => i.href === "/monitoring" && i.label === "Monitoring")).toBe(true);
  });
});

describe("M9.4.2 WP-1 — Clean Cutover Master Checksum & Endpoint Guard", () => {
  const unitA: WorkUnitTransferRow = {
    id: "019a0000-0000-7000-8000-000000000001",
    name: "Biro Sintetis A",
    name_key: "biro sintetis a",
    name_search: "biro sintetis a",
    is_active: true,
    source: "IMPORT",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    version: 1,
  };
  const personA: PersonTransferRow = {
    id: "019a0000-0000-7000-8000-000000000101",
    kind: "INTERNAL",
    full_name: "Pegawai Sintetis 01",
    nip: "199001012099011001",
    position_title: "Analis Kebijakan Ahli Muda",
    work_unit_id: unitA.id,
    institution: null,
    rank_scheme: "PNS",
    rank_grade: "III/c",
    position_level: "NON_ESELON",
    position_level_source: "AUTO",
    birth_date: "1990-01-01",
    status: "ACTIVE",
    source: "IMPORT",
    search_text: "pegawai sintetis 01 199001012099011001 analis kebijakan ahli muda",
    sort_key: "5|99|pegawai sintetis 01",
    name_sort_key: "pegawai sintetis 01",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    version: 1,
  };

  it("menghasilkan checksum SHA-256 deterministik tanpa PII dan mendeteksi perubahan atribut apa pun", () => {
    const d1 = computeMasterDigest([unitA], [personA]);
    const d2 = computeMasterDigest([unitA], [{ ...personA }]);
    expect(digestsEqual(d1, d2)).toBe(true);
    expect(d1.workUnitCount).toBe(1);
    expect(d1.personCount).toBe(1);
    expect(d1.personInternalCount).toBe(1);
    expect(d1.personWithNipCount).toBe(1);
    expect(d1.personWithWorkUnitCount).toBe(1);

    // Output digest tidak pernah memuat PII mentah.
    const serialized = JSON.stringify(d1);
    expect(serialized).not.toContain("Pegawai Sintetis 01");
    expect(serialized).not.toContain("199001012099011001");
    expect(serialized).not.toContain("Biro Sintetis A");

    // Perubahan 1 atribut (mis. golongan atau relasi unit kerja) wajib mengubah digest.
    const dRankChanged = computeMasterDigest([unitA], [{ ...personA, rank_grade: "III/d" }]);
    expect(digestsEqual(d1, dRankChanged)).toBe(false);

    const dUnitChanged = computeMasterDigest([unitA], [{ ...personA, work_unit_id: null }]);
    expect(digestsEqual(d1, dUnitChanged)).toBe(false);
  });

  it("fail-closed: menolak host lokal, -pooler, absen_dev, dan source == target", () => {
    const validSrc = {
      CUTOVER_SOURCE_URL: "postgresql://owner:rahasia1234567890@ep-src.us-east-2.aws.neon.tech/absen_staging?sslmode=require",
      CUTOVER_SOURCE_ALLOW_HOST: "ep-src.us-east-2.aws.neon.tech",
      CUTOVER_SOURCE_ALLOW_DATABASE: "absen_staging",
      CUTOVER_SOURCE_ALLOW_ROLE: "owner",
    };
    const src = resolveEndpoint(validSrc, "CUTOVER_SOURCE");
    expect(src.database).toBe("absen_staging");

    expect(() =>
      resolveEndpoint(
        {
          ...validSrc,
          CUTOVER_SOURCE_URL: "postgresql://owner:rahasia1234567890@ep-src-pooler.us-east-2.aws.neon.tech/absen_staging?sslmode=require",
          CUTOVER_SOURCE_ALLOW_HOST: "ep-src-pooler.us-east-2.aws.neon.tech",
        },
        "CUTOVER_SOURCE",
      ),
    ).toThrow(/DIRECT/i);

    expect(() =>
      resolveEndpoint(
        {
          ...validSrc,
          CUTOVER_SOURCE_URL: "postgresql://owner:rahasia1234567890@127.0.0.1:5442/absen_dev?sslmode=require",
          CUTOVER_SOURCE_ALLOW_HOST: "127.0.0.1",
          CUTOVER_SOURCE_ALLOW_DATABASE: "absen_dev",
        },
        "CUTOVER_SOURCE",
      ),
    ).toThrow(/lokal/i);

    expect(() =>
      resolveEndpoint(
        {
          ...validSrc,
          CUTOVER_SOURCE_URL: "postgresql://owner:rahasia1234567890@ep-src.us-east-2.aws.neon.tech/absen_dev?sslmode=require",
          CUTOVER_SOURCE_ALLOW_DATABASE: "absen_dev",
        },
        "CUTOVER_SOURCE",
      ),
    ).toThrow(/dilarang/i);

    expect(() => assertDistinctEndpoints(src, { host: src.host, port: src.port, database: src.database })).toThrow(/tidak boleh menunjuk/i);
  });
});
