/**
 * M9.4.1 (WP-3) — Uji unit klasifikasi multi-sinyal & fail-closed untuk Clean Deployment Dry-Run.
 */
import { describe, expect, it } from "vitest";
import { classifyActivity, type ActivityProbe } from "../../scripts/cloud/synthetic-cleanup-dryrun";

const baseProbe = (over: Partial<ActivityProbe> = {}): ActivityProbe => ({
  id: "11111111-1111-4111-8111-111111111111",
  name: "Pelatihan Kepemimpinan Nasional Angkatan I",
  kind: "PELATIHAN",
  categoryCode: "PELATIHAN",
  activityForm: null,
  status: "DIPUBLIKASIKAN",
  deletedAt: null,
  trialMarkedAt: null,
  trialSource: null,
  location: "Ruang Rapat Utama",
  organizerName: "Pusbangkom SDM Legislatif",
  enabledForms: ["PENGAJAR", "PESERTA"],
  learningSessions: 2,
  auxWindows: [],
  rosterCount: 25,
  activeAttendanceCount: 10,
  totalAttendanceCount: 10,
  archiveVersionCount: 0,
  snapshotArchiveCount: 0,
  binaryArchiveCount: 0,
  hasActivitySeedAudit: false,
  hasSeedVolumeAudit: false,
  syntheticRosterRatio: 0,
  syntheticNipRatio: 0,
  ...over,
});

describe("M9.4.1 WP-3 — Klasifikasi Multi-Sinyal Clean Deployment Dry-Run", () => {
  it("mengenali fixture M9.3 hanya bila struktur DAN provenance spesifik kegiatan cocok penuh", () => {
    const exact = classifyActivity(
      baseProbe({
        name: "Pelatihan Penulisan Naskah Akademik (Sintetis)",
        location: "Ruang Sintetis",
        enabledForms: ["PENGAJAR", "PESERTA"],
        learningSessions: 2,
        auxWindows: [],
        rosterCount: 14,
        activeAttendanceCount: 3,
        totalAttendanceCount: 3,
        hasActivitySeedAudit: true,
        syntheticRosterRatio: 1,
      }),
    );
    expect(exact.classification).toBe("VERIFIED_SEED_FIXTURE");
    expect(exact.matchedFixtureKey).toBe("t2");
    expect(exact.cleanupPath).toBe("BLOCKED_BY_ACTIVE_RECORDS_USE_DB_REPLACEMENT");

    // Nama + struktur sama tetapi TANPA provenance spesifik kegiatan (walau ada audit seed volume global) → wajib review PO, TIDAK otomatis verified.
    const noProvenance = classifyActivity(
      baseProbe({
        name: "Pelatihan Penulisan Naskah Akademik (Sintetis)",
        location: "Aula Utama",
        enabledForms: ["PENGAJAR", "PESERTA"],
        learningSessions: 2,
        auxWindows: [],
        rosterCount: 14,
        hasActivitySeedAudit: false,
        hasSeedVolumeAudit: true,
        syntheticRosterRatio: 0,
      }),
    );
    expect(noProvenance.classification).toBe("CANDIDATE_MANUAL_UAT");
    expect(noProvenance.cleanupPath).toBe("MANUAL_PO_REVIEW_REQUIRED");

    // Nama sama tetapi struktur menyimpang → TIDAK otomatis dianggap fixture terverifikasi (wajib review PO).
    const mutated = classifyActivity(
      baseProbe({
        name: "Pelatihan Penulisan Naskah Akademik (Sintetis)",
        location: "Ruang Sintetis",
        learningSessions: 9,
        rosterCount: 14,
        hasActivitySeedAudit: true,
        syntheticRosterRatio: 1,
      }),
    );
    expect(mutated.classification).toBe("CANDIDATE_MANUAL_UAT");
    expect(mutated.cleanupPath).toBe("MANUAL_PO_REVIEW_REQUIRED");
  });

  it("melindungi kegiatan aktual / tak terklasifikasi secara fail-closed walau mengandung kata umum", () => {
    const actual = classifyActivity(
      baseProbe({
        name: "Workshop Analisis Kebijakan Sintetis Data Statistik",
        rosterCount: 30,
        syntheticRosterRatio: 0,
        syntheticNipRatio: 0,
        organizerName: "Biro Riset",
      }),
    );
    expect(actual.classification).toBe("ACTUAL_OR_UNCLASSIFIED");
    expect(actual.cleanupPath).toBe("PROTECTED_DO_NOT_DELETE");
  });

  it("kegiatan FINAL / berarsip snapshot tidak pernah diarahkan ke hapus langsung (menjaga trigger immutable)", () => {
    const finalSeed = classifyActivity(
      baseProbe({
        name: "FGD Evaluasi Program (Sintetis)",
        location: "Ruang Sintetis",
        kind: "NONPELATIHAN",
        categoryCode: "FGD",
        enabledForms: ["UMUM"],
        learningSessions: 1,
        rosterCount: 5,
        status: "FINAL",
        archiveVersionCount: 1,
        snapshotArchiveCount: 1,
        hasActivitySeedAudit: true,
        syntheticRosterRatio: 1,
      }),
    );
    expect(finalSeed.classification).toBe("VERIFIED_SEED_FIXTURE");
    expect(finalSeed.cleanupPath).toBe("BLOCKED_BY_IMMUTABLE_ARCHIVE_USE_DB_REPLACEMENT");
  });

  it("kegiatan uji coba tanpa catatan diizinkan memakai mekanisme hapus logis existing", () => {
    const trialEmpty = classifyActivity(
      baseProbe({
        name: "Uji Coba PO Lokal",
        trialMarkedAt: "2026-12-06T00:00:00.000Z",
        trialSource: "ADMIN_NO_RECORDS",
        activeAttendanceCount: 0,
        totalAttendanceCount: 0,
      }),
    );
    expect(trialEmpty.classification).toBe("VERIFIED_TRIAL_ACTIVITY");
    expect(trialEmpty.cleanupPath).toBe("LOGICAL_TOMBSTONE_EXISTING");
  });
});
