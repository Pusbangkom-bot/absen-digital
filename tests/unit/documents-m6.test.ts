/**
 * Unit M6 — aset kop baseline, pembangun dokumen operasional (fungsi murni), dan template operasional.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildOperationalDocument, DocumentBuildError, hariTanggalRentang, type DocumentSnapshot } from "@/modules/documents";
import { KOP_BASELINE, KopAssetError, prepareKop } from "@/modules/documents/infrastructure/assets";
import { renderDocumentHtml } from "@/modules/documents/infrastructure/html-template";
import { decodePng } from "@/shared/image/png";

const LIM = { maxBytes: 4e6, maxWidth: 4096, maxHeight: 4096 };

describe("kop baseline (assets/kop-surat.png)", () => {
  const src = new Uint8Array(readFileSync("assets/kop-surat.png"));
  it("berkas sumber sesuai baseline; pita crop byte-identik dengan crop historis enam sampel; tanpa skala ulang", () => {
    const k = prepareKop(src);
    expect(k.sourceSha256).toBe(KOP_BASELINE.sha256);
    expect([k.width, k.height]).toEqual([2169, 318]);
    expect(k.sha256).toBe(createHash("sha256").update(readFileSync("assets/branding/source-formulirku/kop-surat-cropped.png")).digest("hex"));
    const full = decodePng(src, LIM);
    const band = decodePng(k.bytes, LIM);
    // Piksel pita = baris 218–535 sumber (tanpa resampling).
    for (const y of [0, 10, 159, 317]) {
      for (const x of [0, 54, 1000, 2114, 2168]) {
        const a = ((218 + y) * full.width + x) * 4;
        const b = (y * band.width + x) * 4;
        expect([band.rgba[b], band.rgba[b + 1], band.rgba[b + 2]]).toEqual([full.rgba[a], full.rgba[a + 1], full.rgba[a + 2]]);
      }
    }
  });
  it("fail-closed bila berkas kop berubah", () => {
    const t = new Uint8Array(src);
    t[t.length - 20] = t[t.length - 20]! ^ 0xff;
    expect(() => prepareKop(t)).toThrow(KopAssetError);
  });
});

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
function snap(over: Partial<DocumentSnapshot> = {}): DocumentSnapshot {
  return {
    activity: { id: id(1), name: "Pelatihan Uji", kind: "PELATIHAN", organizer: "Unit Sintetis", mode: null },
    kind: "PESERTA",
    sessions: [
      { id: id(11), date: "2026-12-08", endDate: "2026-12-08", start: "08:00", end: "09:00", title: "B", status: "ACTIVE" },
      { id: id(10), date: "2026-12-07", endDate: "2026-12-07", start: "08:00", end: "09:00", title: "A", status: "ACTIVE" },
      { id: id(12), date: "2026-12-07", endDate: "2026-12-07", start: "10:00", end: "11:00", title: "C", status: "CANCELLED" },
    ],
    entries: [
      { id: id(21), origin: "MANUAL", status: "ACTIVE", identity: { name: "Kedua", nip: null, position: "J", unit: "U" }, adminOrder: 2, nameOrder: 1 },
      { id: id(20), origin: "MASTER", status: "ACTIVE", identity: { name: "Pertama", nip: "000001", position: "J", unit: "U" }, adminOrder: 1, nameOrder: 2 },
      { id: id(22), origin: "MASTER", status: "REMOVED", identity: { name: "Keluar", nip: null, position: "J", unit: "U" }, adminOrder: 3, nameOrder: 3 },
    ],
    assignments: [],
    records: [],
    ...over,
  };
}
const rec = (n: number, sessionId: string, entryId: string, extra: Partial<DocumentSnapshot["records"][number]> = {}) => ({
  id: id(100 + n),
  sessionId,
  entryId,
  assignmentId: null,
  identity: { name: `Snapshot Catatan ${n}`, nip: null, position: "JC", unit: "UC" },
  session: { date: "2026-12-07", endDate: "2026-12-07", start: "08:00", end: "09:00", title: "A" },
  signatureRef: `ttd/${n}.png`,
  ...extra,
});

describe("pembangun dokumen operasional", () => {
  it("peserta: urut sesi, sesi batal dikecualikan, urutan admin DB, entri dikeluarkan tidak dicetak, identitas catatan untuk baris bertanda tangan", () => {
    const b = buildOperationalDocument(snap({ records: [rec(1, id(10), id(21))] }), "portrait");
    expect(b.model.sections.map((s) => s.key)).toEqual([id(10), id(11)]);
    expect(b.model.sections[0]!.rows.map((r) => [r.no, r.cells.nama, r.cells.nip, r.signatureRef ?? null])).toEqual([
      [1, "Pertama", "000001", null],
      [2, "Snapshot Catatan 1", "-", "ttd/1.png"],
    ]);
    expect(b.model.sections[1]!.rows.map((r) => r.cells.nama)).toEqual(["Pertama", "Kedua"]);
    expect(b.tally).toEqual([
      { sessionId: id(10), R: 2, H: 1, A: 0, rows: 2, signatures: 1 },
      { sessionId: id(11), R: 2, H: 0, A: 0, rows: 2, signatures: 0 },
    ]);
  });
  it("anomali memblokir: catatan di sesi batal, konflik jadwal, entri dikeluarkan, duplikat aktif; tidak ada sesi aktif", () => {
    const codes = (s: DocumentSnapshot) => {
      try {
        buildOperationalDocument(s, "portrait");
        return [];
      } catch (e) {
        if (e instanceof DocumentBuildError) return e.anomalies.map((a) => a.code).sort();
        throw e;
      }
    };
    expect(codes(snap({ records: [rec(1, id(12), id(20), { session: { date: "2026-12-07", endDate: "2026-12-07", start: "10:00", end: "11:00", title: "C" } })] }))).toEqual(["RECORD_ON_CANCELLED_SESSION"]);
    expect(codes(snap({ records: [rec(1, id(10), id(20), { session: { date: "2026-12-07", endDate: "2026-12-07", start: "08:05", end: "09:00", title: "A" } })] }))).toEqual(["RECORD_SESSION_CONFLICT"]);
    // Judul berbeda (perbaikan mapel beralasan) BUKAN konflik.
    expect(codes(snap({ records: [rec(1, id(10), id(20), { session: { date: "2026-12-07", endDate: "2026-12-07", start: "08:00", end: "09:00", title: "A lama" } })] }))).toEqual([]);
    expect(codes(snap({ records: [rec(1, id(10), id(22))] }))).toEqual(["RECORD_ENTRY_NOT_PRINTABLE"]);
    expect(codes(snap({ records: [rec(1, id(10), id(20)), rec(2, id(10), id(20))] }))).toEqual(["DUPLICATE_ACTIVE_RECORD"]);
    expect(codes(snap({ sessions: [{ id: id(12), date: "2026-12-07", endDate: "2026-12-07", start: "10:00", end: "11:00", title: "C", status: "CANCELLED" }] }))).toEqual(["NO_SESSIONS"]);
  });
  it("pengajar: baris per penugasan, catatan harus cocok penugasan aktif sesi itu", () => {
    const base = snap({
      kind: "PENGAJAR",
      entries: [{ id: id(30), origin: "MANUAL", status: "ACTIVE", identity: { name: "Guru", nip: null, position: "W", unit: "I" }, adminOrder: 1, nameOrder: 1 }],
      assignments: [
        { id: id(40), sessionId: id(10), entryId: id(30), position: 1, status: "ACTIVE" },
        { id: id(41), sessionId: id(11), entryId: id(30), position: 1, status: "ACTIVE" },
      ],
    });
    const ok = buildOperationalDocument({ ...base, records: [rec(1, id(10), id(30), { assignmentId: id(40) })] }, "portrait");
    expect(ok.model.sections.map((s) => [s.key, s.rows.length, s.rows.filter((r) => r.signatureRef).length])).toEqual([
      ["2026-12-07", 1, 1],
      ["2026-12-08", 1, 0],
    ]);
    expect(() => buildOperationalDocument({ ...base, records: [rec(1, id(10), id(30), { assignmentId: id(41) })] }, "portrait")).toThrow(DocumentBuildError);
  });
  it("rentang tanggal (DEC-149): satu hari, bulan sama, lintas bulan, lintas tahun, kabisat; tanpa nama hari & 's.d.' pada rentang", () => {
    expect(hariTanggalRentang("2026-12-03", "2026-12-03")).toBe("Kamis, 3 Desember 2026");
    expect(hariTanggalRentang("2026-12-14", "2026-12-16")).toBe("14 – 16 Desember 2026");
    expect(hariTanggalRentang("2026-11-28", "2026-12-02")).toBe("28 November – 2 Desember 2026");
    expect(hariTanggalRentang("2026-12-30", "2027-01-02")).toBe("30 Desember 2026 – 2 Januari 2027");
    expect(hariTanggalRentang("2028-02-29", "2028-02-29")).toBe("Selasa, 29 Februari 2028");
    expect(hariTanggalRentang("2028-02-28", "2028-03-01")).toBe("28 Februari – 1 Maret 2028");
    expect(hariTanggalRentang("2027-02-28", "2027-03-01")).toBe("28 Februari – 1 Maret 2027");
    expect(() => hariTanggalRentang("2027-02-29", "2027-03-01")).toThrow();
    for (const [a, b] of [["2026-12-14", "2026-12-16"], ["2026-11-28", "2026-12-02"], ["2026-12-30", "2027-01-02"]]) {
      expect(hariTanggalRentang(a!, b!)).not.toMatch(/s\.d\.|Senin|Selasa|Rabu|Kamis|Jumat|Sabtu|Minggu|\n/);
    }
  });
});

describe("template operasional", () => {
  const kop = prepareKop(new Uint8Array(readFileSync("assets/kop-surat.png")));
  it("data di-escape (XSS literal), TTD lewat referensi internal aman + filter tinta, CSP hanya data: & origin internal", () => {
    const b = buildOperationalDocument(
      snap({
        activity: { id: id(1), name: `<script>alert(1)</script>`, kind: "PELATIHAN", organizer: `"><img src=x onerror=alert(1)>`, mode: null },
        records: [rec(1, id(10), id(20), { identity: { name: "<b>X</b>", nip: null, position: "&", unit: "'" } })],
      }),
      "portrait",
    );
    const html = renderDocumentHtml(b.model, { kopPng: kop.bytes }, { documentTitle: "Daftar Hadir", operational: { resourceOrigin: "https://dokumen.invalid/" } });
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;b&gt;X&lt;/b&gt;");
    expect(html).toContain('<img class="ink" alt="" src="https://dokumen.invalid/ttd/1.png">');
    expect(html).toContain("img-src data: https://dokumen.invalid/;");
    expect(html).toContain('<filter id="ink"');
    expect(html.match(/DAFTAR HADIR/g)).toHaveLength(2);
    expect(html.replace(/data:image\/png;base64,[^"]+/g, "")).not.toMatch(/Halaman|dicetak|WIB/);
  });
  it("referensi TTD di luar pola aman ditolak", () => {
    const b = buildOperationalDocument(snap({ records: [rec(1, id(10), id(20), { signatureRef: "../../etc/passwd" })] }), "portrait");
    expect(() => renderDocumentHtml(b.model, { kopPng: kop.bytes }, { documentTitle: "x", operational: { resourceOrigin: "https://dokumen.invalid/" } })).toThrow();
  });
});
