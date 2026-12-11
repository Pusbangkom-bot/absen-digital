/**
 * M9.4.1 — Unit tests untuk domain FGD Narasumber:
 * - Penamaan kegiatan dokumen Narasumber FGD (tanpa duplikasi "FGD")
 * - Struktur form kategori FGD vs non-FGD vs Pelatihan
 * - Validasi publikasi FGD (peringatan non-blocking bila narasumber 0)
 * - Pembentukan DocumentModel Daftar Hadir Narasumber FGD (tanpa kolom Waktu Mengajar, SEKALI/HARIAN, anti-LAINNYA)
 */
import { describe, expect, it } from "vitest";
import { formTitle, formTypesFor } from "@/modules/activities/domain/categories";
import { evaluatePublish, type PublishSnapshot } from "@/modules/activities/domain/publish";
import {
  buildOperationalDocument,
  DocumentBuildError,
  fgdNarasumberActivityName,
  PESERTA_COLUMNS,
  type DocumentSnapshot,
} from "@/modules/documents";

function baseFgdPublishSnapshot(overrides: Partial<PublishSnapshot> = {}): PublishSnapshot {
  return {
    kind: "NONPELATIHAN",
    categoryCode: "FGD",
    name: "FGD Penyusunan Standar Kompetensi",
    organizer: { id: "org-1", active: true },
    startDate: "2026-12-10",
    endDate: "2026-12-10",
    attendanceMode: "SEKALI",
    allowOther: false,
    datesReviewed: true,
    forms: ["UMUM", "NARASUMBER"],
    participants: 5,
    speakers: 2,
    sessions: [{ id: "s1", localDate: "2026-12-10", endLocalDate: "2026-12-10", startTime: "09:00", endTime: "12:00", startsAt: new Date("2026-12-10T02:00:00Z"), endsAt: new Date("2026-12-10T05:00:00Z"), title: null, titleKey: null }],
    sessionsWithoutTeacher: [],
    maxTolerance: { before: 0, after: 0 },
    ...overrides,
  };
}

describe("M9.4.1 — fgdNarasumberActivityName", () => {
  it("menambahkan prefix Narasumber FGD tanpa duplikasi kata FGD", () => {
    expect(fgdNarasumberActivityName("Penyusunan Kurikulum Pelatihan")).toBe("Narasumber FGD Penyusunan Kurikulum Pelatihan");
    expect(fgdNarasumberActivityName("FGD Penyusunan Kurikulum Pelatihan")).toBe("Narasumber FGD Penyusunan Kurikulum Pelatihan");
    expect(fgdNarasumberActivityName("fgd   Evaluasi   Program  2026")).toBe("Narasumber fgd Evaluasi Program 2026");
    expect(fgdNarasumberActivityName("Focus Group Discussion (FGD) Transformasi Digital")).toBe("Narasumber Focus Group Discussion (FGD) Transformasi Digital");
    expect(fgdNarasumberActivityName("Narasumber FGD Tata Kelola")).toBe("Narasumber FGD Tata Kelola");
  });
});

describe("M9.4.1 / M9.5 — formTypesFor & formTitle", () => {
  it("seluruh kategori nonpelatihan memiliki default UMUM & NARASUMBER; Pelatihan tetap PESERTA & PENGAJAR", () => {
    expect(formTypesFor("NONPELATIHAN", "FGD")).toEqual(["UMUM", "NARASUMBER"]);
    expect(formTypesFor("NONPELATIHAN", "RAPAT_KOORDINASI")).toEqual(["UMUM", "NARASUMBER"]);
    expect(formTypesFor("NONPELATIHAN", "SOSIALISASI")).toEqual(["UMUM", "NARASUMBER"]);
    expect(formTypesFor("NONPELATIHAN", "PRODUKSI_KONTEN")).toEqual(["UMUM", "NARASUMBER"]);
    expect(formTypesFor("NONPELATIHAN", "LAINNYA")).toEqual(["UMUM", "NARASUMBER"]);
    expect(formTypesFor("NONPELATIHAN")).toEqual(["UMUM", "NARASUMBER"]);
    expect(formTypesFor("PELATIHAN", "PELATIHAN")).toEqual(["PESERTA", "PENGAJAR"]);
  });

  it("label daftar hadir konsisten membedakan Narasumber nonpelatihan vs Pengajar Pelatihan", () => {
    expect(formTitle("NONPELATIHAN", "NARASUMBER", "FGD")).toBe("Narasumber");
    expect(formTitle("NONPELATIHAN", "NARASUMBER", "RAPAT_KOORDINASI")).toBe("Narasumber");
    expect(formTitle("NONPELATIHAN", "UMUM", "RAPAT_KOORDINASI")).toBe("Daftar Hadir Kegiatan");
    expect(formTitle("PELATIHAN", "PENGAJAR")).toBe("Pengajar Pelatihan");
  });
});

describe("M9.4.1 / M9.5 — evaluatePublish Narasumber", () => {
  it("lolos tanpa galat/peringatan saat FGD memiliki peserta & narasumber", () => {
    const res = evaluatePublish(baseFgdPublishSnapshot());
    expect(res.errors).toEqual([]);
    expect(res.warnings).toEqual([]);
  });

  it("memberikan peringatan non-blocking SPEAKER_MISSING saat daftar hadir Narasumber aktif dengan 0 narasumber", () => {
    const res = evaluatePublish(baseFgdPublishSnapshot({ speakers: 0 }));
    expect(res.errors).toEqual([]);
    expect(res.warnings.map((w) => w.code)).toContain("SPEAKER_MISSING");
  });

  it("tidak memberi peringatan SPEAKER_MISSING saat daftar hadir Narasumber dinonaktifkan", () => {
    const res = evaluatePublish(baseFgdPublishSnapshot({ forms: ["UMUM"], speakers: 0 }));
    expect(res.errors).toEqual([]);
    expect(res.warnings).toEqual([]);
  });

  it("menerima form NARASUMBER pada seluruh kategori nonpelatihan dan menolaknya pada PELATIHAN", () => {
    const rapat = evaluatePublish(baseFgdPublishSnapshot({ categoryCode: "RAPAT_KOORDINASI", forms: ["UMUM", "NARASUMBER"] }));
    expect(rapat.errors).toEqual([]);
    const pelatihan = evaluatePublish(baseFgdPublishSnapshot({ kind: "PELATIHAN", categoryCode: "PELATIHAN", forms: ["PESERTA", "NARASUMBER"] }));
    expect(pelatihan.errors.map((e) => e.code)).toContain("FORMS");
  });
});

describe("M9.4.1 — buildOperationalDocument untuk NARASUMBER FGD", () => {
  function sampleDocSnapshot(mode: "SEKALI" | "HARIAN" = "SEKALI"): DocumentSnapshot {
    const sessions =
      mode === "HARIAN"
        ? [
            { id: "s1", date: "2026-12-10", endDate: "2026-12-10", start: "09:00", end: "12:00", title: null, status: "ACTIVE" as const },
            { id: "s2", date: "2026-12-11", endDate: "2026-12-11", start: "09:00", end: "12:00", title: null, status: "ACTIVE" as const },
          ]
        : [{ id: "s1", date: "2026-12-10", endDate: "2026-12-10", start: "09:00", end: "12:00", title: null, status: "ACTIVE" as const }];
    return {
      activity: { id: "a1", name: "FGD Penguatan Kapasitas ASN", kind: "NONPELATIHAN", organizer: "Pusbangkom", mode },
      kind: "NARASUMBER",
      sessions,
      entries: [
        {
          id: "e1",
          origin: "MASTER",
          status: "ACTIVE",
          identity: { name: "Dr. Narasumber Internal Sintetis", nip: "198001012005011001", position: "Widyaiswara Ahli Madya", unit: "Pusbangkom" },
          adminOrder: 1,
          nameOrder: 1,
        },
        {
          id: "e2",
          origin: "MANUAL",
          status: "ACTIVE",
          identity: { name: "Prof. Narasumber Eksternal Sintetis", nip: null, position: "Guru Besar", unit: "Universitas Sintetis" },
          adminOrder: 2,
          nameOrder: 2,
        },
      ],
      assignments: [],
      records: [
        {
          id: "r1",
          sessionId: "s1",
          entryId: "e1",
          assignmentId: null,
          identity: { name: "Dr. Narasumber Internal Sintetis", nip: "198001012005011001", position: "Widyaiswara Ahli Madya", unit: "Pusbangkom" },
          session: { date: "2026-12-10", endDate: "2026-12-10", start: "09:00", end: "12:00", title: null },
          signatureRef: "ttd/1.png",
        },
      ],
    };
  }

  it("membentuk dokumen Daftar Hadir Narasumber FGD dengan kolom resmi tanpa Waktu Mengajar & Mata Pelatihan", () => {
    const built = buildOperationalDocument(sampleDocSnapshot("SEKALI"), "portrait");
    expect(built.model.variant).toBe("NARASUMBER_FGD");
    expect(built.model.sections).toHaveLength(1);
    const sec = built.model.sections[0]!;
    expect(sec.columns).toEqual(PESERTA_COLUMNS);
    expect(sec.columns.some((c) => c.key === "waktu" || c.key === "mapel")).toBe(false);
    expect(sec.identity.find((i) => i.label === "Nama Kegiatan")?.value).toBe("Narasumber FGD Penguatan Kapasitas ASN");
    expect(sec.identity.find((i) => i.label === "Penyelenggara")?.value).toBe("Pusbangkom");
    expect(sec.identity.find((i) => i.label === "Waktu")?.value).toBe("09:00 - 12:00");
    expect(sec.rows).toHaveLength(2);
    expect(sec.rows[0]!.signatureRef).toBe("ttd/1.png");
    expect(sec.rows[1]!.cells.nip).toBe("-");
    expect(sec.rows[1]!.signatureRef).toBeUndefined();
    expect(built.rows).toBe(2);
    expect(built.signatures).toBe(1);
  });

  it("mendukung mode HARIAN multi-hari untuk Narasumber FGD", () => {
    const built = buildOperationalDocument(sampleDocSnapshot("HARIAN"), "landscape");
    expect(built.model.sections).toHaveLength(2);
    expect(built.rows).toBe(4);
    expect(built.signatures).toBe(1);
  });

  it("menolak catatan origin LAINNYA pada daftar hadir NARASUMBER", () => {
    const snap = sampleDocSnapshot("SEKALI");
    snap.entries.push({
      id: "e-other",
      origin: "LAINNYA",
      status: "ACTIVE",
      identity: { name: "Tamu Tak Terdaftar", nip: null, position: "Tamu", unit: "Instansi Luar" },
      adminOrder: 3,
      nameOrder: 3,
    });
    snap.records.push({
      id: "r-other",
      sessionId: "s1",
      entryId: "e-other",
      assignmentId: null,
      identity: { name: "Tamu Tak Terdaftar", nip: null, position: "Tamu", unit: "Instansi Luar" },
      session: { date: "2026-12-10", endDate: "2026-12-10", start: "09:00", end: "12:00", title: null },
      signatureRef: "ttd/2.png",
    });
    expect(() => buildOperationalDocument(snap, "portrait")).toThrow(DocumentBuildError);
  });
});
