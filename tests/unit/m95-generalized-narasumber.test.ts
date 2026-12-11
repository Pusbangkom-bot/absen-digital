/**
 * M9.5 — Unit tests untuk perubahan nomenklatur Rapat & generalisasi Narasumber ke seluruh kategori nonpelatihan:
 * - WP-1: Rapat Koordinasi → Rapat (internal code RAPAT_KOORDINASI & mapping legacy RAPAT tetap utuh)
 * - WP-2: supportsNarasumber, formTypesFor, evaluatePublish, headerTitle, narasumberActivityName (5 kategori)
 * - WP-3: Pelatihan 100% terlindungi (Pengajar tidak berubah, NARASUMBER ditolak) & EXPECTED_MIGRATIONS = 17
 */
import { describe, expect, it } from "vitest";
import {
  CATEGORIES,
  categoryFilterCodes,
  categoryLabel,
  displayCategory,
  formTitle,
  formTypesFor,
  supportsNarasumber,
} from "@/modules/activities/domain/categories";
import { evaluatePublish, type PublishSnapshot } from "@/modules/activities/domain/publish";
import { headerTitle } from "@/modules/attendance/application/context";
import {
  buildOperationalDocument,
  fgdNarasumberActivityName,
  narasumberActivityName,
  PESERTA_COLUMNS,
  type DocumentSnapshot,
} from "@/modules/documents";
import { EXPECTED_MIGRATIONS } from "@/shared/startup/expected-schema";

const NON_TRAINING_CODES = ["RAPAT_KOORDINASI", "SOSIALISASI", "FGD", "PRODUKSI_KONTEN", "LAINNYA"] as const;

function basePublishSnapshot(overrides: Partial<PublishSnapshot> = {}): PublishSnapshot {
  return {
    kind: "NONPELATIHAN",
    categoryCode: "RAPAT_KOORDINASI",
    name: "Evaluasi Program Semester II",
    organizer: { id: "org-1", active: true },
    startDate: "2026-12-15",
    endDate: "2026-12-15",
    attendanceMode: "SEKALI",
    allowOther: false,
    datesReviewed: true,
    forms: ["UMUM", "NARASUMBER"],
    participants: 4,
    speakers: 2,
    sessions: [
      {
        id: "s1",
        localDate: "2026-12-15",
        endLocalDate: "2026-12-15",
        startTime: "09:00",
        endTime: "12:00",
        startsAt: new Date("2026-12-15T02:00:00Z"),
        endsAt: new Date("2026-12-15T05:00:00Z"),
        title: null,
        titleKey: null,
      },
    ],
    sessionsWithoutTeacher: [],
    maxTolerance: { before: 0, after: 0 },
    ...overrides,
  };
}

describe("M9.5 WP-1 — Nomenklatur Rapat Koordinasi → Rapat", () => {
  it("mengubah label tampil menjadi Rapat tanpa mengubah kode internal RAPAT_KOORDINASI atau 6 kategori baku", () => {
    expect(CATEGORIES.map((c) => c.code)).toEqual([
      "PELATIHAN",
      "RAPAT_KOORDINASI",
      "SOSIALISASI",
      "FGD",
      "PRODUKSI_KONTEN",
      "LAINNYA",
    ]);
    expect(CATEGORIES.map((c) => c.name)).toEqual([
      "Pelatihan",
      "Rapat",
      "Sosialisasi",
      "Focus Group Discussion (FGD)",
      "Produksi Konten Pembelajaran",
      "Kegiatan Lainnya",
    ]);
    expect(categoryLabel("RAPAT_KOORDINASI", null)).toBe("Rapat");
    expect(categoryLabel("RAPAT", null)).toBe("Rapat");
    expect(displayCategory("RAPAT", null)).toEqual({ code: "RAPAT_KOORDINASI", name: "Rapat", form: null, legacy: true, sourceCode: "RAPAT" });
    expect(categoryFilterCodes("RAPAT_KOORDINASI")).toEqual(["RAPAT_KOORDINASI", "RAPAT"]);
    expect(categoryFilterCodes("RAPAT")).toEqual(["RAPAT_KOORDINASI", "RAPAT"]);
  });
});

describe("M9.5 WP-2 — Generalisasi Narasumber di seluruh kategori nonpelatihan", () => {
  it("supportsNarasumber & formTypesFor berlaku untuk seluruh 5 kategori nonpelatihan dan menolak Pelatihan", () => {
    expect(supportsNarasumber("NONPELATIHAN")).toBe(true);
    expect(supportsNarasumber("PELATIHAN")).toBe(false);

    for (const code of NON_TRAINING_CODES) {
      expect(formTypesFor("NONPELATIHAN", code)).toEqual(["UMUM", "NARASUMBER"]);
      expect(formTitle("NONPELATIHAN", "NARASUMBER", code)).toBe("Narasumber");
    }
    expect(formTypesFor("PELATIHAN", "PELATIHAN")).toEqual(["PESERTA", "PENGAJAR"]);
    expect(formTitle("PELATIHAN", "PENGAJAR")).toBe("Pengajar Pelatihan");
    expect(formTitle("PELATIHAN", "PESERTA")).toBe("Peserta Pelatihan");
  });

  it("evaluatePublish menerima UMUM+NARASUMBER dan UMUM-only untuk seluruh 5 kategori nonpelatihan", () => {
    for (const code of NON_TRAINING_CODES) {
      const withNs = evaluatePublish(basePublishSnapshot({ categoryCode: code, forms: ["UMUM", "NARASUMBER"], speakers: 1 }));
      expect(withNs.errors).toEqual([]);
      expect(withNs.warnings).toEqual([]);

      const noSpeakers = evaluatePublish(basePublishSnapshot({ categoryCode: code, forms: ["UMUM", "NARASUMBER"], speakers: 0 }));
      expect(noSpeakers.errors).toEqual([]);
      expect(noSpeakers.warnings.map((w) => w.code)).toContain("SPEAKER_MISSING");

      const disabledNs = evaluatePublish(basePublishSnapshot({ categoryCode: code, forms: ["UMUM"], speakers: 0 }));
      expect(disabledNs.errors).toEqual([]);
      expect(disabledNs.warnings).toEqual([]);
    }
  });

  it("evaluatePublish menolak NARASUMBER pada PELATIHAN", () => {
    const pel = evaluatePublish(basePublishSnapshot({ kind: "PELATIHAN", categoryCode: "PELATIHAN", forms: ["PESERTA", "NARASUMBER"] }));
    expect(pel.errors.map((e) => e.code)).toContain("FORMS");
  });

  it("headerTitle membedakan Peserta vs Narasumber ketika Narasumber aktif dan fallback DAFTAR HADIR saat nonaktif", () => {
    expect(headerTitle({ kind: "NONPELATIHAN", formType: "NARASUMBER", hasNarasumber: true })).toBe("DAFTAR HADIR NARASUMBER");
    expect(headerTitle({ kind: "NONPELATIHAN", formType: "UMUM", categoryCode: "RAPAT_KOORDINASI", hasNarasumber: true })).toBe("DAFTAR HADIR PESERTA");
    expect(headerTitle({ kind: "NONPELATIHAN", formType: "UMUM", categoryCode: "SOSIALISASI", hasNarasumber: true })).toBe("DAFTAR HADIR PESERTA");
    expect(headerTitle({ kind: "NONPELATIHAN", formType: "UMUM", categoryCode: "RAPAT_KOORDINASI", hasNarasumber: false })).toBe("DAFTAR HADIR");
    expect(headerTitle({ kind: "NONPELATIHAN", formType: "UMUM", categoryCode: "FGD", hasNarasumber: false })).toBe("DAFTAR HADIR");
    expect(headerTitle({ kind: "PELATIHAN", formType: "PENGAJAR" })).toBe("DAFTAR HADIR PENGAJAR");
    expect(headerTitle({ kind: "PELATIHAN", formType: "PESERTA" })).toBe("DAFTAR HADIR PESERTA");
  });

  it("narasumberActivityName membentuk nama kegiatan tanpa pengulangan kata kategori untuk 5 kategori nonpelatihan", () => {
    // Rapat
    expect(narasumberActivityName("Penyusunan Program 2027", "RAPAT_KOORDINASI")).toBe("Narasumber Rapat Penyusunan Program 2027");
    expect(narasumberActivityName("Rapat Evaluasi Kinerja", "RAPAT_KOORDINASI")).toBe("Narasumber Rapat Evaluasi Kinerja");
    expect(narasumberActivityName("Rapat Koordinasi Anggaran", "RAPAT")).toBe("Narasumber Rapat Koordinasi Anggaran");
    // Sosialisasi
    expect(narasumberActivityName("Disiplin Pegawai ASN", "SOSIALISASI")).toBe("Narasumber Sosialisasi Disiplin Pegawai ASN");
    expect(narasumberActivityName("Sosialisasi Kebijakan Baru", "SOSIALISASI")).toBe("Narasumber Sosialisasi Kebijakan Baru");
    // FGD & fallback historis M9.4.1
    expect(narasumberActivityName("Kurikulum Digital", "FGD")).toBe("Narasumber FGD Kurikulum Digital");
    expect(narasumberActivityName("FGD Kurikulum Digital", "FGD")).toBe("Narasumber FGD Kurikulum Digital");
    expect(narasumberActivityName("Focus Group Discussion Evaluasi", "FGD")).toBe("Narasumber Focus Group Discussion Evaluasi");
    expect(narasumberActivityName("Kurikulum Digital")).toBe("Narasumber FGD Kurikulum Digital");
    expect(fgdNarasumberActivityName("Kurikulum Digital")).toBe("Narasumber FGD Kurikulum Digital");
    // Produksi Konten Pembelajaran
    expect(narasumberActivityName("Video Microlearning ASN", "PRODUKSI_KONTEN")).toBe("Narasumber Produksi Konten Pembelajaran Video Microlearning ASN");
    expect(narasumberActivityName("Produksi Konten Pembelajaran AI", "PRODUKSI_KONTEN")).toBe("Narasumber Produksi Konten Pembelajaran AI");
    // Kegiatan Lainnya
    expect(narasumberActivityName("Inovasi Layanan", "LAINNYA", "Workshop")).toBe("Narasumber Workshop Inovasi Layanan");
    expect(narasumberActivityName("Workshop Inovasi Layanan", "LAINNYA", "Workshop")).toBe("Narasumber Workshop Inovasi Layanan");
    expect(narasumberActivityName("Temu Alumni", "LAINNYA", null)).toBe("Narasumber Temu Alumni");
    // Sudah berawalan Narasumber
    expect(narasumberActivityName("Narasumber Rapat Evaluasi", "RAPAT_KOORDINASI")).toBe("Narasumber Rapat Evaluasi");
  });

  it("buildOperationalDocument membentuk Daftar Hadir Narasumber Portrait & Landscape untuk seluruh 5 kategori nonpelatihan", () => {
    const cases: Array<{ code: (typeof NON_TRAINING_CODES)[number]; name: string; activityForm?: string | null; expectedName: string }> = [
      { code: "RAPAT_KOORDINASI", name: "Sinkronisasi Program Kerja", expectedName: "Narasumber Rapat Sinkronisasi Program Kerja" },
      { code: "SOSIALISASI", name: "Sosialisasi Tata Naskah Dinas", expectedName: "Narasumber Sosialisasi Tata Naskah Dinas" },
      { code: "FGD", name: "Standar Kompetensi Manajerial", expectedName: "Narasumber FGD Standar Kompetensi Manajerial" },
      { code: "PRODUKSI_KONTEN", name: "Modul Pembelajaran Digital", expectedName: "Narasumber Produksi Konten Pembelajaran Modul Pembelajaran Digital" },
      { code: "LAINNYA", name: "Penguatan Layanan Publik", activityForm: "Lokakarya", expectedName: "Narasumber Lokakarya Penguatan Layanan Publik" },
    ];
    for (const c of cases) {
      const snap: DocumentSnapshot = {
        activity: { id: "a1", name: c.name, kind: "NONPELATIHAN", categoryCode: c.code, activityForm: c.activityForm ?? null, organizer: "Pusbangkom", mode: "SEKALI" },
        kind: "NARASUMBER",
        sessions: [{ id: "s1", date: "2026-12-15", endDate: "2026-12-15", start: "09:00", end: "12:00", title: null, status: "ACTIVE" }],
        entries: [
          { id: "e1", origin: "MASTER", status: "ACTIVE", identity: { name: "Narasumber Internal", nip: "198001012005011001", position: "Widyaiswara", unit: "Pusbangkom" }, adminOrder: 1, nameOrder: 1 },
          { id: "e2", origin: "MANUAL", status: "ACTIVE", identity: { name: "Narasumber Eksternal", nip: null, position: "Pakar", unit: "Universitas Simulasi" }, adminOrder: 2, nameOrder: 2 },
        ],
        assignments: [],
        records: [
          { id: "r1", sessionId: "s1", entryId: "e1", assignmentId: null, identity: { name: "Narasumber Internal", nip: "198001012005011001", position: "Widyaiswara", unit: "Pusbangkom" }, session: { date: "2026-12-15", endDate: "2026-12-15", start: "09:00", end: "12:00", title: null }, signatureRef: "ttd/1.png" },
        ],
      };
      for (const orientation of ["portrait", "landscape"] as const) {
        const built = buildOperationalDocument(snap, orientation);
        expect(built.model.orientation).toBe(orientation);
        expect(built.model.sections).toHaveLength(1);
        const sec = built.model.sections[0]!;
        expect(sec.columns).toEqual(PESERTA_COLUMNS);
        expect(sec.identity.find((i) => i.label === "Nama Kegiatan")?.value).toBe(c.expectedName);
        expect(sec.rows).toHaveLength(2);
        expect(sec.rows[0]!.signatureRef).toBe("ttd/1.png");
        expect(sec.rows[1]!.signatureRef).toBeUndefined();
      }
    }
  });
});

describe("M9.5 WP-3 — EXPECTED_MIGRATIONS", () => {
  it("mencatat 17 migrasi dengan migrasi #17 forward-only M9.5 tanpa mengubah 16 migrasi historis", () => {
    expect(EXPECTED_MIGRATIONS).toHaveLength(17);
    expect(EXPECTED_MIGRATIONS.at(-1)).toBe("20261215090000_m95_generalize_narasumber_rapat");
    expect(EXPECTED_MIGRATIONS[14]).toBe("20261214090000_m941_narasumber_form_type");
    expect(EXPECTED_MIGRATIONS[15]).toBe("20261214090100_m941_fgd_narasumber_constraints");
  });
});
