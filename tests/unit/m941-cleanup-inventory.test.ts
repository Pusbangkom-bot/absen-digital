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
  hasSeedVolumeAudit: false,
  syntheticNipRatio: 0,
  ...over,
});

describe("M9.4.1 WP-3 — Klasifikasi Multi-Sinyal Clean Deployment Dry-Run", () => {
  it("mengenali fixture M9.3 hanya bila nama DAN struktur (kind, category, forms, sessions, aux) cocok penuh", () => {
    const exact = classifyActivity(
      baseProbe({
        name: "Pelatihan Penulisan Naskah Akademik (Sintetis)",
        enabledForms: ["PENGAJAR", "PESERTA"],
        learningSessions: 2,
        auxWindows: [],
        activeAttendanceCount: 3,
        totalAttendanceCount: 3,
      }),
    );
    expect(exact.classification).toBe("VERIFIED_SEED_FIXTURE");
    expect(exact.matchedFixtureKey).toBe("t2");
    expect(exact.cleanupPath).toBe("BLOCKED_BY_ACTIVE_RECORDS_USE_DB_REPLACEMENT");

    // Nama sama tetapi struktur menyimpang → TIDAK otomatis dianggap fixture terverifikasi (wajib review PO).
    const mutated = classifyActivity(
      baseProbe({
        name: "Pelatihan Penulisan Naskah Akademik (Sintetis)",
        learningSessions: 9,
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
        kind: "NONPELATIHAN",
        categoryCode: "FGD",
        enabledForms: ["UMUM"],
        learningSessions: 1,
        status: "FINAL",
        archiveVersionCount: 1,
        snapshotArchiveCount: 1,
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
