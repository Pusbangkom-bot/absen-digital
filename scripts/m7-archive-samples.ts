/**
 * Contoh PDF ARSIP FINAL M7 (DATA SINTETIS) + pemeriksaan otomatis. DB terisolasi `absen_m6pdf_test` (dikosongkan).
 *
 *   npx tsx scripts/m7-archive-samples.ts
 *
 * Keluaran: docs/milestones/M7/pdf-samples/*.pdf + render/*.png + MANIFEST.json
 *  - Pelatihan 4 jenis (Peserta, Pengajar, Seminar Kit 2 versi, Check-in) → finalisasi v1 = 8 PDF (P+L); baris kosong &
 *    dibatalkan; lalu Buka Kembali + Hapus TTD + pengisian ulang individual → finalisasi v2 (sebelum/sesudah).
 *  - Pelatihan 2 jenis → 4 PDF; nonpelatihan → 2 PDF.
 *  - Kegiatan UJI COBA → PDF dinamis bertanda "UJI COBA" (P+L).
 * Pemeriksaan: unduh arsip = byte persis (SHA sama dua kali & = metadata & = staging), jumlah dokumen per versi, versi lama
 * tidak berubah setelah finalisasi ulang, manifest tanpa PII, teks "UJI COBA" hanya pada PDF uji coba, header %PDF.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import "dotenv/config";

const ROOT = process.cwd();
const base = process.env.TEST_DATABASE_URL ?? "";
const url = process.env.M6_PDF_DATABASE_URL ?? base.replace(/\/absen_test(\?|$)/, "/absen_m6pdf_test$1");
process.env.DATABASE_URL = url;
process.env.TEST_DATABASE_URL = url;
// M8: M7_SAMPLES_DIR mengalihkan keluaran agar contoh historis M7 tidak ditimpa.
const OUT = process.env.M7_SAMPLES_DIR ? path.resolve(process.env.M7_SAMPLES_DIR) : path.join(ROOT, "var", "test-artifacts", "pdf-samples", "m7");
const RENDER = path.join(OUT, "render");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);

async function main() {
  await mkdir(RENDER, { recursive: true });
  const { resetTestDatabase } = await import("./reset-test-db");
  await resetTestDatabase();
  const acts = await import("@/modules/activities");
  const archive = await import("@/modules/archive");
  const { publicState, submitAttendance, voidAttendanceRecord, createGrant, submitCorrection } = await import("@/modules/attendance");
  const docs = await import("@/modules/documents");
  const { closeRenderer } = await import("@/modules/documents/infrastructure/chromium-renderer");
  const { db } = await import("@/shared/db");
  const fx = await import("../tests/support/attendance-fixtures");
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(ROOT, "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs")).href;
  const { chromium } = await import("playwright");
  const actor = fx.actor;
  let n = 5000;
  const sign = (token: string, sessionId: string, entryId: string, extra: object = {}) => submitAttendance({ token, sessionId, entryId, idempotencyKey: randomUUID(), signature: fx.signatureDataUrl(n++), ...extra });
  const version = async (id: string) => (await acts.getActivity(id)).version;
  const checks: Array<{ id: string; ok: boolean; detail: string }> = [];
  const add = (id: string, ok: boolean, detail: string) => {
    checks.push({ id, ok, detail });
    console.warn(`${ok ? "PASS" : "FAIL"}  ${id} — ${detail}`);
  };
  const files: Array<{ file: string; label: string; sha256: string; bytes: number; pages: number; source: string }> = [];
  /**
   * Teks per halaman. Penanda uji coba memakai letter-spacing sehingga pdf.js mengekstraknya sebagai "U J I C O B A";
   * `marks` menandai halaman yang memuat penanda setelah spasi dihapus (alat ukur dikoreksi pada kelanjutan M7 —
   * ekspektasi tidak berubah: setiap halaman PDF uji coba bertanda, PDF arsip resmi tidak bertanda).
   */
  async function textOf(pdf: Buffer): Promise<{ pages: number; text: string; marks: number[] }> {
    const d = await pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
    let text = "";
    const marks: number[] = [];
    for (let i = 1; i <= d.numPages; i++) {
      const page = (await (await d.getPage(i)).getTextContent()).items.map((x) => ("str" in x ? x.str : "")).join(" ");
      text += page + "\n";
      const squashed = page.replace(/\s+/g, "");
      marks.push(squashed.includes("UJICOBA") && squashed.includes("BUKANDOKUMENRESMI") ? 1 : 0);
    }
    const pages = d.numPages;
    await d.cleanup();
    return { pages, text, marks };
  }
  async function finalize(id: string, label: string) {
    await archive.requestFinalization(id, { version: await version(id), reason: label, confirm: "FINAL", requestKey: randomUUID() }, actor);
    const r = await archive.runFinalizationOnce("m7-samples");
    if (r?.outcome !== "SUCCEEDED") throw new Error(`finalisasi gagal: ${r?.outcome}`);
  }
  async function exportVersion(id: string, versionNo: number, prefix: string, label: string) {
    const ov = await archive.archiveOverview(id);
    const v = ov.versions.find((x) => x.versionNo === versionNo)!;
    for (const d of v.documents) {
      const a = await archive.downloadArchive(id, d.id, actor);
      const b = await archive.downloadArchive(id, d.id, actor);
      add(`A1 ${prefix} ${d.kind}-${d.orientation} unduh = byte persis`, a.sha256 === d.sha256 && b.pdf.equals(a.pdf) && sha(a.pdf) === d.sha256, `sha ${d.sha256.slice(0, 12)}…`);
      const t = await textOf(a.pdf);
      add(`A2 ${prefix} ${d.kind}-${d.orientation} PDF sah & tanpa penanda uji coba`, a.pdf.subarray(0, 5).toString("latin1") === "%PDF-" && t.pages === d.pageCount && t.marks.every((m) => m === 0) && !/UJI COBA/.test(t.text), `${t.pages} hal`);
      const file = `${prefix}_v${versionNo}_${d.kind}_${d.orientation === "portrait" ? "Portrait" : "Landscape"}_sintetis.pdf`;
      await writeFile(path.join(OUT, file), a.pdf);
      files.push({ file, label: `${label} · Versi ${versionNo} · ${d.kind} · ${d.orientation}`, sha256: d.sha256, bytes: d.byteSize, pages: d.pageCount, source: "arsip final (byte persis)" });
    }
    return v;
  }

  // 1) Pelatihan 4 jenis.
  const t = await fx.buildTraining({
    name: "Pelatihan Kepemimpinan Pengawas Angkatan Sintetis",
    start: wib(-3),
    end: wib(-1),
    participants: Array.from({ length: 8 }, (_, i) => ({ key: `p${i}`, name: `Peserta Arsip ${String.fromCharCode(65 + i)}`, nip: i % 3 === 0 ? null : `1990${String(1 + i).padStart(2, "0")}012099031${String(i).padStart(3, "0")}` })),
    teachers: [{ key: "g1", name: "Pengajar Arsip Satu" }, { key: "g2", name: "Pengajar Arsip Dua" }],
    sessions: [
      { key: "s1", date: wib(-3), start: "08:00", end: "10:00", title: "Kepemimpinan Pelayanan", teachers: ["g1"] },
      { key: "s2", date: wib(-2), start: "08:00", end: "10:00", title: "Manajemen Kinerja", teachers: ["g2"] },
      { key: "s3", date: wib(-1), start: "13:00", end: "15:00", title: "Etika Publik", teachers: ["g1", "g2"] },
    ],
    forceOpen: true,
  });
  await acts.enableAuxForm(t.id, "SEMINAR_KIT", actor);
  await acts.enableAuxForm(t.id, "CHECKIN", actor);
  await acts.saveKitConfig(t.id, null, [{ label: "Tas pelatihan" }, { label: "Buku catatan" }, { label: "Pulpen" }], actor);
  await acts.setCheckinLocation(t.id, "Wisma Diklat Sintetis Blok Melati", actor);
  const kw = await acts.setAuxWindow(t.id, "SEMINAR_KIT", { startDate: wib(-3), startTime: "07:00", endDate: wib(-3), endTime: "09:00", reason: "Jadwal" }, actor);
  const cw = await acts.setAuxWindow(t.id, "CHECKIN", { startDate: wib(-4), startTime: "14:00", endDate: wib(-3), endTime: "09:00", reason: "Jadwal" }, actor);
  const forms = await db().attendanceForm.findMany({ where: { activityId: t.id }, select: { id: true, formType: true, token: true } });
  const kit = forms.find((f) => f.formType === "SEMINAR_KIT")!;
  const chk = forms.find((f) => f.formType === "CHECKIN")!;
  await acts.setGatePolicy(t.id, kw.sessionId, kit.id, { mode: "PAKSA_BUKA", reason: "Contoh" }, actor);
  await acts.setGatePolicy(t.id, cw.sessionId, chk.id, { mode: "PAKSA_BUKA", reason: "Contoh" }, actor);
  const k1 = await publicState(kit.token);
  for (const [i, e] of ["p0", "p1", "p2"].entries()) await sign(kit.token, kw.sessionId, t.entries[e]!, { kit: { versionId: k1.kit!.versionId, items: k1.kit!.items.slice(0, i + 1).map((x) => x.id) } });
  await acts.saveKitConfig(t.id, 1, [...k1.kit!.items.map((x) => ({ id: x.id, label: x.label })), { label: "Flashdisk materi pelatihan" }], actor);
  const k2 = await publicState(kit.token);
  for (const e of ["p3", "p4"]) await sign(kit.token, kw.sessionId, t.entries[e]!, { kit: { versionId: k2.kit!.versionId, items: k2.kit!.items.map((x) => x.id) } });
  for (const e of ["p0", "p1", "p5"]) await sign(chk.token, cw.sessionId, t.entries[e]!);
  for (const [s, ents] of [["s1", ["p0", "p1", "p2", "p3", "p4", "p5"]], ["s2", ["p0", "p2", "p4", "p6"]], ["s3", ["p1", "p3"]]] as const) for (const e of ents) await sign(t.tokens.PESERTA!, t.sessions[s]!, t.entries[e]!);
  for (const [s, g] of [["s1", "g1"], ["s2", "g2"], ["s3", "g1"]] as const) await sign(t.tokens.PENGAJAR!, t.sessions[s]!, t.entries[g]!);
  // Satu catatan dibatalkan (tidak dicetak; tercatat sebagai referensi manifest).
  const voidMe = await db().attendanceRecord.findFirstOrThrow({ where: { activityId: t.id, formType: "PESERTA", sessionId: t.sessions.s2!, rosterEntryId: t.entries.p6! } });
  await voidAttendanceRecord(t.id, { recordId: voidMe.id, reasonCode: "SALAH_NAMA" }, actor);
  for (const s of ["s1", "s2", "s3"]) for (const f of ["PESERTA", "PENGAJAR"]) await acts.setGatePolicy(t.id, t.sessions[s]!, t.formIds[f]!, { mode: "IKUTI_JADWAL" }, actor);
  await acts.setGatePolicy(t.id, kw.sessionId, kit.id, { mode: "IKUTI_JADWAL" }, actor);
  await acts.setGatePolicy(t.id, cw.sessionId, chk.id, { mode: "IKUTI_JADWAL" }, actor);
  await finalize(t.id, "Contoh finalisasi pelatihan 4 jenis");
  const v1 = await exportVersion(t.id, 1, "M7_Pelatihan-4-Jenis", "Pelatihan 4 jenis");
  add("B1 Pelatihan 4 jenis = 8 dokumen", v1.docCount === 8, `${v1.docCount}`);
  const v1Sha = v1.documents.map((d) => d.sha256);
  const man = await db().documentArchiveVersion.findFirstOrThrow({ where: { activityId: t.id, versionNo: 1 } });
  add("B2 Manifest privat tanpa PII & mereferensikan catatan dibatalkan", !/Peserta Arsip|data:image|\d{18}/.test(JSON.stringify(man.manifest)) && (man.manifest as { records: { voided: number } }).records.voided === 1, `voided=${(man.manifest as { records: { voided: number } }).records.voided}`);
  await writeFile(path.join(OUT, "M7_Pelatihan-4-Jenis_v1_manifest.json"), JSON.stringify({ catatan: "Manifest arsip SINTETIS (privat; tidak dicetak).", manifestSha256: man.manifestSha256, manifest: man.manifest }, null, 2));

  // Buka Kembali → koreksi individual → finalisasi ulang (v2).
  await acts.reopenActivity(t.id, await version(t.id), "Koreksi kehadiran Peserta Arsip G", "BUKA", actor);
  const g = await createGrant(t.id, { formType: "PESERTA", sessionId: t.sessions.s2!, rosterEntryId: t.entries.p6!, reason: "Isi ulang setelah salah nama", validHours: 6 }, actor);
  await submitCorrection({ token: new URL(g.link).pathname.split("/").pop()!, idempotencyKey: randomUUID(), signature: fx.signatureDataUrl(n++) });
  await finalize(t.id, "Finalisasi ulang setelah koreksi");
  const v2 = await exportVersion(t.id, 2, "M7_Pelatihan-4-Jenis", "Pelatihan 4 jenis (sesudah dibuka kembali)");
  const ov = await archive.archiveOverview(t.id);
  add("B3 Versi lama utuh setelah finalisasi ulang (byte sama) & berstatus Digantikan", ov.versions.find((x) => x.versionNo === 1)!.documents.every((d, i) => d.sha256 === v1Sha[i]) && ov.versions.find((x) => x.versionNo === 1)!.state === "DIGANTIKAN" && v2.state === "BERLAKU", "v1 tetap");
  add("B4 Versi 2 berbeda dari versi 1 (catatan koreksi tercetak)", v2.documents.find((d) => d.kind === "PESERTA" && d.orientation === "portrait")!.sha256 !== v1.documents.find((d) => d.kind === "PESERTA" && d.orientation === "portrait")!.sha256, "Peserta berubah");

  // 2) Pelatihan 2 jenis & 3) nonpelatihan.
  const t2 = await fx.buildTraining({ name: "Pelatihan Penulisan Naskah Dinas Sintetis", start: wib(-1), end: wib(-1), participants: [{ key: "a", name: "Peserta Naskah A" }, { key: "b", name: "Peserta Naskah B" }], teachers: [{ key: "g", name: "Pengajar Naskah" }], sessions: [{ key: "s", date: wib(-1), start: "08:00", end: "10:00", title: "Tata Naskah", teachers: ["g"] }], forceOpen: true });
  await sign(t2.tokens.PESERTA!, t2.sessions.s!, t2.entries.a!);
  await sign(t2.tokens.PENGAJAR!, t2.sessions.s!, t2.entries.g!);
  for (const f of ["PESERTA", "PENGAJAR"]) await acts.setGatePolicy(t2.id, t2.sessions.s!, t2.formIds[f]!, { mode: "IKUTI_JADWAL" }, actor);
  await finalize(t2.id, "Contoh pelatihan 2 jenis");
  add("B5 Pelatihan 2 jenis = 4 dokumen", (await exportVersion(t2.id, 1, "M7_Pelatihan-2-Jenis", "Pelatihan 2 jenis")).docCount === 4, "4");
  const u = await fx.buildNonTraining({ name: "Rapat Koordinasi Arsip Sintetis", start: wib(-1), end: wib(-1), mode: "SEKALI", startTime: "09:00", endTime: "11:00", participants: [{ key: "a", name: "Peserta Rapat A" }, { key: "b", name: "Peserta Rapat B" }], forceOpen: true });
  const us = Object.values(u.sessions)[0]!;
  await sign(u.tokens.UMUM!, us, u.entries.a!);
  await acts.setGatePolicy(u.id, us, u.formIds.UMUM!, { mode: "IKUTI_JADWAL" }, actor);
  await finalize(u.id, "Contoh nonpelatihan");
  add("B6 Nonpelatihan = 2 dokumen", (await exportVersion(u.id, 1, "M7_Nonpelatihan", "Nonpelatihan")).docCount === 2, "2");

  // 4) M8: Mode Uji Coba dipensiunkan — PDF BARU tidak pernah bertanda, termasuk untuk data lama yang masih bertanda
  //    (penanda lama diset langsung di DB uji untuk simulasi). Data lama bertanda tetap tidak dapat difinalisasi.
  const tr = await fx.buildNonTraining({ name: "Simulasi Data Lama Bertanda Sintetis", start: wib(0), end: wib(0), mode: "SEKALI", participants: [{ key: "a", name: "Peserta Simulasi A" }, ...Array.from({ length: 39 }, (_, i) => ({ key: `x${i}`, name: `Peserta Simulasi ${String(i + 2).padStart(2, "0")}` }))], forceOpen: true });
  await sign(tr.tokens.UMUM!, Object.values(tr.sessions)[0]!, tr.entries.a!);
  await db().$executeRaw`UPDATE "activity" SET "trial_marked_at" = now(), "trial_source" = 'PO_AUTHORIZATION', "trial_reason" = 'Data lama (simulasi uji)' WHERE "id" = ${tr.id}::uuid`;
  for (const o of ["portrait", "landscape"] as const) {
    const out = await docs.generateActivityDocument(tr.id, "UMUM", o, actor);
    const tx = await textOf(out.pdf);
    add(`C1 PDF baru ${o} TANPA penanda uji coba (data lama bertanda)`, tx.pages >= 1 && tx.marks.every((m) => m === 0), `${tx.pages} hal; bertanda ${tx.marks.filter(Boolean).length}/${tx.pages}`);
  }
  add("C2 Data lama bertanda uji coba tidak dapat difinalisasi", (await acts.finalizationReadiness(tr.id)).blockers.some((b) => b.code === "TRIAL"), "TRIAL");

  // Render halaman 1 (PNG) untuk review visual.
  const browser = await chromium.launch();
  for (const f of files.filter((x) => /Portrait|Landscape/.test(x.file) && (/_v1_|Uji-Coba/.test(x.file)))) {
    const pdf = await readFile(path.join(OUT, f.file));
    const page = await (await browser.newContext()).newPage();
    await page.route("https://pdfjs.local/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p === "/doc.pdf") return route.fulfill({ body: pdf, contentType: "application/pdf" });
      if (p === "/index.html") return route.fulfill({ body: "<!doctype html><html><body></body></html>", contentType: "text/html" });
      return route.fulfill({ body: await readFile(path.join(ROOT, "node_modules", "pdfjs-dist", "build", path.basename(p))), contentType: "text/javascript" });
    });
    await page.goto("https://pdfjs.local/index.html");
    const png: string = await page.evaluate(async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const lib: any = await import("https://pdfjs.local/pdf.min.mjs" as string);
      lib.GlobalWorkerOptions.workerSrc = "https://pdfjs.local/pdf.worker.min.mjs";
      const d = await lib.getDocument({ url: "https://pdfjs.local/doc.pdf" }).promise;
      const p = await d.getPage(1);
      const vp = p.getViewport({ scale: 1.25 });
      const cv = document.createElement("canvas");
      cv.width = Math.ceil(vp.width);
      cv.height = Math.ceil(vp.height);
      const g = cv.getContext("2d")!;
      g.fillStyle = "#fff";
      g.fillRect(0, 0, cv.width, cv.height);
      await p.render({ canvasContext: g, viewport: vp }).promise;
      return cv.toDataURL("image/png");
    });
    await page.context().close();
    await writeFile(path.join(RENDER, f.file.replace(/\.pdf$/, "_hal-01.png")), Buffer.from(png.split(",")[1]!, "base64"));
  }
  await browser.close();
  await closeRenderer();
  await writeFile(path.join(OUT, "MANIFEST.json"), JSON.stringify({ catatan: "DATA SINTETIS — contoh PDF arsip final M7 untuk review PO. Bukan bukti kehadiran.", generatedAt: new Date().toISOString(), berkas: files, pemeriksaan: { total: checks.length, gagal: checks.filter((c) => !c.ok).length } }, null, 2));
  console.warn(`\nRingkasan: ${files.length} PDF, ${checks.length} pemeriksaan, FAIL=${checks.filter((c) => !c.ok).length}`);
  await db().$disconnect();
  if (checks.some((c) => !c.ok)) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
