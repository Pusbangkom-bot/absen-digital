/**
 * M9.4 — Uji unit Browser Print Engine, konfigurasi cloud `PDF_ENGINE=browser-print`,
 * CSS cetak baseline, dan integritas manifest snapshot.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "@/modules/archive/application/archive-service";
import { computeRecordDigestsSha256, parseSnapshotManifest, SNAPSHOT_TEMPLATE_VERSION, type ArchiveManifestV2 } from "@/modules/archive/application/snapshot-archive";
import {
  CURRENT_PRINT_TEMPLATE_VERSION,
  documentPrintCss,
  evaluateHistoricalVisualParity,
  resolvePrintTemplateCss,
} from "@/modules/documents/infrastructure/html-template";
import { cloudConfigProblems, DeployConfigError, finalizationRunnerEnabled, pdfEngine } from "@/shared/config/deploy-target";
import { AppError } from "@/shared/errors";
import { HARDENED_TABLE_POLICIES } from "../../scripts/cloud/cloud-db";

const BASE_CLOUD = {
  ABSEN_DEPLOY_TARGET: "cloud",
  APP_BASE_URL: "https://absen.contoh.invalid",
  DATABASE_URL: "postgresql://u:p@db.contoh.invalid/absen_staging?sslmode=require",
  ABSEN_CLIENT_IP_HEADER: "x-nf-client-connection-ip",
};

describe("M9.4 — PDF_ENGINE=browser-print pada deploy-target", () => {
  it("diterima pada target cloud tanpa membutuhkan variabel worker berbayar", () => {
    const env = { ...BASE_CLOUD, PDF_ENGINE: "browser-print" };
    expect(pdfEngine(env)).toBe("browser-print");
    expect(cloudConfigProblems(env)).toEqual([]);
    expect(finalizationRunnerEnabled(env)).toBe(false);
  });

  it("simulasi cloud startup preflight dengan PDF_ENGINE=browser-print lulus tanpa worker & tanpa runner", async () => {
    const { compareMigrations, runStartupPreflight } = await import("@/shared/startup/preflight");
    const { EXPECTED_MIGRATIONS, REQUIRED_COLUMNS } = await import("@/shared/startup/expected-schema");
    expect(compareMigrations(EXPECTED_MIGRATIONS.map((name) => ({ name, finished: true, rolledBack: false })))).toEqual([]);
    const res = await runStartupPreflight({
      query: async (sql) => {
        if (sql.includes("to_regclass")) return { rows: [{ ok: true }] };
        if (sql.includes("_prisma_migrations")) return { rows: EXPECTED_MIGRATIONS.map((name) => ({ name, finished: true, rolled: false })) };
        return { rows: REQUIRED_COLUMNS.map(([table_name, column_name]) => ({ table_name, column_name })) };
      },
    });
    expect(res.ok).toBe(true);
    expect(res.applied).toBe(EXPECTED_MIGRATIONS.length);
  });

  it("diterima pada target lokal dan menonaktifkan runner finalisasi background", () => {
    const env = { PDF_ENGINE: "browser-print" };
    expect(pdfEngine(env)).toBe("browser-print");
    expect(finalizationRunnerEnabled(env)).toBe(false);
  });

  it("mempertahankan perilaku seluruh mode existing (local, worker, unavailable) & fail-closed", () => {
    expect(pdfEngine({})).toBe("local");
    expect(finalizationRunnerEnabled({})).toBe(true);
    expect(pdfEngine({ PDF_ENGINE: "unavailable" })).toBe("unavailable");
    expect(finalizationRunnerEnabled({ PDF_ENGINE: "unavailable" })).toBe(false);
    expect(cloudConfigProblems({ ...BASE_CLOUD, PDF_ENGINE: "local" })).toContain("PDF_ENGINE");
    expect(() => pdfEngine({ PDF_ENGINE: "chromium-magic" })).toThrow(DeployConfigError);
  });
});

describe("M9.4 — CSS cetak tunggal (documentPrintCss)", () => {
  it("mempertahankan standar A4 Portrait & Landscape, margin 15mm, Arial, kop 180mm, header tabel berulang, tanpa nomor halaman", () => {
    const portrait = documentPrintCss("portrait");
    expect(portrait).toContain("@page { size: A4 portrait; margin: 15mm; }");
    expect(portrait).toContain(".section { width: 180mm; }");
    expect(portrait).toContain("font-family: Arial, sans-serif;");
    expect(portrait).toContain(".kop { display: block; width: 180mm;");
    expect(portrait).toContain("table.grid thead { display: table-header-group; }");
    expect(portrait).toContain("table.grid tr { break-inside: avoid; page-break-inside: avoid; }");
    expect(portrait).not.toContain("counter(page)");

    const landscape = documentPrintCss("landscape");
    expect(landscape).toContain("@page { size: A4 landscape; margin: 15mm; }");
    expect(landscape).toContain(".section { width: 267mm; }");
  });
});

describe("M9.4 — integritas manifest snapshot & digest catatan", () => {
  it("computeRecordDigestsSha256 deterministik (tak tergantung urutan input) dan peka terhadap perubahan", () => {
    const a = { recordId: "00000000-0000-0000-0000-000000000001", signatureId: "s1", signatureSha256: "a".repeat(64), integritySha256: "b".repeat(64) };
    const b = { recordId: "00000000-0000-0000-0000-000000000002", signatureId: "s2", signatureSha256: "c".repeat(64), integritySha256: "d".repeat(64) };
    const h1 = computeRecordDigestsSha256([a, b]);
    const h2 = computeRecordDigestsSha256([b, a]);
    expect(h1).toBe(h2);
    const hTampered = computeRecordDigestsSha256([a, { ...b, signatureSha256: "e".repeat(64) }]);
    expect(hTampered).not.toBe(h1);
  });

  it("parseSnapshotManifest menerima manifest v2 utuh dan menolak manifest termodifikasi dengan ARCHIVE_INTEGRITY", () => {
    const manifest: ArchiveManifestV2 = {
      schema: 2,
      archiveMode: "snapshot",
      activityId: "11111111-1111-4111-8111-111111111111",
      versionNo: 1,
      jobId: "22222222-2222-4222-8222-222222222222",
      snapshotAt: "2026-12-06T00:00:00.000Z",
      sourceFingerprint: "f".repeat(64),
      finalizedBySession: null,
      reason: "Selesai uji",
      records: { active: 1, voided: 0, voidedRecordIds: [] },
      summary: { participants: 2, teachers: 0, sessions: 1, activeRecords: 1, voidedRecords: 0, forms: [] },
      engine: { mode: "browser-print", templateVersion: SNAPSHOT_TEMPLATE_VERSION, app: "0.2.0-m2", node: "v26", font: "Arial", kopBandSha256: "1".repeat(64), kopSourceSha256: "2".repeat(64) },
      documents: [{ kind: "UMUM", orientations: ["portrait", "landscape"], sectionCount: 1, rowCount: 2, signatureCount: 1 }],
      snapshot: {
        activity: { id: "11111111-1111-4111-8111-111111111111", name: "Rapat Sintetis", kind: "NONPELATIHAN", categoryCode: "RAPAT_KOORDINASI", categoryLabel: "Rapat Koordinasi", activityForm: null, organizer: "Pusbangkom", location: "Ruang A", startDate: "2026-12-05", endDate: "2026-12-05", mode: "SEKALI", allowOther: false },
        kinds: ["UMUM"],
        byKind: { UMUM: { sessions: [], entries: [], assignments: [], recordIds: [], recordSigDigestsSha256: computeRecordDigestsSha256([]) } },
      },
    };
    const sha = createHash("sha256").update(canonicalJson(manifest)).digest("hex");
    expect(parseSnapshotManifest(manifest, sha).versionNo).toBe(1);

    const tampered = { ...manifest, reason: "Diubah diam-diam" };
    let err: unknown = null;
    try {
      parseSnapshotManifest(tampered, sha);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe("ARCHIVE_INTEGRITY");
  });
});

describe("M9.4 Release Gate — G2 Preservasi Template Historis & G4 Privilege Cloud", () => {
  it("resolvePrintTemplateCss memakai registri versi historis dan menandai versi tak dikenal secara eksplisit", () => {
    const known = resolvePrintTemplateCss("m9.4-browser-print-v1", "portrait");
    expect(known.knownVersion).toBe(true);
    expect(known.resolvedVersion).toBe(CURRENT_PRINT_TEMPLATE_VERSION);
    expect(known.css).toContain("@page { size: A4 portrait; margin: 15mm; }");

    const unknown = resolvePrintTemplateCss("m99-legacy-unknown-v9", "landscape");
    expect(unknown.knownVersion).toBe(false);
    expect(unknown.requestedVersion).toBe("m99-legacy-unknown-v9");
    expect(unknown.resolvedVersion).toBe(CURRENT_PRINT_TEMPLATE_VERSION);
    expect(unknown.css).toContain("@page { size: A4 landscape; margin: 15mm; }");
  });

  it("evaluateHistoricalVisualParity membedakan integritas data vs perbedaan kop/template tanpa diam-diam", () => {
    const exact = evaluateHistoricalVisualParity({
      recordedTemplateVersion: "m9.4-browser-print-v1",
      recordedKopBandSha256: "a".repeat(64),
      recordedKopSourceSha256: "b".repeat(64),
      currentKopBandSha256: "a".repeat(64),
      currentKopSourceSha256: "b".repeat(64),
    });
    expect(exact.dataIntegrityVerified).toBe(true);
    expect(exact.templateMatched).toBe(true);
    expect(exact.kopMatched).toBe(true);
    expect(exact.notices).toEqual([]);

    const kopChanged = evaluateHistoricalVisualParity({
      recordedTemplateVersion: "m9.4-browser-print-v1",
      recordedKopBandSha256: "a".repeat(64),
      recordedKopSourceSha256: "b".repeat(64),
      currentKopBandSha256: "c".repeat(64),
      currentKopSourceSha256: "d".repeat(64),
    });
    expect(kopChanged.dataIntegrityVerified).toBe(true);
    expect(kopChanged.templateMatched).toBe(true);
    expect(kopChanged.kopMatched).toBe(false);
    expect(kopChanged.notices.length).toBe(1);
    expect(kopChanged.notices[0]).toMatch(/kop surat.*berbeda/i);

    const templateUnknown = evaluateHistoricalVisualParity({
      recordedTemplateVersion: "m9.0-old-v0",
      recordedKopBandSha256: "a".repeat(64),
      recordedKopSourceSha256: "b".repeat(64),
      currentKopBandSha256: "a".repeat(64),
      currentKopSourceSha256: "b".repeat(64),
    });
    expect(templateUnknown.dataIntegrityVerified).toBe(true);
    expect(templateUnknown.templateMatched).toBe(false);
    expect(templateUnknown.kopMatched).toBe(true);
    expect(templateUnknown.notices.length).toBe(1);
    expect(templateUnknown.notices[0]).toMatch(/template cetak arsip/i);
  });

  it("G4: matriks least-privilege absen_runtime existing sudah mencakup seluruh operasi finalisasi snapshot", () => {
    const byTable = new Map(HARDENED_TABLE_POLICIES.map((p) => [p.table, p]));
    expect(byTable.get("document_archive_version")?.allowed).toEqual(["SELECT", "INSERT"]);
    expect(byTable.get("finalization_job")?.allowed).toEqual(["SELECT", "INSERT", "UPDATE"]);
    expect(byTable.get("audit_log")?.allowed).toEqual(["SELECT", "INSERT"]);
    expect(byTable.get("attendance_signature")?.allowed).toEqual(["SELECT", "INSERT"]);
    expect(byTable.get("attendance_record")?.allowed).toEqual(["SELECT", "INSERT", "UPDATE"]);
  });
});
