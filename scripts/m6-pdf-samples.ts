/**
 * M6 — Contoh PDF OPERASIONAL sintetis + validasi struktur (docs/milestones/M6/03, 08, 09).
 *   npx tsx scripts/m6-pdf-samples.ts
 * DB TERISOLASI: M6_PDF_DATABASE_URL (default: TEST_DATABASE_URL dengan nama DB absen_m6pdf_test; wajib *_test, lokal).
 * Data 100% sintetis; tanda tangan = goresan sintetis. Keluaran:
 *  - docs/milestones/M6/pdf-samples/*.pdf (contoh untuk review PO) + render/*.png (halaman representatif)
 *  - var/test-artifacts/pdf/m6-operational/report.json (hasil pemeriksaan)
 * Pemeriksaan per PDF: MediaBox A4 sesuai orientasi; font hanya Arial (tertanam); "DAFTAR HADIR" tepat sekali per
 * bagian; label identitas sesuai jenis; tanpa nomor halaman/waktu cetak/watermark/"Lainnya"; halaman lanjutan
 * diawali header tabel tanpa kop/identitas; jumlah gambar = kop per bagian + TTD catatan aktif; nomor urut utuh
 * per bagian; NIP (6–32 digit) terekonstruksi utuh dari teks; DOM: tanpa sel meluap, NIP ≤ 18 satu baris,
 * TTD tidak terdistorsi, baris tertinggi < tinggi halaman.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import "dotenv/config";

const ROOT = process.cwd();
const base = process.env.TEST_DATABASE_URL ?? "";
const url = process.env.M6_PDF_DATABASE_URL ?? base.replace(/\/absen_test(\?|$)/, "/absen_m6pdf_test$1");
if (!/\/[a-z0-9_]+_test(\?|$)/.test(url) || !/@(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("Menolak: DB contoh PDF harus lokal & berakhiran _test.");
process.env.DATABASE_URL = url;
process.env.TEST_DATABASE_URL = url;

/** M6 Closeout: M6_CHUNK_ROWS memaksa render bertahap + merge (keluaran ke var/, bukan docs/). */
const CHUNK = process.env.M6_CHUNK_ROWS ? Number(process.env.M6_CHUNK_ROWS) : undefined;
// M7: M6_SAMPLES_DIR mengalihkan keluaran agar contoh historis M6 di docs/ tidak ditimpa saat regresi.
const SAMPLES = process.env.M6_SAMPLES_DIR ? path.resolve(process.env.M6_SAMPLES_DIR) : CHUNK ? path.join(ROOT, "var", "test-artifacts", "pdf", "m6-operational-chunked") : path.join(ROOT, "var", "test-artifacts", "pdf-samples", "m6");
const RENDER = path.join(SAMPLES, "render");
const VAR = CHUNK ? SAMPLES : path.join(ROOT, "var", "test-artifacts", "pdf", "m6-operational");
const A4 = { w: 595.28, h: 841.89 };
const MM_TO_PX = 96 / 25.4;

type Check = { id: string; status: "PASS" | "FAIL"; detail: string };

async function main() {
  const { resetTestDatabase } = await import("./reset-test-db");
  await resetTestDatabase();
  const { encodePng } = await import("@/shared/image/png");
  const acts = await import("@/modules/activities");
  const { submitAttendance } = await import("@/modules/attendance");
  const docs = await import("@/modules/documents");
  const { loadKop } = await import("@/modules/documents/infrastructure/assets");
  const { renderDocumentHtml } = await import("@/modules/documents/infrastructure/html-template");
  const { INTERNAL_RESOURCE_ORIGIN, closeRenderer } = await import("@/modules/documents/infrastructure/chromium-renderer");
  const { createPerson, createWorkUnit } = await import("@/modules/master-data");
  const { db } = await import("@/shared/db");
  const fx = await import("../tests/support/attendance-fixtures");
  const { chromium } = await import("playwright");
  const actor = fx.actor;

  /** Goresan sintetis; latar transparan atau putih buram (uji filter tinta). */
  function sig(seed: number, w = 600, h = 200, bg: "transparent" | "white" = "transparent"): string {
    const px = new Uint8Array(w * h * 4);
    if (bg === "white") px.fill(255);
    const thick = Math.max(2, Math.round(Math.min(w, h) / 70));
    for (let s = 0; s < 2 + (seed % 3); s++) {
      for (let x = Math.round(w * 0.06); x < w * 0.94; x++) {
        const y = Math.round(h / 2 + Math.sin((x + s * 40 + seed * 7) / (w / 26 + (seed % 9))) * (h / 4) + s * (h / 14));
        for (let dy = -thick; dy <= thick; dy++) {
          const yy = Math.min(h - 1, Math.max(0, y + dy));
          const i = (yy * w + x) * 4;
          px[i] = px[i + 1] = px[i + 2] = 10;
          px[i + 3] = 255;
        }
      }
    }
    return `data:image/png;base64,${encodePng(w, h, px, 6).toString("base64")}`;
  }
  const SHAPES: Array<[number, number, "transparent" | "white"]> = [
    [600, 200, "transparent"],
    [2048, 1024, "transparent"],
    [600, 200, "white"],
    [300, 300, "transparent"],
    [1200, 160, "transparent"],
    [160, 400, "transparent"],
    [120, 60, "transparent"],
  ];
  let seedN = 1;
  const sign = (b: { tokens: Record<string, string>; sessions: Record<string, string>; entries: Record<string, string> }, form: string, entry: string | null, s: string, other?: { name: string; nip: string | null; positionTitle: string; institution: string }) => {
    const [w, h, bg] = SHAPES[seedN % SHAPES.length]!;
    return submitAttendance({ token: b.tokens[form]!, sessionId: b.sessions[s]!, entryId: entry ? b.entries[entry]! : null, other: other ?? null, idempotencyKey: randomUUID(), signature: sig(seedN++, w, h, bg) });
  };

  // ── Data sintetis ──────────────────────────────────────────────────────────
  const unit = await createWorkUnit("Pusat Pengembangan Kompetensi Sumber Daya Manusia Legislatif (Sintetis)", actor);
  const internal: Array<{ name: string; nip: string | null; positionTitle: string; rank: string | null }> = [
    { name: "Kepala Pusat Sintetis, S.H., M.H.", nip: "197001012099031001", positionTitle: "Kepala Pusat Pengembangan Kompetensi (Sintetis)", rank: "IV/c" },
    { name: "Kepala Bidang Sintetis", nip: "197502022099031002", positionTitle: "Kepala Bidang Pengembangan Kompetensi Teknis (Sintetis)", rank: "IV/a" },
    { name: "Kepala Subbagian Sintetis", nip: "198003032099031003", positionTitle: "Kepala Subbagian Tata Usaha (Sintetis)", rank: "III/d" },
    { name: "Analis PNS Senior Sintetis", nip: "198504042099031004", positionTitle: "Analis Kebijakan Ahli Madya (Sintetis)", rank: "IV/a" },
    { name: "Analis PNS Muda Sintetis", nip: "199005052099031005", positionTitle: "Analis Kebijakan Ahli Muda (Sintetis)", rank: "III/c" },
    { name: "Pegawai PPPK Sintetis", nip: "199106062099032006", positionTitle: "Pranata Komputer Ahli Pertama (Sintetis)", rank: "IX" },
  ];
  const personIds: string[] = [];
  for (const p of internal) personIds.push((await createPerson("INTERNAL", { ...p, workUnitId: unit.id, confirmPossibleDuplicate: true }, actor)).id);

  const longName = "Dr. Ir. Raden Ayu Sekarlangit Prameswari Kusumaningtyas Wicaksananingrum Hadiningrat Purbanegara, S.H., M.Kn., M.Si., M.A.P., Ph.D. (Sintetis)".slice(0, 200);
  const longPos = "Perancang Peraturan Perundang-undangan Ahli Madya pada Bidang Hukum Tata Negara, Administrasi Negara, dan Kajian Legislasi Daerah serta Harmonisasi Peraturan Lintas Sektor Pemerintahan (Sintetis)".slice(0, 300);
  const longUnit = "Pusat Perancangan Undang-Undang Bidang Politik, Hukum, Hak Asasi Manusia, Keamanan, Pertahanan, Luar Negeri, dan Pemerintahan Dalam Negeri Badan Keahlian Sekretariat Jenderal (Sintetis)".slice(0, 300);
  const externals = [
    { key: "e6", name: "Peserta NIP Enam Digit", nip: "000123" },
    { key: "e8", name: "Peserta NIP Delapan Digit", nip: "00456789" },
    { key: "e14", name: "Peserta NIP Empat Belas Digit", nip: "01234567890123" },
    { key: "e16", name: "Peserta NIP Enam Belas Digit", nip: "0123456789012345" },
    { key: "e32", name: "Peserta NIP Tiga Puluh Dua Digit", nip: "00012345678901234567890123456789" },
    { key: "eL", name: longName, nip: null, position: longPos, institution: longUnit },
    ...Array.from({ length: 22 }, (_, i) => ({ key: `x${i}`, name: `Peserta Eksternal Simulasi ${String.fromCharCode(65 + i)}`, nip: i % 3 === 0 ? null : null, institution: `Instansi Fiktif ${1 + (i % 4)}` })),
  ];

  const training = await fx.buildTraining({
    name: "Pelatihan Microsoft Office Lanjutan (Sintetis)",
    start: "2026-12-07",
    end: "2026-12-08",
    participants: externals.map((e) => ({ key: e.key, name: e.name, nip: e.nip, position: "position" in e ? (e.position as string) : "Praktisi Simulasi", institution: "institution" in e ? (e.institution as string) : "Instansi Fiktif" })),
    teachers: [
      { key: "g1", name: "Pengajar Simulasi A, M.Kom.", nip: "198811112099031011", position: "Widyaiswara Ahli Madya (Sintetis)" },
      { key: "g2", name: "Pengajar Simulasi B", position: "Praktisi Industri (Sintetis)", institution: "Lembaga Pelatihan Fiktif" },
      { key: "g3", name: longName, position: longPos, institution: longUnit },
    ],
    sessions: [
      { key: "s1", date: "2026-12-07", start: "08:00", end: "10:15", title: "Microsoft Word Lanjutan", teachers: ["g1"] },
      { key: "s2", date: "2026-12-07", start: "10:30", end: "12:00", title: "Microsoft Excel Lanjutan", teachers: ["g2", "g1"] },
      { key: "s3", date: "2026-12-07", start: "13:00", end: "15:15", title: "Microsoft PowerPoint untuk Presentasi Eksekutif dan Laporan Pimpinan", teachers: ["g3"] },
      { key: "s4", date: "2026-12-08", start: "08:00", end: "10:15", title: "Microsoft Word Lanjutan", teachers: ["g1"] },
      { key: "s5", date: "2026-12-08", start: "10:30", end: "12:00", title: "Sesi Dibatalkan (Sintetis)", teachers: ["g2"] },
      { key: "s6", date: "2026-12-08", start: "13:00", end: "15:00", title: "Studi Kasus (belum dibuka)" },
    ],
    forceOpen: false,
  });
  await acts.addFromMaster(training.id, "PESERTA", personIds, actor);
  for (const s of ["s1", "s2", "s3", "s4"]) {
    for (const f of ["PESERTA", "PENGAJAR"]) await acts.setGatePolicy(training.id, training.sessions[s]!, training.formIds[f]!, { mode: "PAKSA_BUKA", reason: "Contoh sintetis" }, actor);
  }
  const roster = await db().rosterEntry.findMany({ where: { activityId: training.id, formType: "PESERTA" }, select: { id: true } });
  const all = { ...training, entries: { ...training.entries, ...Object.fromEntries(roster.map((r, i) => [`r${i}`, r.id])) } };
  const rKeys = roster.map((_, i) => `r${i}`);
  for (const [s, ratio] of [["s1", 0.85], ["s2", 0.6], ["s3", 0.4], ["s4", 0.25]] as const) {
    for (const [i, k] of rKeys.entries()) if ((i * 37) % 100 < ratio * 100) await sign(all, "PESERTA", k, s);
  }
  await sign(training, "PENGAJAR", "g1", "s1");
  await sign(training, "PENGAJAR", "g1", "s2");
  await sign(training, "PENGAJAR", "g3", "s3");
  const s5 = await db().session.findUniqueOrThrow({ where: { id: training.sessions.s5! } });
  await acts.cancelSession(training.id, s5.id, s5.version, "Dibatalkan (contoh sintetis)", actor);
  await acts.addManual(training.id, "PESERTA", { kind: "EXTERNAL", name: "Peserta Tambahan Setelah Publikasi (Sintetis)", nip: null, positionTitle: "Analis Sintetis", institution: "Instansi Fiktif 9", rank: null }, actor);

  const harian = await fx.buildNonTraining({ name: "FGD Koordinasi Pengembangan Kompetensi (Sintetis)", start: "2026-12-07", end: "2026-12-08", mode: "HARIAN", participants: Array.from({ length: 12 }, (_, i) => ({ key: `u${i}`, name: `Peserta FGD Simulasi ${String.fromCharCode(65 + i)}`, nip: i % 2 ? `19900${i}012099031${String(i).padStart(3, "0")}`.slice(0, 18) : null, institution: i % 3 ? "Biro Sintetis Alfa" : longUnit })), allowOther: true, forceOpen: true });
  for (let i = 0; i < 9; i++) await sign(harian, "UMUM", `u${i}`, "d1");
  for (let i = 0; i < 5; i++) await sign(harian, "UMUM", `u${i}`, "d2");
  await sign(harian, "UMUM", null, "d1", { name: "Zulkarnain Tamu Sintetis", nip: null, positionTitle: "Narasumber", institution: "Instansi Tamu" });
  await sign(harian, "UMUM", null, "d1", { name: "Ayu Tamu Sintetis", nip: "777777777001", positionTitle: "Peneliti", institution: "Lembaga Sintetis" });
  await sign(harian, "UMUM", null, "d2", { name: "Bima Tamu Hari Kedua Sintetis", nip: null, positionTitle: "Peninjau", institution: "Instansi Tamu" });

  const sekali = await fx.buildNonTraining({ name: "Rapat Kerja Tahunan (Sintetis)", start: "2026-12-14", end: "2026-12-16", mode: "SEKALI", startTime: "08:00", endTime: "16:00", participants: Array.from({ length: 8 }, (_, i) => ({ key: `k${i}`, name: `Peserta Rapat Simulasi ${String.fromCharCode(65 + i)}` })), allowOther: true, forceOpen: true });
  for (let i = 0; i < 6; i++) await sign(sekali, "UMUM", `k${i}`, "d1");
  await sign(sekali, "UMUM", null, "d1", { name: "Citra Tamu Sintetis", nip: null, positionTitle: "Undangan", institution: "Instansi Tamu" });

  // Multi halaman besar: 120 peserta × 2 sesi (header berulang, nomor urut berlanjut).
  const big = await fx.buildTraining({
    name: "Pelatihan Analisis Data (Sintetis) — Multi Halaman",
    start: "2026-12-21",
    end: "2026-12-21",
    participants: Array.from({ length: 120 }, (_, i) => ({ key: `b${i}`, name: `Peserta Simulasi Nomor ${String(i + 1).padStart(3, "0")}`, nip: `19${String(70 + (i % 25)).padStart(2, "0")}0101209903${String(1000 + i)}`.slice(0, 18), institution: `Instansi Fiktif ${1 + (i % 7)}` })),
    teachers: [{ key: "t", name: "Pengajar Simulasi Data" }],
    sessions: [
      { key: "a", date: "2026-12-21", start: "08:00", end: "10:00", title: "Pengantar Analisis Data", teachers: ["t"] },
      { key: "b", date: "2026-12-21", start: "10:15", end: "12:00", title: "Visualisasi Data", teachers: ["t"] },
    ],
    forceOpen: true,
  });
  for (let i = 0; i < 120; i++) if (i % 4 !== 3) await sign(big, "PESERTA", `b${i}`, "a");

  // ── Render & validasi ──────────────────────────────────────────────────────
  await mkdir(SAMPLES, { recursive: true });
  await mkdir(RENDER, { recursive: true });
  await mkdir(VAR, { recursive: true });
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(ROOT, "node_modules", "pdfjs-dist", "legacy", "build", "pdf.worker.mjs")).href;
  const browser = await chromium.launch({ headless: true });
  const kop = await loadKop();

  const cases: Array<{ file: string; id: string; kind: "PESERTA" | "PENGAJAR" | "UMUM"; o: "portrait" | "landscape"; label: string }> = [];
  for (const o of ["portrait", "landscape"] as const) {
    const O = o === "portrait" ? "Portrait" : "Landscape";
    cases.push({ file: `M6_Peserta-Pelatihan_${O}_sintetis.pdf`, id: training.id, kind: "PESERTA", o, label: "Peserta pelatihan (2 hari, mapel sama beda slot, sesi batal, sesi belum dibuka, peserta tambahan, NIP 6–32, teks panjang, TTD aneka rasio)" });
    cases.push({ file: `M6_Pengajar-Pelatihan_${O}_sintetis.pdf`, id: training.id, kind: "PENGAJAR", o, label: "Pengajar pelatihan (per hari, pengajar rangkap, baris tanpa TTD, teks panjang)" });
    cases.push({ file: `M6_Nonpelatihan-Harian_${O}_sintetis.pdf`, id: harian.id, kind: "UMUM", o, label: "Nonpelatihan harian (Lainnya hanya pada hari diisi, urut nama)" });
    cases.push({ file: `M6_Nonpelatihan-Sekali_${O}_sintetis.pdf`, id: sekali.id, kind: "UMUM", o, label: "Nonpelatihan sekali multi-hari (rentang tanggal)" });
    cases.push({ file: `M6_Peserta-MultiHalaman_${O}_sintetis.pdf`, id: big.id, kind: "PESERTA", o, label: "Peserta 120 orang × 2 sesi (multi halaman, header berulang)" });
  }

  const report: Array<{ file: string; label: string; pages: number; bytes: number; sections: number; rows: number; signatures: number; renderMs: number; checks: Check[] }> = [];
  for (const c of cases) {
    const out = await docs.generateActivityDocument(c.id, c.kind, c.o, actor, undefined, CHUNK ? { chunkRows: CHUNK } : {});
    await writeFile(path.join(SAMPLES, c.file), out.pdf);
    // Model + HTML identik untuk pemeriksaan DOM.
    const loaded = await docs.loadDocumentSnapshot(c.id, c.kind);
    const built = docs.buildOperationalDocument(loaded.snapshot, c.o);
    const html = renderDocumentHtml(built.model, { kopPng: kop.bytes }, { documentTitle: "Daftar Hadir", operational: { resourceOrigin: INTERNAL_RESOURCE_ORIGIN } });
    const checks: Check[] = [];
    const add = (id: string, ok: boolean, detail: string) => checks.push({ id, status: ok ? "PASS" : "FAIL", detail });

    const doc = await pdfjs.getDocument({ data: new Uint8Array(out.pdf), useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
    const pages: Array<{ w: number; h: number; text: string; items: string[]; images: number }> = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const pg = await doc.getPage(i);
      const [x0, y0, x1, y1] = pg.view as [number, number, number, number];
      const tc = await pg.getTextContent();
      const items = tc.items.filter((it): it is typeof it & { str: string } => "str" in it).map((it) => it.str).filter((s) => s.trim());
      const ops = await pg.getOperatorList();
      let images = 0;
      for (const fn of ops.fnArray) if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject) images++;
      pages.push({ w: x1 - x0, h: y1 - y0, text: items.join(" "), items, images });
    }
    const exp = c.o === "portrait" ? A4 : { w: A4.h, h: A4.w };
    add("A1 MediaBox A4", pages.every((p) => Math.abs(p.w - exp.w) < 1 && Math.abs(p.h - exp.h) < 1), `${pages.length} halaman ${pages[0]!.w.toFixed(1)}×${pages[0]!.h.toFixed(1)} pt`);
    const raw = out.pdf.toString("latin1");
    const fonts = [...new Set([...raw.matchAll(/\/BaseFont\s*\/([A-Za-z0-9+_-]+)/g)].map((m) => m[1]!.replace(/^[A-Z]{6}\+/, "")))];
    add("B1 Font hanya Arial (tertanam)", fonts.length > 0 && fonts.every((f) => /^Arial/.test(f)) && /\/FontFile2/.test(raw), fonts.join(", "));
    const titles = pages.reduce((n, p) => n + (p.text.match(/DAFTAR HADIR/g) ?? []).length, 0);
    add("C1 'DAFTAR HADIR' tepat sekali per bagian", titles === built.model.sections.length, `${titles} judul, ${built.model.sections.length} bagian`);
    const all = pages.map((p) => p.text).join(" ");
    add("C2 Tanpa nomor halaman/waktu cetak/label Lainnya/watermark", !/Halaman \d|\d+ \/ \d+\b|dicetak|Dicetak|Lainnya|DRAF|ARSIP|UJI COBA|DOKUMEN UJI/.test(all), "pola terlarang tidak ditemukan");
    const firstPages = new Set<number>();
    let pi = 0;
    for (const [si, s] of built.model.sections.entries()) {
      while (pi < pages.length && !pages[pi]!.text.includes("DAFTAR HADIR")) pi++;
      firstPages.add(pi);
      const t = pages[pi]?.text ?? "";
      const labels = s.identity.map((x) => x.label);
      add(`C3 Identitas bagian ${si + 1}`, labels.every((l) => t.includes(l)) && (c.kind !== "PENGAJAR" || !/Mata Pelatihan :|Waktu :/.test(t.split("No.")[0] ?? "")), labels.join(" · "));
      pi++;
    }
    const cont = pages.map((p, i) => ({ p, i })).filter(({ i }) => !firstPages.has(i));
    add("D1 Halaman lanjutan diawali header tabel tanpa kop/identitas", cont.every(({ p }) => p.items[0] === "No." && !p.text.includes("Nama Kegiatan")), `${cont.length} halaman lanjutan`);
    const kopImgs = built.model.sections.length;
    const drawn = pages.reduce((n, p) => n + p.images, 0);
    add("E1 Gambar = kop per bagian + TTD catatan aktif", drawn === kopImgs + built.signatures, `digambar ${drawn}, diharapkan ${kopImgs}+${built.signatures}`);
    const tallyOk = built.tally.every((t) => t.rows === t.R + t.A && t.signatures === t.H + t.A);
    add("E2 Konsistensi baris = R + A, TTD = H + A", tallyOk, built.tally.map((t) => `${t.R}/${t.H}/${t.A}`).join(" "));
    const compact = all.replace(/\s+/g, "");
    const nips = built.model.sections.flatMap((s) => s.rows.map((r) => r.cells.nip)).filter((n): n is string => !!n && n !== "-");
    const missing = [...new Set(nips)].filter((n) => !compact.includes(n));
    add("H1 NIP utuh terekonstruksi dari teks (nol di depan dipertahankan)", missing.length === 0, `${new Set(nips).size} NIP unik; panjang: ${[...new Set(nips.map((n) => n.length))].sort((a, b) => a - b).join(",")}; hilang ${missing.length}`);
    const nosOk = built.model.sections.every((s) => s.rows.every((r, i) => r.no === i + 1));
    add("D2 Nomor urut per bagian berlanjut lintas halaman", nosOk, `${built.rows} baris`);

    // DOM layout (Chromium, media print, lebar area isi) dengan sumber daya internal yang sama.
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    const page = await ctx.newPage();
    await page.route("**/*", (route) => {
      const u = route.request().url();
      if (u.startsWith("data:")) return route.continue();
      if (u.startsWith(INTERNAL_RESOURCE_ORIGIN)) {
        const b = loaded.resources.get(u.slice(INTERNAL_RESOURCE_ORIGIN.length));
        if (b) return route.fulfill({ status: 200, contentType: "image/png", body: b });
      }
      return route.abort();
    });
    const content = c.o === "portrait" ? { w: 180, h: 267 } : { w: 267, h: 180 };
    await page.setViewportSize({ width: Math.ceil(content.w * MM_TO_PX), height: 1200 });
    await page.emulateMedia({ media: "print" });
    await page.setContent(html, { waitUntil: "load" });
    const dom = await page.evaluate((pageH: number) => {
      const r = { overflow: [] as string[], nipSlack: Infinity, nipWrapped18: 0, nipWrappedLong: 0, tallest: 0, tooTall: 0, distorted: 0, imgs: 0 };
      document.querySelectorAll("table.grid").forEach((t) => {
        const heads = [...t.querySelectorAll("thead th")].map((th) => th.textContent ?? "");
        t.querySelectorAll("tbody tr").forEach((tr) => {
          const h = tr.getBoundingClientRect().height;
          r.tallest = Math.max(r.tallest, h);
          if (h > pageH) r.tooTall++;
          [...tr.children].forEach((cell, idx) => {
            const el = cell as HTMLElement;
            if (el.scrollWidth > el.clientWidth + 0.5) r.overflow.push(`${heads[idx]}`);
            if (heads[idx] === "NIP") {
              const range = document.createRange();
              range.selectNodeContents(el);
              const lines = new Set([...range.getClientRects()].map((x) => Math.round(x.top))).size;
              const len = (el.textContent ?? "").trim().length;
              if (len <= 18) {
                const cs = getComputedStyle(el);
                r.nipSlack = Math.min(r.nipSlack, el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - range.getBoundingClientRect().width);
                if (lines > 1) r.nipWrapped18++;
              } else if (lines > 1) r.nipWrappedLong++;
            }
            const img = el.querySelector("img");
            if (img) {
              r.imgs++;
              const b = img.getBoundingClientRect();
              if (!img.naturalWidth || Math.abs(b.width / b.height - img.naturalWidth / img.naturalHeight) / (img.naturalWidth / img.naturalHeight) > 0.02) r.distorted++;
            }
          });
        });
      });
      return r;
    }, content.h * MM_TO_PX);
    await ctx.close();
    add("F1 Tanpa sel meluap (clipping)", dom.overflow.length === 0, dom.overflow.slice(0, 3).join("; ") || "0 sel meluap");
    add("F2 NIP ≤ 18 digit satu baris", dom.nipWrapped18 === 0, `sisa ruang tersempit ${(dom.nipSlack / MM_TO_PX).toFixed(2)} mm; NIP > 18 dibungkus: ${dom.nipWrappedLong}`);
    add("F3 TTD proporsional (contain, tanpa distorsi) & termuat", dom.distorted === 0 && dom.imgs === built.signatures, `${dom.imgs} gambar, terdistorsi ${dom.distorted}`);
    add("F4 Baris tertinggi < tinggi halaman", dom.tooTall === 0, `baris tertinggi ${(dom.tallest / MM_TO_PX).toFixed(1)} mm`);

    // Render halaman pertama, lanjutan pertama (bila ada) & terakhir untuk review visual.
    const want = [...new Set([0, cont[0]?.i ?? 0, pages.length - 1])];
    const rp = await (await browser.newContext()).newPage();
    await rp.route("https://pdfjs.local/**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === "/doc.pdf") return route.fulfill({ body: out.pdf, contentType: "application/pdf" });
      if (u.pathname === "/index.html") return route.fulfill({ body: "<!doctype html><html><body></body></html>", contentType: "text/html" });
      return route.fulfill({ body: await readFile(path.join(ROOT, "node_modules", "pdfjs-dist", "build", path.basename(u.pathname))), contentType: "text/javascript" });
    });
    await rp.goto("https://pdfjs.local/index.html");
    const pngs: string[] = await rp.evaluate(async (idx: number[]) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const lib: any = await import("https://pdfjs.local/pdf.min.mjs" as string);
      lib.GlobalWorkerOptions.workerSrc = "https://pdfjs.local/pdf.worker.min.mjs";
      const d = await lib.getDocument({ url: "https://pdfjs.local/doc.pdf" }).promise;
      const res: string[] = [];
      for (const i of idx) {
        const p = await d.getPage(i + 1);
        const vp = p.getViewport({ scale: 1.25 });
        const cv = document.createElement("canvas");
        cv.width = Math.ceil(vp.width);
        cv.height = Math.ceil(vp.height);
        const g = cv.getContext("2d")!;
        g.fillStyle = "#fff";
        g.fillRect(0, 0, cv.width, cv.height);
        await p.render({ canvasContext: g, viewport: vp }).promise;
        res.push(cv.toDataURL("image/png"));
      }
      return res;
    }, want);
    await rp.context().close();
    for (const [k, d] of pngs.entries()) await writeFile(path.join(RENDER, `${c.file.replace(/\.pdf$/, "")}_hal-${String(want[k]! + 1).padStart(2, "0")}.png`), Buffer.from(d.split(",")[1]!, "base64"));

    add("M1 Jumlah halaman meta = halaman PDF", out.meta.pages === pages.length, `${out.meta.chunks} potongan, merge ${out.meta.mergeMs} ms`);
    report.push({ file: c.file, label: c.label, pages: pages.length, bytes: out.pdf.length, sections: built.model.sections.length, rows: built.rows, signatures: built.signatures, renderMs: out.meta.renderMs, checks });
    const fails = checks.filter((x) => x.status === "FAIL");
    console.warn(`${fails.length ? "FAIL" : "PASS"}  ${c.file}  ${pages.length} hal, ${built.rows} baris, ${built.signatures} TTD, ${(out.pdf.length / 1024).toFixed(0)} KB, render ${out.meta.renderMs} ms`);
    for (const f of checks) if (f.status === "FAIL" || process.env.VERBOSE) console.warn(`   ${f.status}  ${f.id} — ${f.detail}`);
  }
  await browser.close();
  await closeRenderer();
  const total = report.flatMap((r) => r.checks);
  await writeFile(path.join(VAR, "report.json"), JSON.stringify({ generatedAt: new Date().toISOString(), kopSha256: kop.sourceSha256, report }, null, 2));
  await writeFile(path.join(SAMPLES, "MANIFEST.json"), JSON.stringify({ catatan: "DATA SINTETIS — contoh PDF operasional M6 untuk review PO. Bukan bukti kehadiran.", kop: { berkas: "assets/kop-surat.png", sha256: kop.sourceSha256, pita: "baris 218–535 (crop baseline DEC-078)" }, berkas: report.map((r) => ({ file: r.file, label: r.label, pages: r.pages, bytes: r.bytes, sections: r.sections, rows: r.rows, signatures: r.signatures, checks: `${r.checks.filter((c) => c.status === "PASS").length}/${r.checks.length} PASS` })) }, null, 2));
  console.warn(`\nRingkasan: ${report.length} PDF, ${total.length} pemeriksaan, FAIL=${total.filter((c) => c.status === "FAIL").length}`);
  await db().$disconnect();
  if (total.some((c) => c.status === "FAIL")) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
