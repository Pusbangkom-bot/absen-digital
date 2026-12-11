/** Domain M3 (kegiatan, jadwal, gerbang, publikasi, impor jadwal) — data SINTETIS. */
import { describe, expect, it } from "vitest";
import { CATEGORIES, formTypesFor, formTitle } from "@/modules/activities/domain/categories";
import { evaluateGate, timeLabel } from "@/modules/activities/domain/gate";
import { evaluatePublish, type PublishSnapshot } from "@/modules/activities/domain/publish";
import { analyzeSchedule, nonTrainingSessions, titleKey, validateSession, type ScheduleItem } from "@/modules/activities/domain/schedule";
import { excelFractionToTime, excelSerialToDate, parseDateCell, parseDateText, parseTimeCell } from "@/modules/activities/domain/schedule-import";
import { addDays, datesInRange, wibDate, wibInstant, wibTime } from "@/modules/activities/domain/time";
import { publicFormUrl, qrMatrix } from "@/modules/activities/infrastructure/qr";
import { generateFormToken } from "@/modules/activities/infrastructure/token";

describe("kategori (DEC-108)", () => {
  // M8 (DEC-190) + M9.5: enam jenis kegiatan (Rapat Koordinasi → Rapat); kategori lama dipetakan (uji m8-deletion).
  it("enam jenis kegiatan; hanya Pelatihan mode pelatihan", () => {
    expect(CATEGORIES.map((c) => c.name)).toEqual(["Pelatihan", "Rapat", "Sosialisasi", "Focus Group Discussion (FGD)", "Produksi Konten Pembelajaran", "Kegiatan Lainnya"]);
    expect(CATEGORIES.filter((c) => c.kind === "PELATIHAN").map((c) => c.code)).toEqual(["PELATIHAN"]);
  });
  it("struktur daftar hadir default: pelatihan 2 (Peserta, Pengajar), nonpelatihan 2 (UMUM, NARASUMBER); tanpa 'Pelatihan' ganda", () => {
    expect(formTypesFor("PELATIHAN")).toEqual(["PESERTA", "PENGAJAR"]);
    expect(formTypesFor("NONPELATIHAN")).toEqual(["UMUM", "NARASUMBER"]);
    expect(formTitle("PELATIHAN", "PENGAJAR")).toBe("Pengajar Pelatihan");
  });
});

describe("waktu WIB", () => {
  it("instant UTC = lokal − 7 jam, independen zona perangkat", () => {
    expect(wibInstant("2026-12-07", "08:00").toISOString()).toBe("2026-12-07T01:00:00.000Z");
    expect(wibInstant("2026-12-07", "00:30").toISOString()).toBe("2026-12-06T17:30:00.000Z");
    expect(wibDate(new Date("2026-12-06T17:30:00Z"))).toBe("2026-12-07");
    expect(wibTime(new Date("2026-12-06T17:30:00Z"))).toBe("00:30");
  });
  it("rentang tanggal inklusif lintas bulan/tahun kabisat", () => {
    expect(datesInRange("2028-02-28", "2028-03-01")).toEqual(["2028-02-28", "2028-02-29", "2028-03-01"]);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

const item = (id: string, date: string, start: string, end: string, title: string | null): ScheduleItem => ({
  id, localDate: date, endLocalDate: date, startTime: start, endTime: end, startsAt: wibInstant(date, start), endsAt: wibInstant(date, end), title, titleKey: title === null ? null : titleKey(title),
});

describe("jadwal & OD-03 (DEC-110)", () => {
  const range = { start: "2026-12-07", end: "2026-12-08" };
  it("validasi: dalam rentang, mulai < selesai, mapel wajib & ≤ 300", () => {
    expect(validateSession({ date: "2026-12-07", start: "08:00", end: "10:15", title: "  Microsoft   Word " }, range, { requireTitle: true })).toMatchObject({ ok: true, value: { title: "Microsoft Word", titleKey: "microsoft word" } });
    expect(validateSession({ date: "2026-12-09", start: "08:00", end: "10:00", title: "A" }, range, { requireTitle: true })).toMatchObject({ ok: false, errors: { date: expect.stringMatching(/rentang/) } });
    expect(validateSession({ date: "2026-12-07", start: "10:00", end: "10:00", title: "A" }, range, { requireTitle: true })).toMatchObject({ ok: false, errors: { end: expect.any(String) } });
    expect(validateSession({ date: "2026-12-07", start: "8:00", end: "10:00", title: "A" }, range, { requireTitle: true })).toMatchObject({ ok: false, errors: { start: expect.any(String) } });
    expect(validateSession({ date: "2026-12-07", start: "08:00", end: "10:00", title: "x".repeat(301) }, range, { requireTitle: true })).toMatchObject({ ok: false });
  });
  it("identik diblok; mapel sama tanggal sama slot beda = peringatan; beda tanggal/mapel = tanpa peringatan", () => {
    const a = analyzeSchedule([
      item("a", "2026-12-07", "08:00", "10:15", "Microsoft Word"),
      item("b", "2026-12-07", "10:30", "12:00", "MICROSOFT  word"),
      item("c", "2026-12-08", "08:00", "10:15", "Microsoft Word"),
      item("d", "2026-12-07", "13:00", "15:00", "Microsoft Excel"),
      item("e", "2026-12-07", "13:00", "15:00", "microsoft excel"),
    ]);
    expect(a.identical).toEqual([["d", "e"]]);
    expect(a.warnings).toContainEqual({ type: "SAME_TITLE_SAME_DAY", date: "2026-12-07", title: "Microsoft Word", sessionIds: ["a", "b"] });
    expect(a.warnings.filter((w) => w.type === "SAME_TITLE_SAME_DAY")).toHaveLength(1);
  });
  it("tumpang tindih jadwal & karena toleransi → peringatan (tidak digabung)", () => {
    const list = [item("a", "2026-12-07", "08:00", "10:00", "A"), item("b", "2026-12-07", "09:30", "11:00", "B"), item("c", "2026-12-07", "11:10", "12:00", "C")];
    expect(analyzeSchedule(list).warnings).toEqual([{ type: "OVERLAP", sessionIds: ["a", "b"], byTolerance: false }]);
    expect(analyzeSchedule(list, { before: 15, after: 0 }).warnings).toContainEqual({ type: "OVERLAP", sessionIds: ["b", "c"], byTolerance: true });
  });
  it("nonpelatihan: SEKALI satu sesi kontinu; HARIAN satu sesi per hari dengan jam per hari", () => {
    expect(nonTrainingSessions("SEKALI", { start: "2026-12-07", end: "2026-12-09" }, { start: "08:00", end: "12:00" })).toEqual([{ date: "2026-12-07", endDate: "2026-12-09", start: "08:00", end: "12:00" }]);
    const h = nonTrainingSessions("HARIAN", { start: "2026-12-07", end: "2026-12-09" }, { start: "08:00", end: "12:00" }, { "2026-12-08": { start: "13:00", end: "15:00" } });
    expect(h.map((x) => [x.date, x.start])).toEqual([["2026-12-07", "08:00"], ["2026-12-08", "13:00"], ["2026-12-09", "08:00"]]);
    const multi = validateSession({ date: "2026-12-07", endDate: "2026-12-09", start: "13:00", end: "08:00" }, { start: "2026-12-07", end: "2026-12-09" }, { requireTitle: false, allowMultiDay: true });
    expect(multi.ok).toBe(true); // lintas hari: jam selesai boleh lebih kecil
  });
});

describe("status gerbang (DEC-111) — interval [buka, tutup)", () => {
  const base = { activityStatus: "DIPUBLIKASIKAN" as const, sessionStatus: "ACTIVE" as const, startsAt: wibInstant("2026-12-07", "08:00"), endsAt: wibInstant("2026-12-07", "10:00"), formOpenBefore: 0, formCloseAfter: 0 };
  const at = (t: string) => wibInstant("2026-12-07", t);
  it("toleransi 0: tepat waktu buka aktif, tepat waktu tutup tidak aktif", () => {
    expect(evaluateGate(base, new Date(at("08:00").getTime() - 1)).state).toBe("BELUM_DIBUKA");
    expect(evaluateGate(base, at("08:00")).state).toBe("TERBUKA");
    expect(evaluateGate(base, new Date(at("10:00").getTime() - 1)).state).toBe("TERBUKA");
    expect(evaluateGate(base, at("10:00")).state).toBe("DITUTUP");
  });
  it("toleransi form & override toleransi sesi; override menang", () => {
    expect(evaluateGate({ ...base, formOpenBefore: 15 }, at("07:45")).state).toBe("TERBUKA");
    expect(evaluateGate({ ...base, formOpenBefore: 15, policy: { mode: "IKUTI_JADWAL", openBeforeMin: 0, closeAfterMin: 30 } }, at("07:45")).state).toBe("BELUM_DIBUKA");
    expect(evaluateGate({ ...base, policy: { mode: "IKUTI_JADWAL", openBeforeMin: null, closeAfterMin: 30 } }, at("10:29")).state).toBe("TERBUKA");
  });
  it("PAKSA_BUKA/PAKSA_TUTUP menetap; reopen sesi lampau ditandai", () => {
    const r = evaluateGate({ ...base, policy: { mode: "PAKSA_BUKA", openBeforeMin: null, closeAfterMin: null } }, at("15:00"));
    expect(r).toMatchObject({ state: "TERBUKA", manual: true, reopenedPast: true });
    expect(evaluateGate({ ...base, policy: { mode: "PAKSA_TUTUP", openBeforeMin: null, closeAfterMin: null } }, at("09:00"))).toMatchObject({ state: "DITUTUP", manual: true });
  });
  it("draf, sesi dibatalkan, final tidak pernah terbuka walau override tersimpan", () => {
    const force = { mode: "PAKSA_BUKA" as const, openBeforeMin: null, closeAfterMin: null };
    expect(evaluateGate({ ...base, activityStatus: "DRAF", policy: force }, at("09:00")).state).toBe("TIDAK_AKTIF");
    expect(evaluateGate({ ...base, sessionStatus: "CANCELLED", policy: force }, at("09:00")).state).toBe("DIBATALKAN");
    expect(evaluateGate({ ...base, activityStatus: "FINAL", policy: force }, at("09:00")).state).toBe("FINAL");
  });
  it("label waktu turunan", () => {
    expect(timeLabel({ start: "2026-12-07", end: "2026-12-08" }, "2026-12-06")).toBe("TERJADWAL");
    expect(timeLabel({ start: "2026-12-07", end: "2026-12-08" }, "2026-12-08")).toBe("BERLANGSUNG");
    expect(timeLabel({ start: "2026-12-07", end: "2026-12-08" }, "2026-12-09")).toBe("SELESAI");
  });
});

describe("gate publikasi (DEC-112)", () => {
  const s1 = item("s1", "2026-12-07", "08:00", "10:00", "A");
  const base: PublishSnapshot = { kind: "PELATIHAN", name: "Pelatihan Uji", organizer: { id: "o", active: true }, startDate: "2026-12-07", endDate: "2026-12-08", attendanceMode: null, allowOther: false, datesReviewed: true, forms: ["PESERTA", "PENGAJAR"], sessions: [s1], participants: 1, sessionsWithoutTeacher: [], maxTolerance: { before: 0, after: 0 } };
  it("lengkap → tanpa galat/peringatan", () => {
    expect(evaluatePublish(base)).toMatchObject({ errors: [], warnings: [] });
  });
  it("galat memblok: nama, penyelenggara nonaktif, tanggal, peserta, sesi, tanggal belum ditinjau, struktur form", () => {
    const codes = (s: Partial<PublishSnapshot>) => evaluatePublish({ ...base, ...s }).errors.map((e) => e.code);
    expect(codes({ name: " " })).toContain("NAME");
    expect(codes({ organizer: { id: "o", active: false } })).toContain("ORGANIZER_INACTIVE");
    expect(codes({ startDate: null })).toContain("DATES");
    expect(codes({ participants: 0 })).toContain("PARTICIPANTS");
    expect(codes({ sessions: [] })).toContain("SESSIONS");
    expect(codes({ datesReviewed: false })).toContain("DATES_REVIEW");
    expect(codes({ forms: ["PESERTA"] })).toContain("FORMS");
    expect(codes({ sessions: [item("x", "2026-12-09", "08:00", "09:00", "A")] })).toContain("SESSION_RANGE");
  });
  it("pengajar kosong = peringatan; ackKey berubah bila peringatan berubah", () => {
    const a = evaluatePublish({ ...base, sessionsWithoutTeacher: ["s1"] });
    expect(a.errors).toEqual([]);
    expect(a.warnings.map((w) => w.code)).toEqual(["TEACHER_MISSING"]);
    const b = evaluatePublish({ ...base, sessionsWithoutTeacher: ["s1"], sessions: [s1, item("s2", "2026-12-07", "10:30", "12:00", "a")] });
    expect(b.ackKey).not.toBe(a.ackKey);
  });
  it("nonpelatihan: peserta kosong boleh bila Lainnya aktif (peringatan), selain itu galat; mode wajib", () => {
    const nt = { ...base, kind: "NONPELATIHAN" as const, forms: ["UMUM" as const], attendanceMode: "SEKALI" as const, participants: 0, sessions: [{ ...s1, title: null, titleKey: null }] };
    expect(evaluatePublish({ ...nt, allowOther: true }).errors).toEqual([]);
    expect(evaluatePublish({ ...nt, allowOther: true }).warnings.map((w) => w.code)).toContain("EMPTY_ROSTER_OTHER");
    expect(evaluatePublish({ ...nt, allowOther: false }).errors.map((e) => e.code)).toContain("PARTICIPANTS");
    expect(evaluatePublish({ ...nt, allowOther: true, attendanceMode: null }).errors.map((e) => e.code)).toContain("MODE");
    expect(evaluatePublish({ ...nt, allowOther: true }).warnings.map((w) => w.code)).toContain("SEKALI_MULTIDAY");
  });
});

describe("impor jadwal: tanggal & jam (TD-M3-02)", () => {
  it("serial 1900 (termasuk anomali 60) & 1904", () => {
    expect(excelSerialToDate(45000, false)).toEqual({ ok: true, value: "2023-03-15" });
    expect(excelSerialToDate(46363, false)).toEqual({ ok: true, value: "2026-12-07" });
    expect(excelSerialToDate(59, false)).toEqual({ ok: true, value: "1900-02-28" });
    expect(excelSerialToDate(61, false)).toEqual({ ok: true, value: "1900-03-01" });
    expect(excelSerialToDate(60, false)).toMatchObject({ ok: false });
    expect(excelSerialToDate(46363 - 1462, true)).toEqual({ ok: true, value: "2026-12-07" });
    expect(excelSerialToDate(46363.75, false)).toEqual({ ok: true, value: "2026-12-07" });
  });
  it("teks ISO & Indonesia diterima; garis miring ambigu ditolak; tanggal mustahil ditolak", () => {
    expect(parseDateText("2026-12-07")).toEqual({ ok: true, value: "2026-12-07" });
    expect(parseDateText("7 Desember 2026")).toEqual({ ok: true, value: "2026-12-07" });
    expect(parseDateText("Senin, 7 Desember 2026")).toEqual({ ok: true, value: "2026-12-07" });
    expect(parseDateText("07 des 2026")).toEqual({ ok: true, value: "2026-12-07" });
    expect(parseDateText("07/12/2026")).toMatchObject({ ok: false, reason: expect.stringMatching(/ambigu/) });
    expect(parseDateText("2026-02-30")).toMatchObject({ ok: false });
    expect(parseDateText("31 Februari 2026")).toMatchObject({ ok: false });
  });
  it("sel tanggal: rumus ditolak, angka kecil bukan tanggal ditolak", () => {
    expect(parseDateCell({ kind: "date", raw: "46363", formula: true }, false)).toMatchObject({ ok: false, reason: expect.stringMatching(/rumus/) });
    expect(parseDateCell({ kind: "number", raw: "12", formula: false }, false)).toMatchObject({ ok: false });
    expect(parseDateCell({ kind: "date", raw: "46363", formula: false }, false)).toEqual({ ok: true, value: "2026-12-07" });
  });
  it("jam: pecahan hari & teks HH:mm/HH.mm; 24:00 & format salah ditolak", () => {
    expect(excelFractionToTime(0.3333333333)).toEqual({ ok: true, value: "08:00" });
    expect(excelFractionToTime(0.4270833333)).toEqual({ ok: true, value: "10:15" });
    expect(excelFractionToTime(0.99999)).toMatchObject({ ok: false });
    expect(parseTimeCell({ kind: "string", raw: "8.30", formula: false }, "Waktu Mulai")).toEqual({ ok: true, value: "08:30" });
    expect(parseTimeCell({ kind: "string", raw: "25:00", formula: false }, "Waktu Mulai")).toMatchObject({ ok: false });
    expect(parseTimeCell({ kind: "string", raw: "pagi", formula: false }, "Waktu Mulai")).toMatchObject({ ok: false });
  });
});

describe("token & QR (DEC-118)", () => {
  it("token 256 bit base64url, unik", () => {
    const set = new Set(Array.from({ length: 2000 }, () => generateFormToken()));
    expect(set.size).toBe(2000);
    for (const t of [...set].slice(0, 20)) expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
  it("URL rencana /h/{token} dari base URL; matriks QR deterministik", () => {
    const t = generateFormToken();
    const url = publicFormUrl("http://localhost:3100/abc", t);
    expect(url).toBe(`http://localhost:3100/h/${t}`);
    const m = qrMatrix(url);
    expect(m.dark).toHaveLength(m.size * m.size);
    expect(qrMatrix(url)).toEqual(m);
    expect(m.size).toBeGreaterThanOrEqual(25);
    expect(() => publicFormUrl("javascript:alert(1)", t)).toThrow();
  });
});
