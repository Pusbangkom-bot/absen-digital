/**
 * M6.1 Closeout — contoh PDF Seminar Kit & Check-in (DATA SINTETIS) + validasi struktur & tata letak.
 *   npx tsx scripts/m61-pdf-samples.ts
 * DB TERISOLASI `absen_m6pdf_test` (wajib lokal & *_test). Keluaran:
 *  - docs/milestones/M6.1/pdf-samples/closeout/*.pdf + render/*.png  (contoh untuk review PO; berkas M6.1 lama tidak ditimpa)
 *  - var/test-artifacts/pdf/m61-closeout/report.json
 * Pemeriksaan: A4 & orientasi; font hanya Arial tertanam; judul tepat; legenda/Lokasi; tanpa nomor halaman; halaman
 * lanjutan diawali header tabel; gambar = kop + TTD aktif; baris TIDAK terbelah antarhalaman (urutan checklist utuh per
 * halaman & nomor baris sekali); baris 1 di halaman 1 (tanpa halaman pertama kosong); semua teks di area cetak;
 * NIP utuh; DOM: tanpa sel meluap, NIP ≤ 18 satu baris, TTD tidak terdistorsi, baris tertinggi muat satu halaman.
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

// Final Recovery: keluaran dapat dialihkan (M61_SAMPLES_DIR) agar contoh Closeout tidak ditimpa.
const SAMPLES = process.env.M61_SAMPLES_DIR ? path.resolve(process.env.M61_SAMPLES_DIR) : path.join(ROOT, "var", "test-artifacts", "pdf-samples", "m61-closeout");
const RENDER = path.join(SAMPLES, "render");
const VAR = path.join(ROOT, "var", "test-artifacts", "pdf", "m61-closeout");
const A4 = { w: 595.28, h: 841.89 };
const MM_TO_PX = 96 / 25.4;
const MARGIN_PT = (15 * 72) / 25.4;
type Check = { id: string; status: "PASS" | "FAIL"; detail: string };
type O = "portrait" | "landscape";

async function main() {
  const { resetTestDatabase } = await import("./reset-test-db");
  await resetTestDatabase();
  const { encodePng } = await import("@/shared/image/png");
  const acts = await import("@/modules/activities");
  const { publicState, submitAttendance, voidAttendanceRecord } = await import("@/modules/attendance");
  const docs = await import("@/modules/documents");
  const { loadKop } = await import("@/modules/documents/infrastructure/assets");
  const { renderDocumentHtml } = await import("@/modules/documents/infrastructure/html-template");
  const { INTERNAL_RESOURCE_ORIGIN, closeRenderer } = await import("@/modules/documents/infrastructure/chromium-renderer");
  const { db } = await import("@/shared/db");
  const fx = await import("../tests/support/attendance-fixtures");
  const { chromium } = await import("playwright");
  const actor = fx.actor;
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(ROOT, "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs")).href;
  await mkdir(RENDER, { recursive: true });
  await mkdir(VAR, { recursive: true });
  const kop = await loadKop();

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
  const SHAPES: Array<[number, number, "transparent" | "white"]> = [[600, 200, "transparent"], [2048, 1024, "transparent"], [600, 200, "white"], [300, 300, "transparent"], [1200, 160, "transparent"], [160, 400, "transparent"], [120, 60, "transparent"]];
  let seedN = 1;
  const nextSig = () => {
    const [w, h, bg] = SHAPES[seedN % SHAPES.length]!;
    return sig(seedN++, w, h, bg);
  };

  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const shift = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
  const lbl80 = (i: number, word: string) => `${String(i + 1).padStart(2, "0")} ${word} plastik bening ukuran folio dengan kancing dan label nama kegiatan pelatihan`.slice(0, 80);
  const pfx = (i: number, s: string) => `${String(i + 1).padStart(2, "0")} ${s}`;

  /** Pelatihan dengan Seminar Kit + Check-in; peserta sintetis bervariasi. */
  async function training(name: string, n: number, opts: { long?: boolean } = {}) {
    const long = !!opts.long;
    const participants = Array.from({ length: n }, (_, k) => {
      const tag = `P${String(k + 1).padStart(2, "0")}`;
      return {
        key: `p${k}`,
        name: long && k % 2 === 0 ? `${tag} Prof. Dr. Ir. Raden Ajeng Kusumawardhani Setyaningrum Puspitasari, S.T., M.Sc., Ph.D.` : `${tag} Peserta Sintetis ${["Andalas", "Bengkulu", "Cendana", "Dahlia", "Eboni"][k % 5]}`,
        nip: k % 4 === 0 ? `${"9".repeat(14)}${String(k + 1).padStart(18, "0")}` : k % 4 === 1 ? `1990010120200${String(k + 1).padStart(5, "0")}` : k % 4 === 2 ? null : `19${String(k + 1).padStart(6, "0")}`,
        position: long ? "Analis Kebijakan Ahli Madya pada Bidang Pengembangan Kompetensi Teknis dan Fungsional Sintetis" : "Analis Sintetis",
        institution: long ? "Pusat Pengembangan Kompetensi Sumber Daya Manusia Kementerian Fiktif Sintetis Nasional Republik" : "Instansi Fiktif",
      };
    });
    const b = await fx.buildTraining({ name, start: today, end: shift(today, 1), participants, teachers: [], sessions: [{ key: "s1", date: today, start: "08:00", end: "16:00", title: "Mapel Sintetis" }] });
    await acts.enableAuxForm(b.id, "SEMINAR_KIT", actor);
    await acts.enableAuxForm(b.id, "CHECKIN", actor);
    await acts.setCheckinLocation(b.id, long ? "Wisma Diklat Sintetis Gedung Melati Lantai 3 Kamar Blok Timur Kompleks Pendidikan dan Pelatihan" : "Wisma Sintetis Blok A", actor);
    const kw = await acts.setAuxWindow(b.id, "SEMINAR_KIT", { startDate: today, startTime: "00:00", endDate: today, endTime: "23:59", reason: "Contoh" }, actor);
    const cw = await acts.setAuxWindow(b.id, "CHECKIN", { startDate: shift(today, -1), startTime: "14:00", endDate: today, endTime: "23:59", reason: "Contoh" }, actor);
    const forms = await db().attendanceForm.findMany({ where: { activityId: b.id }, select: { id: true, formType: true, token: true } });
    return { b, kit: forms.find((f) => f.formType === "SEMINAR_KIT")!, chk: forms.find((f) => f.formType === "CHECKIN")!, kw: kw.sessionId, cw: cw.sessionId, n };
  }
  type T = Awaited<ReturnType<typeof training>>;
  async function kitSign(t: T, k: number, pick: (len: number, k: number) => number[]) {
    const st = await publicState(t.kit.token);
    const items = st.kit!.items;
    const ids = pick(items.length, k).map((i) => items[i]!.id);
    await submitAttendance({ token: t.kit.token, sessionId: t.kw, entryId: t.b.entries[`p${k}`]!, idempotencyKey: randomUUID(), signature: nextSig(), kit: { versionId: st.kit!.versionId, items: ids } });
  }
  const all = (len: number) => Array.from({ length: len }, (_, i) => i);
  const partial = (len: number, k: number) => all(len).filter((i) => (i + k) % 3 !== 0);
  async function saveKit(t: T, labels: string[]) {
    const cur = (await acts.auxOverview(t.b.id)).forms.find((f) => f.type === "SEMINAR_KIT")!.kit;
    await acts.saveKitConfig(t.b.id, cur?.versionNo ?? null, labels.map((label) => ({ label })), actor);
  }

  // 1) Normal: 12 peserta, v1 5 barang → v2 6 barang; lengkap/sebagian/belum; satu dibatalkan (sebelum/sesudah).
  const normal = await training("Pelatihan Kepemimpinan Pengawas Sintetis", 12);
  await saveKit(normal, ["Tas pelatihan", "Buku catatan", "Pulpen", "Modul pelatihan", "Name tag"]);
  for (const k of [0, 1, 2, 3]) await kitSign(normal, k, k % 2 ? partial : all);
  await saveKit(normal, ["Tas pelatihan", "Buku catatan", "Pulpen", "Modul pelatihan", "Name tag", "Flashdisk 32 GB"]);
  for (const k of [4, 5, 6, 7]) await kitSign(normal, k, k % 2 ? partial : all);
  for (const k of [0, 1, 2, 3, 4, 5, 6, 8]) await submitAttendance({ token: normal.chk.token, sessionId: normal.cw, entryId: normal.b.entries[`p${k}`]!, idempotencyKey: randomUUID(), signature: nextSig() });

  // 2) Worst-case: 24 peserta (multi halaman), 15 barang × 80 karakter, nama/jabatan/unit panjang, NIP 32 digit.
  const worst = await training("Pelatihan Kepemimpinan Administrator Angkatan Sintetis Tahun 2026 dengan Nama Kegiatan yang Panjang untuk Uji Tata Letak", 24, { long: true });
  const W = ["Map dokumen", "Tas ransel", "Buku catatan", "Pulpen gel", "Modul cetak", "Name tag", "Flashdisk", "Kaos olahraga", "Topi pelatihan", "Payung lipat", "Botol minum", "Jaket tim", "Sertifikat", "Stiker", "Kartu akses"];
  await saveKit(worst, W.map((w, i) => lbl80(i, w)));
  for (let k = 0; k < 18; k++) await kitSign(worst, k, k % 3 === 0 ? all : partial);
  for (let k = 0; k < 20; k++) await submitAttendance({ token: worst.chk.token, sessionId: worst.cw, entryId: worst.b.entries[`p${k}`]!, idempotencyKey: randomUUID(), signature: nextSig() });

  // 3) Multi versi: v1 3 barang, v2 8 barang, v3 15 × 80 — tiap versi ada penerimaan.
  const multi = await training("Pelatihan Teknis Multi Versi Sintetis", 9, { long: true });
  await saveKit(multi, ["Tas", "Buku", "Pulpen"].map((s, i) => pfx(i, s)));
  for (const k of [0, 1, 2]) await kitSign(multi, k, k === 1 ? partial : all);
  await saveKit(multi, ["Tas", "Buku", "Pulpen", "Modul", "Name tag", "Flashdisk", "Kaos", "Topi"].map((s, i) => pfx(i, s)));
  for (const k of [3, 4]) await kitSign(multi, k, k === 4 ? partial : all);
  await saveKit(multi, W.map((w, i) => lbl80(i, w)));
  for (const k of [5, 6]) await kitSign(multi, k, k === 6 ? partial : all);

  const cases: Array<{ file: string; id: string; kind: "SEMINAR_KIT" | "CHECKIN"; o: O; label: string; runs?: boolean; before?: () => Promise<void> }> = [];
  for (const o of ["portrait", "landscape"] as const) {
    const Ox = o === "portrait" ? "Portrait" : "Landscape";
    cases.push({ file: `M61C_Seminar-Kit_${Ox}_sintetis.pdf`, id: normal.b.id, kind: "SEMINAR_KIT", o, label: "Seminar Kit normal (2 versi, lengkap/sebagian/belum)" });
    cases.push({ file: `M61C_Seminar-Kit-WorstCase_${Ox}_sintetis.pdf`, id: worst.b.id, kind: "SEMINAR_KIT", o, label: "Worst-case 15 × 80, nama/jabatan/unit panjang, NIP 32, 24 peserta, TTD aneka rasio", runs: true });
    cases.push({ file: `M61C_Check-in_${Ox}_sintetis.pdf`, id: worst.b.id, kind: "CHECKIN", o, label: "Check-in (lokasi panjang, identitas panjang, NIP 6–32)" });
  }
  cases.push({ file: "M61C_Seminar-Kit-MultiVersi_Portrait_sintetis.pdf", id: multi.b.id, kind: "SEMINAR_KIT", o: "portrait", label: "Seminar Kit 3 versi (3, 8, 15 × 80 barang)", runs: true });
  cases.push({ file: "M61C_Seminar-Kit-MultiVersi_Landscape_sintetis.pdf", id: multi.b.id, kind: "SEMINAR_KIT", o: "landscape", label: "Seminar Kit 3 versi (3, 8, 15 × 80 barang)", runs: true });
  cases.push({ file: "M61C_Hapus-TTD_1-Sebelum_Portrait_sintetis.pdf", id: normal.b.id, kind: "SEMINAR_KIT", o: "portrait", label: "Sebelum Hapus Tanda Tangan (P02 bertanda tangan)" });
  cases.push({
    file: "M61C_Hapus-TTD_2-Sesudah_Portrait_sintetis.pdf",
    id: normal.b.id,
    kind: "SEMINAR_KIT",
    o: "portrait",
    label: "Sesudah Hapus Tanda Tangan P02 (baris kembali belum mengisi; bukti tetap privat di DB)",
    before: async () => {
      const rec = await db().attendanceRecord.findFirstOrThrow({ where: { formId: normal.kit.id, rosterEntryId: normal.b.entries.p1!, status: "ACTIVE" } });
      await voidAttendanceRecord(normal.b.id, { recordId: rec.id, reasonCode: "UJI_COBA" }, actor);
    },
  });

  const browser = await chromium.launch();
  const report: Array<{ file: string; label: string; pages: number; bytes: number; rows: number; signatures: number; renderMs: number; checks: Check[] }> = [];
  for (const c of cases) {
    if (c.before) await c.before();
    const out = await docs.generateActivityDocument(c.id, c.kind, c.o, actor);
    await writeFile(path.join(SAMPLES, c.file), out.pdf);
    const loaded = await docs.loadDocumentSnapshot(c.id, c.kind);
    const built = docs.buildOperationalDocument(loaded.snapshot, c.o);
    const html = renderDocumentHtml(built.model, { kopPng: kop.bytes }, { documentTitle: "Daftar Hadir", operational: { resourceOrigin: INTERNAL_RESOURCE_ORIGIN } });
    const checks: Check[] = [];
    const add = (id: string, ok: boolean, detail: string) => checks.push({ id, status: ok ? "PASS" : "FAIL", detail });
    const title = c.kind === "SEMINAR_KIT" ? "DAFTAR PENERIMAAN SEMINAR KIT" : "DAFTAR CHECK-IN";

    const doc = await pdfjs.getDocument({ data: new Uint8Array(out.pdf), useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
    type It = { s: string; x: number; y: number; w: number; h: number };
    const pages: Array<{ w: number; h: number; text: string; items: It[]; images: number }> = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const pg = await doc.getPage(i);
      const [x0, y0, x1, y1] = pg.view as [number, number, number, number];
      const tc = await pg.getTextContent();
      const items = tc.items
        .filter((it): it is typeof it & { str: string; transform: number[]; width: number; height: number } => "str" in it)
        .filter((it) => it.str.trim())
        .map((it) => ({ s: it.str, x: it.transform[4]!, y: it.transform[5]!, w: it.width, h: it.height }));
      const ops = await pg.getOperatorList();
      let images = 0;
      for (const fn of ops.fnArray) if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject) images++;
      pages.push({ w: x1 - x0, h: y1 - y0, text: items.map((x) => x.s).join(" "), items, images });
    }
    const exp = c.o === "portrait" ? A4 : { w: A4.h, h: A4.w };
    add("A1 MediaBox A4 & orientasi", pages.every((p) => Math.abs(p.w - exp.w) < 1 && Math.abs(p.h - exp.h) < 1), `${pages.length} halaman ${pages[0]!.w.toFixed(1)}×${pages[0]!.h.toFixed(1)} pt`);
    const raw = out.pdf.toString("latin1");
    const fonts = [...new Set([...raw.matchAll(/\/BaseFont\s*\/([A-Za-z0-9+_-]+)/g)].map((m) => m[1]!.replace(/^[A-Z]{6}\+/, "")))];
    add("B1 Font hanya Arial (tertanam)", fonts.length > 0 && fonts.every((f) => /^Arial/.test(f)) && /\/FontFile2/.test(raw), fonts.join(", "));
    const allText = pages.map((p) => p.text).join(" ");
    add("C1 Judul tepat sekali", (allText.match(new RegExp(title, "g")) ?? []).length === 1 && !allText.includes("DAFTAR HADIR"), title);
    add("C2 Tanpa nomor halaman/waktu cetak/watermark/Lainnya", !/Halaman \d|\d+ \/ \d+\b|dicetak|Dicetak|Lainnya|DRAF|ARSIP/.test(allText), "pola terlarang tidak ditemukan");
    const labels = built.model.sections[0]!.identity.map((x) => x.label);
    add("C3 Identitas lengkap", labels.every((l) => pages[0]!.text.includes(l)) && (c.kind === "CHECKIN" ? labels.includes("Lokasi") : !labels.includes("Lokasi")), labels.join(" · "));
    if (c.kind === "SEMINAR_KIT") add("C4 Legenda checklist", allText.includes("Centang: diterima"), "legenda di bawah tabel");
    const cont = pages.slice(1);
    add("D1 Halaman lanjutan diawali header tabel tanpa kop/identitas", cont.every((p) => p.items[0]?.s === "No." && !p.text.includes("Nama Kegiatan")), `${cont.length} halaman lanjutan`);
    add("E1 Gambar = kop + TTD aktif", pages.reduce((n, p) => n + p.images, 0) === 1 + built.signatures, `digambar ${pages.reduce((n, p) => n + p.images, 0)}, diharapkan 1+${built.signatures}`);
    add("E2 Konsistensi baris = R, TTD = H", built.tally.every((t) => t.rows === t.R && t.signatures === t.H), built.tally.map((t) => `R${t.R}/H${t.H}`).join(" "));
    // Baris tidak terbelah: nomor urut (kolom No.) muncul tepat sekali & token nama "Pnn" pada halaman yang sama.
    const colNoMax = MARGIN_PT + (exp.w - 2 * MARGIN_PT) * 0.055;
    const rowPage = new Map<number, number>();
    let dupNo = 0;
    pages.forEach((p, pi) => p.items.filter((it) => it.x < colNoMax && /^\d+$/.test(it.s)).forEach((it) => (rowPage.has(Number(it.s)) ? dupNo++ : rowPage.set(Number(it.s), pi))));
    let nameMismatch = 0;
    pages.forEach((p, pi) => p.items.filter((it) => /^P\d\d\b/.test(it.s)).forEach((it) => rowPage.get(Number(it.s.slice(1, 3))) !== pi && nameMismatch++));
    add("R1 Nomor & nama tiap baris pada halaman yang sama (sekali)", dupNo === 0 && nameMismatch === 0 && rowPage.size === built.rows, `${rowPage.size}/${built.rows} baris; nomor ganda ${dupNo}; nama beda halaman ${nameMismatch}`);
    if (c.runs) {
      // Urutan label checklist ("01 …") per halaman: setiap rangkaian dimulai 01 dan berakhir pada jumlah barang versinya.
      const sizes = new Set([3, 8, 15]);
      let broken = 0;
      let runsN = 0;
      for (const p of pages) {
        const seq = p.items.filter((it) => /^\d\d /.test(it.s)).map((it) => Number(it.s.slice(0, 2)));
        let cur: number[] = [];
        const flush = () => {
          if (!cur.length) return;
          runsN++;
          if (cur[0] !== 1 || !sizes.has(cur.length) || cur.some((v, i) => v !== i + 1)) broken++;
          cur = [];
        };
        for (const v of seq) {
          if (v === 1) flush();
          cur.push(v);
        }
        flush();
      }
      add("R2 Checklist tiap baris utuh dalam satu halaman", broken === 0, `${runsN} rangkaian checklist, terpotong ${broken}`);
    }
    add("R3 Baris 1 berada di halaman 1 (tanpa halaman pertama kosong)", rowPage.get(1) === 0, `baris 1 → halaman ${(rowPage.get(1) ?? -1) + 1}`);
    const outside = pages.flatMap((p) => p.items.filter((it) => it.x < MARGIN_PT - 1 || it.x + it.w > p.w - MARGIN_PT + 1 || it.y < MARGIN_PT - 1 || it.y > p.h - MARGIN_PT + 1));
    add("R4 Semua teks di dalam area cetak (margin 15 mm)", outside.length === 0, `${outside.length} teks di luar area`);
    const compact = allText.replace(/\s+/g, "");
    const nips = built.model.sections.flatMap((s) => s.rows.map((r) => r.cells.nip)).filter((n): n is string => !!n && n !== "-");
    const missing = [...new Set(nips)].filter((n) => !compact.includes(n));
    add("H1 NIP utuh terekonstruksi", missing.length === 0, `${new Set(nips).size} NIP; panjang ${[...new Set(nips.map((n) => n.length))].sort((a, b) => a - b).join(",")}; hilang ${missing.length}`);

    const ctx = await browser.newContext({ javaScriptEnabled: false });
    const page = await ctx.newPage();
    await page.route("**/*", (route) => {
      const u = route.request().url();
      if (u.startsWith("data:")) return route.continue();
      if (u.startsWith(INTERNAL_RESOURCE_ORIGIN)) {
        const bb = loaded.resources.get(u.slice(INTERNAL_RESOURCE_ORIGIN.length));
        if (bb) return route.fulfill({ status: 200, contentType: "image/png", body: bb });
      }
      return route.abort();
    });
    const content = c.o === "portrait" ? { w: 180, h: 267 } : { w: 267, h: 180 };
    await page.setViewportSize({ width: Math.ceil(content.w * MM_TO_PX), height: 1200 });
    await page.emulateMedia({ media: "print" });
    await page.setContent(html, { waitUntil: "load" });
    const dom = await page.evaluate((pageH: number) => {
      const r = { overflow: [] as string[], nipWrapped18: 0, tallest: 0, tooTall: 0, distorted: 0, imgs: 0 };
      document.querySelectorAll("table.grid").forEach((t) => {
        const heads = [...t.querySelectorAll("thead th")].map((th) => th.textContent ?? "");
        t.querySelectorAll("tbody tr").forEach((tr) => {
          const h = tr.getBoundingClientRect().height;
          r.tallest = Math.max(r.tallest, h);
          if (h > pageH) r.tooTall++;
          [...tr.children].forEach((cell, idx) => {
            const el = cell as HTMLElement;
            if (el.scrollWidth > el.clientWidth + 0.5) r.overflow.push(`${heads[idx]}`);
            if (heads[idx] === "NIP" && (el.textContent ?? "").trim().length <= 18) {
              const range = document.createRange();
              range.selectNodeContents(el);
              if (new Set([...range.getClientRects()].map((x) => Math.round(x.top))).size > 1) r.nipWrapped18++;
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
    add("F2 NIP ≤ 18 digit satu baris", dom.nipWrapped18 === 0, `${dom.nipWrapped18} terbungkus`);
    add("F3 TTD proporsional & termuat", dom.distorted === 0 && dom.imgs === built.signatures, `${dom.imgs} gambar, terdistorsi ${dom.distorted}`);
    add("F4 Baris tertinggi muat satu halaman", dom.tooTall === 0, `baris tertinggi ${(dom.tallest / MM_TO_PX).toFixed(1)} mm`);

    const want = [...new Set([0, Math.min(1, pages.length - 1), pages.length - 1])];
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

    report.push({ file: c.file, label: c.label, pages: pages.length, bytes: out.pdf.length, rows: built.rows, signatures: built.signatures, renderMs: out.meta.renderMs, checks });
    const fails = checks.filter((x) => x.status === "FAIL");
    console.warn(`${fails.length ? "FAIL" : "PASS"}  ${c.file}  ${pages.length} hal, ${built.rows} baris, ${built.signatures} TTD, ${(out.pdf.length / 1024).toFixed(0)} KB, baris tertinggi ${(dom.tallest / MM_TO_PX).toFixed(0)} mm`);
    for (const f of checks) if (f.status === "FAIL" || process.env.VERBOSE) console.warn(`   ${f.status}  ${f.id} — ${f.detail}`);
  }
  await browser.close();
  await closeRenderer();
  const total = report.flatMap((r) => r.checks);
  await writeFile(path.join(VAR, "report.json"), JSON.stringify({ generatedAt: new Date().toISOString(), report }, null, 2));
  await writeFile(path.join(SAMPLES, "MANIFEST.json"), JSON.stringify({ catatan: "DATA SINTETIS — contoh PDF M6.1 Closeout untuk review PO. Bukan bukti kehadiran. Nama, NIP, dan tanda tangan fiktif.", berkas: report.map((r) => ({ file: r.file, label: r.label, pages: r.pages, bytes: r.bytes, rows: r.rows, signatures: r.signatures, checks: `${r.checks.filter((c) => c.status === "PASS").length}/${r.checks.length} PASS` })) }, null, 2));
  console.warn(`\nRingkasan: ${report.length} PDF, ${total.length} pemeriksaan, FAIL=${total.filter((c) => c.status === "FAIL").length}`);
  await db().$disconnect();
  if (total.some((c) => c.status === "FAIL")) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
