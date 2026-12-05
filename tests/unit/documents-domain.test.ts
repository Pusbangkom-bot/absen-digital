import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  PENGAJAR_COLUMNS,
  PESERTA_COLUMNS,
  birthDateFromNip,
  buildNonpelatihan,
  buildPengajarPelatihan,
  buildPesertaPelatihan,
  rankScore,
  sortParticipants,
  trainingActivityName,
  type PersonSnapshot,
  type TrainingSource,
} from "@/modules/documents";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe("prefix Nama Kegiatan (DEC-046/048, docs/07 §5.1)", () => {
  it.each([
    ["Pelatihan Microsoft Office Lanjutan", "Peserta Pelatihan Microsoft Office Lanjutan", "Pengajar Pelatihan Microsoft Office Lanjutan"],
    ["Microsoft Office Lanjutan", "Peserta Pelatihan Microsoft Office Lanjutan", "Pengajar Pelatihan Microsoft Office Lanjutan"],
    ["PELATIHAN Analis Kebijakan", "Peserta PELATIHAN Analis Kebijakan", "Pengajar PELATIHAN Analis Kebijakan"],
    ["Pelatihanku", "Peserta Pelatihan Pelatihanku", "Pengajar Pelatihan Pelatihanku"],
    ["  Pelatihan   Spasi  Ganda ", "Peserta Pelatihan Spasi Ganda", "Pengajar Pelatihan Spasi Ganda"],
  ])("%s", (stored, peserta, pengajar) => {
    expect(trainingActivityName("Peserta", stored)).toBe(peserta);
    expect(trainingActivityName("Pengajar", stored)).toBe(pengajar);
    expect(trainingActivityName("Peserta", stored)).not.toMatch(/bPelatihans+Pelatihanb/i);
  });
});

describe("pengurutan peserta (DEC-047)", () => {
  const p = (id: string, extra: Partial<PersonSnapshot>): PersonSnapshot => ({ id, name: id, nip: null, position: "-", unit: "-", ...extra });

  it("Eselon I→IV → golongan → usia (NIP) → tanpa tanggal lahir → nama → id", () => {
    const list = [
      p("staf-muda", { rankGrade: "III/a", nip: "199501012099011001" }),
      p("es4", { positionLevel: "ESELON_IV", rankGrade: "III/d" }),
      p("staf-tua", { rankGrade: "III/a", nip: "197001012099011001" }),
      p("es2", { positionLevel: "ESELON_II", rankGrade: "IV/c" }),
      p("staf-golongan-tinggi", { rankGrade: "IV/a" }),
      p("tanpa-nip", { rankGrade: "III/a", name: "Aaa" }),
      p("tanpa-golongan", {}),
      p("es1", { positionLevel: "ESELON_I" }),
      p("es3", { positionLevel: "ESELON_III" }),
    ];
    expect(sortParticipants(list).map((x) => x.id)).toEqual([
      "es1",
      "es2",
      "es3",
      "es4",
      "staf-golongan-tinggi",
      "staf-tua",
      "staf-muda",
      "tanpa-nip",
      "tanpa-golongan",
    ]);
  });

  it("nama sama → penentu stabil id", () => {
    const list = [p("b", { name: "Sama" }), p("a", { name: "Sama" })];
    expect(sortParticipants(list).map((x) => x.id)).toEqual(["a", "b"]);
  });

  it("golongan & tanggal lahir dari NIP", () => {
    expect(rankScore("IV/e")).toBe(45);
    expect(rankScore("I/a")).toBe(11);
    expect(rankScore("V/a")).toBe(-1);
    expect(birthDateFromNip("197001012099011001")).toBe(Date.UTC(1970, 0, 1));
    expect(birthDateFromNip("999999999999999999")).toBeNull(); // nipTextTest: tanggal lahir tidak valid
    expect(birthDateFromNip("19700101")).toBeNull();
    expect(birthDateFromNip(null)).toBeNull();
  });
});

/**
 * Paritas dengan `sortPegawai` Formulirku (dibaca read-only, OD-17): oracle di bawah
 * merekonstruksi aturan lama (jenjang dari teks jabatan, golongan dari teks, lahir dari NIP)
 * dan dibandingkan dengan komparator baru yang memakai field terstruktur.
 */
describe("paritas dengan sortPegawai Formulirku", () => {
  const ESELON: Array<[number, RegExp]> = [
    [1, /^(direktur jenderal|sekretaris jenderal|deputi)\b/],
    [2, /^(kepala biro|kepala pusat|direktur)\b/],
    [3, /^(kepala bidang|kepala bagian)\b/],
    [4, /^kepala sub ?bagian\b/],
  ];
  function oracle(list: Array<{ id: string; nama: string; nip: string; jabatan: string }>) {
    // Seperti normalisasiJabatan(): buang awalan golongan "III/b - " sebelum mencocokkan jenjang.
    const norm = (j: string) => j.replace(/^\s*(?:IV|III|II|I)\s*\/\s*[a-e]\s*[-–—:]?\s*/i, "").trim().toLowerCase();
    const tier = (j: string) => ESELON.find(([, re]) => re.test(norm(j)))?.[0] ?? 5;
    const gol = (j: string) => {
      const m = /(IV|III|II|I)\s*\/\s*([a-e])/i.exec(j);
      return m ? ({ IV: 4, III: 3, II: 2, I: 1 } as Record<string, number>)[m[1]!.toUpperCase()]! * 10 + (m[2]!.charCodeAt(0) - 96) : -1;
    };
    const lahir = (nip: string) => birthDateFromNip(nip);
    return list
      .map((item, idx) => ({ item, idx, t: tier(item.jabatan), g: gol(item.jabatan), l: lahir(item.nip) }))
      .sort((a, b) => {
        if (a.t !== b.t) return a.t - b.t;
        if (a.g !== b.g) return b.g - a.g;
        if (a.l !== b.l) {
          if (a.l === null) return 1;
          if (b.l === null) return -1;
          return a.l - b.l;
        }
        const n = a.item.nama.localeCompare(b.item.nama, "id", { sensitivity: "base" });
        return n !== 0 ? n : a.idx - b.idx;
      })
      .map((k) => k.item.id);
  }

  it("urutan identik pada 200 data sintetis acak deterministik", () => {
    const jabatan = [
      ["Kepala Pusat Data", "ESELON_II"],
      ["Kepala Bidang Teknis", "ESELON_III"],
      ["Kepala Subbagian Umum", "ESELON_IV"],
      ["Sekretaris Jenderal", "ESELON_I"],
      ["Analis Kebijakan", null],
      ["Pranata Komputer", null],
    ] as const;
    const grades = ["IV/c", "IV/a", "III/d", "III/b", "II/c", null] as const;
    let seed = 42;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    const rows = Array.from({ length: 200 }, (_, i) => {
      const [title, level] = jabatan[rnd(jabatan.length)]!;
      const grade = grades[rnd(grades.length)]!;
      const y = 1965 + rnd(35);
      const nip = rnd(7) === 0 ? "" : `${y}${String(1 + rnd(12)).padStart(2, "0")}${String(1 + rnd(28)).padStart(2, "0")}2099011${String(rnd(1000)).padStart(3, "0")}`;
      const id = `id-${String(i).padStart(3, "0")}`;
      return { id, nama: `Nama ${rnd(40)}`, nip, jabatan: grade ? `${grade} - ${title}` : title, level, grade };
    });
    const expected = oracle(rows);
    const actual = sortParticipants(
      rows.map((r) => ({ id: r.id, name: r.nama, nip: r.nip || null, positionLevel: r.level, rankGrade: r.grade, position: r.jabatan, unit: "-" })),
    ).map((x) => x.id);
    expect(actual).toEqual(expected);
  });
});

describe("pembangun DocumentModel", () => {
  const fixture = JSON.parse(
    readFileSync(path.join(process.cwd(), "assets", "fixtures", "attendance-scenarios.json"), "utf8"),
  ) as {
    activity: { name: string };
    members: Array<{ id: string; name: string; nip: string | null; job: string; unit: string }>;
    sessions: Array<{ id: string; date: string; start: string; end: string; mapel: string; teachers: string[] }>;
    expectedPdfGroups: { participant: string[]; teacher: Array<{ date: string; rows: Array<[string, string]> }> };
  };
  const person = (m: (typeof fixture.members)[number]): PersonSnapshot => ({ id: m.id, name: m.name, nip: m.nip, position: m.job, unit: m.unit });
  const src: TrainingSource = {
    activityName: fixture.activity.name,
    organizer: "Unit Uji",
    sessions: fixture.sessions.map((s) => ({ id: s.id, date: s.date, start: s.start, end: s.end, title: s.mapel })),
    participants: fixture.members.filter((m) => m.id.startsWith("p")).map(person),
    teachers: fixture.members.filter((m) => m.id.startsWith("g")).map(person),
    assignments: fixture.sessions.flatMap((s) => s.teachers.map((t, i) => ({ sessionId: s.id, teacherId: t, position: i + 1 }))),
    participantRecords: [{ sessionId: "s1", personId: "p1", signaturePng: PNG }],
    teacherRecords: [{ sessionId: "s2", personId: "g2", signaturePng: PNG }],
  };

  it("peserta: satu bagian per sesi, urutan sesuai expectedPdfGroups", () => {
    const m = buildPesertaPelatihan(src, "portrait");
    expect(m.sections.map((s) => s.key)).toEqual(fixture.expectedPdfGroups.participant);
    expect(m.sections[0]!.identity.map((r) => r.label)).toEqual(["Nama Kegiatan", "Penyelenggara", "Hari & Tanggal", "Waktu", "Mata Pelatihan"]);
    expect(m.sections[0]!.identity[0]!.value).toBe("Peserta Pelatihan Microsoft Office Lanjutan");
    expect(m.sections[0]!.identity[2]!.value).toBe("Senin, 7 Desember 2026");
    expect(m.sections[0]!.identity[3]!.value).toBe("08:00 - 10:15");
    expect(m.sections[0]!.columns.map((c) => c.header)).toEqual(["No.", "Nama", "NIP", "Jabatan", "Unit Kerja / Instansi", "Tanda Tangan"]);
    // Nama sama (p1/p2) tetap dua baris berbeda; NIP null tercetak "-".
    expect(m.sections[0]!.rows).toHaveLength(2);
    expect(m.sections[0]!.rows.every((r) => r.cells.nip === "-")).toBe(true);
    // TTD hanya untuk catatan yang ada (tanpa TTD sintetis).
    expect(m.sections[0]!.rows.filter((r) => r.signaturePng)).toHaveLength(1);
    expect(m.sections[1]!.rows.filter((r) => r.signaturePng)).toHaveLength(0);
  });

  it("pengajar: satu bagian per hari, satu baris per penugasan, urut jadwal", () => {
    const m = buildPengajarPelatihan(src, "portrait");
    const grouped = m.sections.map((s) => ({ date: s.key, rows: s.rows.map((r) => [r.cells.mapel, r.cells.nama]) }));
    const nameOf = (id: string) => fixture.members.find((x) => x.id === id)!.name;
    const mapelOf = (id: string) => fixture.sessions.find((x) => x.id === id)!.mapel;
    expect(grouped).toEqual(
      fixture.expectedPdfGroups.teacher.map((g) => ({ date: g.date, rows: g.rows.map(([s, t]) => [mapelOf(s), nameOf(t)]) })),
    );
    expect(m.sections[0]!.identity.map((r) => r.label)).toEqual(["Nama Kegiatan", "Penyelenggara", "Hari & Tanggal"]);
    expect(m.sections[0]!.columns.map((c) => c.header)).toEqual([
      "No.",
      "Nama",
      "NIP",
      "Jabatan",
      "Unit Kerja / Instansi",
      "Mata Pelatihan",
      "Waktu Mengajar",
      "Tanda Tangan",
    ]);
    expect(m.sections[0]!.rows[2]!.signaturePng).toBeDefined(); // (s2, g2)
  });

  it("lebar kolom berjumlah 100% dan NIP nowrap", () => {
    for (const cols of [PESERTA_COLUMNS, PENGAJAR_COLUMNS]) {
      expect(cols.reduce((n, c) => n + c.widthPct, 0)).toBe(100);
      expect(cols.find((c) => c.key === "nip")!.nowrap).toBe(true);
    }
  });

  it("nonpelatihan HARIAN: peserta tambahan hanya pada hari mengisi, tabel yang sama", () => {
    const roster = [{ id: "r1", name: "Roster Satu", nip: null, position: "-", unit: "-" }];
    const others = [{ id: "o1", name: "Tamu Satu", nip: null, position: "-", unit: "Instansi" }];
    const m = buildNonpelatihan(
      {
        activityName: "Rapat Uji",
        organizer: "Unit Uji",
        mode: "HARIAN",
        sessions: [
          { id: "h1", date: "2026-12-09", start: "09:00", end: "12:00" },
          { id: "h2", date: "2026-12-10", start: "09:00", end: "12:00" },
        ],
        roster,
        others,
        records: [{ sessionId: "h2", personId: "o1", signaturePng: PNG }],
      },
      "landscape",
    );
    expect(m.sections.map((s) => s.rows.map((r) => r.cells.nama))).toEqual([["Roster Satu"], ["Roster Satu", "Tamu Satu"]]);
    expect(m.sections[0]!.identity.map((r) => r.label)).toEqual(["Nama Kegiatan", "Penyelenggara", "Hari & Tanggal", "Waktu"]);
    expect(m.sections[0]!.identity[0]!.value).toBe("Rapat Uji");
  });

  it("nonpelatihan SEKALI wajib tepat satu sesi", () => {
    expect(() =>
      buildNonpelatihan(
        { activityName: "X", organizer: "Y", mode: "SEKALI", sessions: [], roster: [], others: [], records: [] },
        "portrait",
      ),
    ).toThrow();
  });
});
