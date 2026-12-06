/**
 * M9.4 (WP-8) — Pengukuran performa skala dokumen, Monitoring Matriks 1/5/30 sesi,
 * finalisasi snapshot, konkurensi absensi+monitoring, dan perbandingan layout PDF
 * terhadap baseline server-side M6/M7.
 *
 * Hanya berjalan pada database uji `absen_test` dengan 100% DATA SINTETIS.
 */
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { PDFDocument } from "pdf-lib";
import {
  createDraft,
  enableAuxForm,
  getActivity,
  saveKitConfig,
  setAuxWindow,
  setCheckinLocation,
  setGatePolicy,
  setNonTrainingSchedule,
  setOptions,
  updateInfo,
  type Actor,
} from "@/modules/activities";
import type { CategoryCode } from "@/modules/activities/client";
import { finalizeActivitySnapshot } from "@/modules/archive";
import { publicState, submitAttendance } from "@/modules/attendance";
import {
  buildOperationalDocumentStepwise,
  documentPrintCss,
  generateActivityDocument,
  loadDocumentSnapshot,
  loadKop,
  loadPrintMeta,
  loadPrintSections,
  loadPrintSignatureBatch,
  PRINT_SIGNATURE_BATCH_MAX,
  type DocumentKind,
  type Orientation,
} from "@/modules/documents";
import { pngDataUri } from "@/modules/documents/infrastructure/html-template";
import { activityMonitoring } from "@/modules/monitoring";
import { db } from "@/shared/db";
import { administrativeSortKey, nameSortKey, SORT_KEY_VERSION } from "@/shared/domain/administrative-sort";
import { assertResetAllowed, parseLocalTarget } from "./lib/db-guard";
import { resetTestDatabase } from "./reset-test-db";
import { actor, buildTraining, publishActivity, signatureDataUrl, signaturePng, wipeAll } from "../tests/support/attendance-fixtures";

const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
const EVIDENCE_DIR = path.resolve(process.cwd(), "..", "..", "evidence", "m9.4");
const SAMPLES_DIR = path.join(EVIDENCE_DIR, "samples");

type ScaleMetric = {
  scenario: string;
  participants: number;
  sessions: number;
  signaturesTarget: number;
  metaMs: number;
  metaPayloadBytes: number;
  sectionRequests: number;
  sectionLoadMs: number;
  maxSectionPayloadBytes: number;
  sigBatches: number;
  sigLoadMs: number;
  maxSigPayloadBytes: number;
  sigCount: number;
  finalizeMs: number;
  manifestBytes: number;
  stagingRows: number;
  binaryArchiveRows: number;
  binaryBlobRows: number;
  monitoringDuringMs: number;
  rssMb: number;
  heapUsedMb: number;
};

/** Seed massal sintetis cepat langsung ke DB uji (hanya untuk skala 300 / 1.000 / 3.174 peserta). */
async function seedScaledTraining(opts: {
  name: string;
  participants: number;
  sessions: number;
  signedRatio: number;
  signedSessionsCap?: number;
}): Promise<{ id: string; firstSessionId: string; pesertaFormId: string; pesertaToken: string }> {
  const b = await buildTraining({
    name: opts.name,
    start: wib(-5),
    end: wib(-1),
    participants: [{ key: "p0", name: "Peserta Skala 0001", nip: "199001012099000001" }],
    teachers: [{ key: "g1", name: "Pengajar Skala Sintetis" }],
    sessions: Array.from({ length: opts.sessions }, (_, idx) => {
      const dayOffset = -Math.max(1, 5 - Math.floor(idx / 6));
      const slot = idx % 6;
      const sh = String(8 + slot).padStart(2, "0");
      const eh = String(8 + slot).padStart(2, "0");
      return {
        key: `s${idx + 1}`,
        date: wib(dayOffset),
        start: `${sh}:00`,
        end: `${eh}:45`,
        title: `Mata Pelatihan Skala ${idx + 1}`,
        teachers: ["g1"],
      };
    }),
    forceOpen: false,
  });

  const pesertaFormId = b.formIds.PESERTA!;
  const sessionIds = Object.values(b.sessions);
  const firstEntry = await db().rosterEntry.findUniqueOrThrow({ where: { id: b.entries.p0! } });

  // Bulk insert roster_entry dalam batch 1.000 (mulai dari peserta ke-2 karena ke-1 sudah dibuat saat publikasi)
  const rosterData = [];
  for (let i = 1; i < opts.participants; i++) {
    const id = randomUUID();
    const fullName = `Peserta Skala ${String(i + 1).padStart(4, "0")}`;
    const nip = `199001012099${String(i + 1).padStart(6, "0")}`;
    const sortKey = administrativeSortKey({
      id,
      name: fullName,
      nip,
      kind: "INTERNAL",
      positionTitle: "Analis Sintetis",
      positionLevel: "NON_ESELON",
      rankGrade: "III/b",
      birthDate: "1990-01-01",
    });
    rosterData.push({
      id,
      activityId: b.id,
      formId: pesertaFormId,
      formType: "PESERTA" as const,
      origin: "MANUAL" as const,
      personKind: firstEntry.personKind,
      snapName: fullName,
      snapNip: nip,
      snapPositionTitle: "Analis Sintetis",
      workUnitId: firstEntry.workUnitId,
      snapUnitName: firstEntry.snapUnitName,
      snapPositionLevel: "NON_ESELON" as const,
      snapLevelSource: "AUTO" as const,
      snapRankScheme: "PNS" as const,
      snapRankGrade: "III/b",
      sortKey,
      nameSortKey: nameSortKey(fullName),
      sortKeyVersion: SORT_KEY_VERSION,
    });
  }
  for (let i = 0; i < rosterData.length; i += 1000) {
    await db().rosterEntry.createMany({ data: rosterData.slice(i, i + 1000) });
  }
  const allRoster = [
    {
      id: firstEntry.id,
      snapName: firstEntry.snapName,
      snapNip: firstEntry.snapNip,
      snapPositionTitle: firstEntry.snapPositionTitle,
      snapUnitName: firstEntry.snapUnitName,
    },
    ...rosterData,
  ];

  // Bulk insert attendance_signature + attendance_record tervalidasi (hash integritas asli!)
  const { integrityHash } = await import("@/modules/attendance");
  const { createHash } = await import("node:crypto");
  const pngSample = signaturePng(42);
  const pngSha = createHash("sha256").update(pngSample).digest("hex");
  const sessionsMeta = await db().session.findMany({ where: { id: { in: sessionIds } }, orderBy: { startsAt: "asc" } });
  const signCount = Math.round(opts.participants * opts.signedRatio);
  const targetSessions = opts.signedSessionsCap ? sessionsMeta.slice(0, opts.signedSessionsCap) : sessionsMeta;

  for (const s of targetSessions) {
    const sigBatch = [];
    const recBatch = [];
    const now = new Date(s.startsAt.getTime() + 60_000);
    const sDate = s.localDate.toISOString().slice(0, 10);
    const eDate = s.endLocalDate.toISOString().slice(0, 10);
    for (let i = 0; i < signCount; i++) {
      const e = allRoster[i]!;
      const sigId = randomUUID();
      const recId = randomUUID();
      sigBatch.push({
        id: sigId,
        png: new Uint8Array(pngSample),
        width: 600,
        height: 200,
        byteSize: pngSample.length,
        sha256: pngSha,
        inkPixels: 1500,
      });
      const iHash = integrityHash({
        id: recId,
        activityId: b.id,
        formId: pesertaFormId,
        formType: "PESERTA",
        sessionId: s.id,
        rosterEntryId: e.id,
        assignmentId: null,
        recordedAt: now,
        snapName: e.snapName,
        snapNip: e.snapNip,
        snapPositionTitle: e.snapPositionTitle,
        snapUnitName: e.snapUnitName,
        sessionDate: sDate,
        sessionEndDate: eDate,
        sessionStart: s.startTime,
        sessionEnd: s.endTime,
        sessionTitle: s.title,
        viaOther: false,
        signatureSha256: pngSha,
      });
      recBatch.push({
        id: recId,
        activityId: b.id,
        formId: pesertaFormId,
        formType: "PESERTA" as const,
        sessionId: s.id,
        rosterEntryId: e.id,
        assignmentId: null,
        signatureId: sigId,
        status: "ACTIVE" as const,
        recordedAt: now,
        idempotencyKey: randomUUID(),
        payloadSha256: createHash("sha256").update(recId).digest("hex"),
        snapName: e.snapName,
        snapNip: e.snapNip,
        snapPositionTitle: e.snapPositionTitle,
        snapUnitName: e.snapUnitName,
        sessionDate: s.localDate,
        sessionEndDate: s.endLocalDate,
        sessionStart: s.startTime,
        sessionEnd: s.endTime,
        sessionTitle: s.title,
        integritySha256: iHash,
        integrityVersion: 1,
      });
      if (sigBatch.length >= 500) {
        await db().attendanceSignature.createMany({ data: sigBatch });
        await db().attendanceRecord.createMany({ data: recBatch });
        sigBatch.length = 0;
        recBatch.length = 0;
      }
    }
    if (sigBatch.length > 0) {
      await db().attendanceSignature.createMany({ data: sigBatch });
      await db().attendanceRecord.createMany({ data: recBatch });
    }
  }

  return { id: b.id, firstSessionId: sessionsMeta[0]!.id, pesertaFormId, pesertaToken: b.tokens.PESERTA! };
}

async function measureScenario(opts: {
  scenario: string;
  participants: number;
  sessions: number;
  signedRatio: number;
  loadOnlyFirstSection?: boolean;
}): Promise<ScaleMetric> {
  await wipeAll();
  const seeded = await seedScaledTraining({
    name: `Uji Skala ${opts.scenario}`,
    participants: opts.participants,
    sessions: opts.sessions,
    signedRatio: opts.signedRatio,
  });

  // 1. Meta
  const tMeta0 = performance.now();
  const meta = await loadPrintMeta({ activityId: seeded.id, source: "live", kind: "PESERTA", orientation: "portrait" }, actor as Actor);
  const metaMs = Math.round(performance.now() - tMeta0);
  const metaPayloadBytes = Buffer.byteLength(JSON.stringify(meta));

  // 2. Sections (dalam chunk <= 3.500 baris atau 1 bagian untuk 3.174×30)
  const targetSections = opts.loadOnlyFirstSection ? [meta.sections[0]!] : meta.sections;
  const chunks: string[][] = [];
  let cur: string[] = [];
  let rowsAcc = 0;
  for (const s of targetSections) {
    if (cur.length > 0 && rowsAcc + s.rowCount > 3500) {
      chunks.push(cur);
      cur = [];
      rowsAcc = 0;
    }
    cur.push(s.key);
    rowsAcc += s.rowCount;
  }
  if (cur.length) chunks.push(cur);

  let sectionLoadMs = 0;
  let maxSectionPayloadBytes = 0;
  const sigIds: string[] = [];
  for (const ch of chunks) {
    const t0 = performance.now();
    const res = await loadPrintSections({ activityId: seeded.id, source: "live", kind: "PESERTA", orientation: "portrait", sectionKeys: ch });
    sectionLoadMs += performance.now() - t0;
    maxSectionPayloadBytes = Math.max(maxSectionPayloadBytes, Buffer.byteLength(JSON.stringify(res)));
    for (const id of res.signatureRecordIds) sigIds.push(id);
  }

  // 3. Signature batches + concurrent monitoring probe
  let sigLoadMs = 0;
  let maxSigPayloadBytes = 0;
  let sigBatches = 0;
  const tMon0 = performance.now();
  const monPromise = activityMonitoring(seeded.id, { formType: "PESERTA", view: "matrix", page: 1, colPage: 1 });
  for (let i = 0; i < sigIds.length; i += PRINT_SIGNATURE_BATCH_MAX) {
    const batch = sigIds.slice(i, i + PRINT_SIGNATURE_BATCH_MAX);
    const t0 = performance.now();
    const res = await loadPrintSignatureBatch({ activityId: seeded.id, source: "live", kind: "PESERTA", recordIds: batch });
    sigLoadMs += performance.now() - t0;
    maxSigPayloadBytes = Math.max(maxSigPayloadBytes, Buffer.byteLength(JSON.stringify(res)));
    sigBatches++;
  }
  await monPromise;
  const monitoringDuringMs = Math.round(performance.now() - tMon0);

  // 4. Snapshot finalization
  const v = (await getActivity(seeded.id)).version;
  const tFin0 = performance.now();
  await finalizeActivitySnapshot(seeded.id, { version: v, reason: `Finalisasi skala ${opts.scenario}`, confirm: "FINAL", requestKey: randomUUID() }, actor as Actor);
  const finalizeMs = Math.round(performance.now() - tFin0);

  const ver = await db().documentArchiveVersion.findFirstOrThrow({ where: { activityId: seeded.id }, select: { manifest: true } });
  const manifestBytes = Buffer.byteLength(JSON.stringify(ver.manifest));
  const [stagingRows, binaryArchiveRows, binaryBlobRows] = await Promise.all([
    db().finalizationStaging.count(),
    db().documentArchive.count(),
    db().documentArchiveBlob.count(),
  ]);
  const mem = process.memoryUsage();
  return {
    scenario: opts.scenario,
    participants: opts.participants,
    sessions: opts.sessions,
    signaturesTarget: sigIds.length,
    metaMs,
    metaPayloadBytes,
    sectionRequests: chunks.length,
    sectionLoadMs: Math.round(sectionLoadMs),
    maxSectionPayloadBytes,
    sigBatches,
    sigLoadMs: Math.round(sigLoadMs),
    maxSigPayloadBytes,
    sigCount: sigIds.length,
    finalizeMs,
    manifestBytes,
    stagingRows,
    binaryArchiveRows,
    binaryBlobRows,
    monitoringDuringMs,
    rssMb: Math.round(mem.rss / 1048576),
    heapUsedMb: Math.round(mem.heapUsed / 1048576),
  };
}

/** Perbandingan struktural PDF Browser Print (Chromium print-to-PDF) vs Baseline Server-side M6/M7 untuk 9 jenis dokumen. */
async function verifyLayoutAndGenerateSamples() {
  mkdirSync(SAMPLES_DIR, { recursive: true });
  await wipeAll();
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  const kop = await loadKop();
  const kopUri = pngDataUri(kop.bytes);
  const results: Array<{
    docName: string;
    orientation: Orientation;
    baselinePages: number;
    browserPrintPages: number;
    pageMatch: boolean;
    baselineBytes: number;
    browserPrintBytes: number;
    sizePt: string;
    sampleFile: string;
  }> = [];
  let trainingSnapshotBytes = 0;
  let trainingBinaryBytes = 0;

  try {
    // Seed 1 pelatihan lengkap (multi-hari, Peserta, Pengajar, Seminar Kit, Check-in)
    const tr = await buildTraining({
      name: "Pelatihan Kepemimpinan Sintetis M94",
      start: wib(-2),
      end: wib(-1),
      participants: Array.from({ length: 18 }, (_, i) => ({
        key: `p${i + 1}`,
        name: `Peserta Sintetis ${String(i + 1).padStart(2, "0")}`,
        nip: `19900101209901${String(i + 1).padStart(4, "0")}`,
        position: "Analis Kebijakan Ahli Muda",
        institution: "Pusbangkom SDM Legislatif",
      })),
      teachers: [
        { key: "g1", name: "Dr. Widyaiswara Sintetis Satu", nip: "197505052000031001", position: "Widyaiswara Ahli Utama", institution: "Pusbangkom SDM Legislatif" },
        { key: "g2", name: "Narasumber Eksternal Sintetis", nip: null, position: "Praktisi Pemerintahan", institution: "Lembaga Kajian Sintetis" },
      ],
      sessions: [
        { key: "s1", date: wib(-2), start: "08:00", end: "10:15", title: "Kebijakan Legislatif Modern", teachers: ["g1"] },
        { key: "s2", date: wib(-2), start: "10:30", end: "12:00", title: "Tata Kelola Administrasi Digital", teachers: ["g1", "g2"] },
        { key: "s3", date: wib(-1), start: "08:30", end: "10:30", title: "Studi Kasus Implementasi", teachers: ["g2"] },
      ],
      forceOpen: true,
    });
    await enableAuxForm(tr.id, "SEMINAR_KIT", actor);
    await enableAuxForm(tr.id, "CHECKIN", actor);
    await saveKitConfig(tr.id, null, [{ label: "Tas Pelatihan" }, { label: "Modul Cetak" }, { label: "ID Card & Lanyard" }], actor);
    await setCheckinLocation(tr.id, "Wisma Pusbangkom Sintetis", actor);
    const kw = await setAuxWindow(tr.id, "SEMINAR_KIT", { startDate: wib(-2), startTime: "07:00", endDate: wib(-2), endTime: "09:00", reason: "Sampel" }, actor);
    const cw = await setAuxWindow(tr.id, "CHECKIN", { startDate: wib(-3), startTime: "14:00", endDate: wib(-2), endTime: "09:00", reason: "Sampel" }, actor);
    const auxForms = await db().attendanceForm.findMany({ where: { activityId: tr.id, formType: { in: ["SEMINAR_KIT", "CHECKIN"] } } });
    const kitForm = auxForms.find((f) => f.formType === "SEMINAR_KIT")!;
    const chkForm = auxForms.find((f) => f.formType === "CHECKIN")!;
    await setGatePolicy(tr.id, kw.sessionId, kitForm.id, { mode: "PAKSA_BUKA", reason: "Sampel" }, actor);
    await setGatePolicy(tr.id, cw.sessionId, chkForm.id, { mode: "PAKSA_BUKA", reason: "Sampel" }, actor);
    const kitSt = await publicState(kitForm.token);
    let sd = 100;
    for (let i = 1; i <= 14; i++) {
      await submitAttendance({ token: tr.tokens.PESERTA!, sessionId: tr.sessions.s1!, entryId: tr.entries[`p${i}`]!, idempotencyKey: randomUUID(), signature: signatureDataUrl(sd++) });
      if (i <= 10) await submitAttendance({ token: kitForm.token, sessionId: kw.sessionId, entryId: tr.entries[`p${i}`]!, idempotencyKey: randomUUID(), signature: signatureDataUrl(sd++), kit: { versionId: kitSt.kit!.versionId, items: kitSt.kit!.items.slice(0, i % 2 === 0 ? 3 : 2).map((x) => x.id) } });
      if (i <= 12) await submitAttendance({ token: chkForm.token, sessionId: cw.sessionId, entryId: tr.entries[`p${i}`]!, idempotencyKey: randomUUID(), signature: signatureDataUrl(sd++) });
    }
    await submitAttendance({ token: tr.tokens.PENGAJAR!, sessionId: tr.sessions.s1!, entryId: tr.entries.g1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(sd++) });
    await submitAttendance({ token: tr.tokens.PENGAJAR!, sessionId: tr.sessions.s2!, entryId: tr.entries.g2!, idempotencyKey: randomUUID(), signature: signatureDataUrl(sd++) });

    const renderBrowserPrintHtml = async (activityId: string, kind: DocumentKind, orientation: Orientation) => {
      const secRes = await loadPrintSections({ activityId, source: "live", kind, orientation });
      const sigMap = new Map<string, { dataUri: string; viewBox: { top: number; right: number; bottom: number; left: number } | null }>();
      for (let i = 0; i < secRes.signatureRecordIds.length; i += PRINT_SIGNATURE_BATCH_MAX) {
        const batch = await loadPrintSignatureBatch({ activityId, source: "live", kind, recordIds: secRes.signatureRecordIds.slice(i, i + PRINT_SIGNATURE_BATCH_MAX) });
        for (const it of batch.items) sigMap.set(it.recordId, { dataUri: it.dataUri, viewBox: it.viewBox });
      }
      const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      const bodySections = secRes.sections
        .map((s) => {
          const cols = s.columns.map((c) => `<col style="width:${c.widthPct}%">`).join("");
          const th = s.columns.map((c) => `<th>${esc(c.header)}</th>`).join("");
          const idRows = s.identity.map((r) => `<tr><td class="label">${esc(r.label)}</td><td class="colon">:</td><td class="value">${esc(r.value)}</td></tr>`).join("");
          const rows = s.rows
            .map((r) => {
              const tds = s.columns
                .map((c) => {
                  if (c.key === "no") return `<td class="c">${r.no}</td>`;
                  if (c.key === "ttd") {
                    const sig = r.signatureRecordId ? sigMap.get(r.signatureRecordId) : undefined;
                    const vb = sig?.viewBox;
                    const crop = vb ? ` style="object-view-box: inset(${vb.top}px ${vb.right}px ${vb.bottom}px ${vb.left}px)"` : "";
                    return `<td class="ttd"><div class="sig">${sig ? `<img class="ink" alt="" src="${sig.dataUri}"${crop}>` : ""}</div></td>`;
                  }
                  if (c.key === "kit") {
                    const items = r.kit ?? [];
                    if (!items.length) return `<td class="l">-</td>`;
                    return `<td class="l kit">${items
                      .map(
                        (ki) =>
                          `<div class="ki"><svg class="cb" width="9" height="9" viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9" fill="#fff" stroke="#000" stroke-width="1"/>${ki.checked ? '<polyline points="2,5.2 4.2,7.4 8,2.6" fill="none" stroke="#000" stroke-width="1.4"/>' : ""}</svg><span>${esc(ki.label)}</span></div>`,
                      )
                      .join("")}</td>`;
                  }
                  const val = r.cells[c.key] ?? "-";
                  const nw = c.nowrap && (c.nowrapMaxChars === undefined || val.length <= c.nowrapMaxChars);
                  return `<td class="${[c.align === "center" ? "c" : "l", nw ? "nowrap" : ""].filter(Boolean).join(" ")}">${esc(val)}</td>`;
                })
                .join("");
              return `<tr>${tds}</tr>`;
            })
            .join("");
          return `<section class="section"><img class="kop" alt="Kop" src="${kopUri}"><h1 class="title">${esc(s.title ?? "DAFTAR HADIR")}</h1><table class="identity"><tbody>${idRows}</tbody></table><table class="grid"><colgroup>${cols}</colgroup><thead><tr>${th}</tr></thead><tbody>${rows}</tbody></table>${s.note ? `<p class="note">${esc(s.note)}</p>` : ""}</section>`;
        })
        .join("\n");
      return `<!doctype html><html lang="id"><head><meta charset="utf-8"><style>${documentPrintCss(orientation)}</style></head><body><svg width="0" height="0" style="position:absolute"><filter id="ink" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -0.2126 -0.7152 -0.0722 1 0"/></filter></svg>${bodySections}</body></html>`;
    };

    const compareDoc = async (docName: string, fileSlug: string, activityId: string, kind: DocumentKind, orientation: Orientation) => {
      process.env.PDF_ENGINE = "local";
      const base = await generateActivityDocument(activityId, kind, orientation, actor);
      process.env.PDF_ENGINE = "browser-print";
      const html = await renderBrowserPrintHtml(activityId, kind, orientation);
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: "load" });
      await page.emulateMedia({ media: "print" });
      const bpPdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, format: "A4", landscape: orientation === "landscape", displayHeaderFooter: false });
      await page.close();
      const baseDoc = await PDFDocument.load(base.pdf);
      const bpDoc = await PDFDocument.load(bpPdf);
      const sz = bpDoc.getPage(0).getSize();
      const sampleFile = `${fileSlug}_${orientation}.pdf`;
      writeFileSync(path.join(SAMPLES_DIR, sampleFile), bpPdf);
      results.push({
        docName,
        orientation,
        baselinePages: baseDoc.getPageCount(),
        browserPrintPages: bpDoc.getPageCount(),
        pageMatch: baseDoc.getPageCount() === bpDoc.getPageCount(),
        baselineBytes: base.pdf.length,
        browserPrintBytes: bpPdf.length,
        sizePt: `${Math.round(sz.width)}×${Math.round(sz.height)} pt`,
        sampleFile,
      });
      return base.pdf.length;
    };

    const b1p = await compareDoc("1. Daftar Hadir Peserta Pelatihan", "01_peserta_pelatihan", tr.id, "PESERTA", "portrait");
    const b1l = await compareDoc("1. Daftar Hadir Peserta Pelatihan", "01_peserta_pelatihan", tr.id, "PESERTA", "landscape");
    const b2p = await compareDoc("2. Daftar Hadir Pengajar Pelatihan", "02_pengajar_pelatihan", tr.id, "PENGAJAR", "portrait");
    const b2l = await compareDoc("2. Daftar Hadir Pengajar Pelatihan", "02_pengajar_pelatihan", tr.id, "PENGAJAR", "landscape");
    const b3p = await compareDoc("3. Daftar Penerimaan Seminar Kit", "03_seminar_kit", tr.id, "SEMINAR_KIT", "portrait");
    const b3l = await compareDoc("3. Daftar Penerimaan Seminar Kit", "03_seminar_kit", tr.id, "SEMINAR_KIT", "landscape");
    const b4p = await compareDoc("4. Daftar Check-in Wisma", "04_checkin_wisma", tr.id, "CHECKIN", "portrait");
    const b4l = await compareDoc("4. Daftar Check-in Wisma", "04_checkin_wisma", tr.id, "CHECKIN", "landscape");
    trainingBinaryBytes = b1p + b1l + b2p + b2l + b3p + b3l + b4p + b4l;
    // Tutup kembali gate sebelum finalisasi snapshot (aturan bisnis finalisasi wajib tetap dipenuhi)
    for (const sk of ["s1", "s2", "s3"]) {
      for (const fk of ["PESERTA", "PENGAJAR"]) {
        await setGatePolicy(tr.id, tr.sessions[sk]!, tr.formIds[fk]!, { mode: "IKUTI_JADWAL" }, actor);
      }
    }
    await setGatePolicy(tr.id, kw.sessionId, kitForm.id, { mode: "IKUTI_JADWAL" }, actor);
    await setGatePolicy(tr.id, cw.sessionId, chkForm.id, { mode: "IKUTI_JADWAL" }, actor);
    // Finalisasi snapshot untuk pelatihan 4-dokumen yang sama -> bandingkan ukuran penyimpanan secara langsung
    process.env.PDF_ENGINE = "browser-print";
    const trV = (await getActivity(tr.id)).version;
    await finalizeActivitySnapshot(tr.id, { version: trV, reason: "Uji perbandingan ukuran penyimpanan", confirm: "FINAL", requestKey: randomUUID() }, actor as Actor);
    const trVer = await db().documentArchiveVersion.findFirstOrThrow({ where: { activityId: tr.id }, select: { manifest: true } });
    trainingSnapshotBytes = Buffer.byteLength(JSON.stringify(trVer.manifest));

    const org = await db().organizerUnit.findFirstOrThrow({ where: { isActive: true }, select: { id: true } });
    const nonTrainingCats: Array<{ num: number; label: string; slug: string; code: CategoryCode; form?: string }> = [
      { num: 5, label: "5. Daftar Hadir Rapat Koordinasi", slug: "05_rapat_koordinasi", code: "RAPAT_KOORDINASI" },
      { num: 6, label: "6. Daftar Hadir Sosialisasi", slug: "06_sosialisasi", code: "SOSIALISASI" },
      { num: 7, label: "7. Daftar Hadir FGD", slug: "07_fgd", code: "FGD" },
      { num: 8, label: "8. Daftar Hadir Produksi Konten Pembelajaran", slug: "08_produksi_konten", code: "PRODUKSI_KONTEN" },
      { num: 9, label: "9. Daftar Hadir Kegiatan Lainnya", slug: "09_kegiatan_lainnya", code: "LAINNYA", form: "Workshop Internal Sintetis" },
    ];
    for (const c of nonTrainingCats) {
      const { id } = await createDraft({ createKey: randomUUID(), categoryCode: c.code }, actor);
      let v = (await getActivity(id)).version;
      v = (await updateInfo(id, v, { name: `${c.label.slice(3)} Sintetis M94`, organizerId: org.id, startDate: wib(-1), endDate: wib(-1), location: "Ruang Rapat Sintetis", ...(c.form ? { activityForm: c.form } : {}) }, null, actor)).version;
      await setOptions(id, v, { allowOther: true }, actor);
      v = (await getActivity(id)).version;
      v = (await setNonTrainingSchedule(id, v, { mode: "SEKALI", start: "09:00", end: "12:00" }, actor)).version;
      await publishActivity(id);
      const form = await db().attendanceForm.findFirstOrThrow({ where: { activityId: id, formType: "UMUM" } });
      const sess = await db().session.findFirstOrThrow({ where: { activityId: id, auxFormId: null } });
      await setGatePolicy(id, sess.id, form.id, { mode: "PAKSA_BUKA", reason: "Sampel" }, actor);
      for (let i = 1; i <= 5; i++) {
        await submitAttendance({
          token: form.token,
          sessionId: sess.id,
          entryId: null,
          other: { name: `Peserta ${c.code} ${i}`, nip: null, positionTitle: "Staf Sintetis", institution: "Instansi Sintetis" },
          idempotencyKey: randomUUID(),
          signature: signatureDataUrl(sd++),
        });
      }
      await compareDoc(c.label, c.slug, id, "UMUM", "portrait");
    }
  } finally {
    await browser.close();
  }
  return {
    layoutResults: results,
    storageComparison: {
      training4DocsSnapshotManifestBytes: trainingSnapshotBytes,
      training4DocsServerBinaryPdfBytes: trainingBinaryBytes,
      savingRatioPct: trainingBinaryBytes > 0 ? Math.round(((trainingBinaryBytes - trainingSnapshotBytes) / trainingBinaryBytes) * 1000) / 10 : 0,
    },
  };
}

async function main() {
  process.env.PDF_ENGINE = "browser-print";
  const target = parseLocalTarget(process.env.TEST_DATABASE_URL, "TEST_DATABASE_URL");
  assertResetAllowed(target.database);
  const resetDbName = await resetTestDatabase();
  process.env.DATABASE_URL = target.url;
  console.warn(`✔ Guard DB terverifikasi: "${resetDbName}" pada ${target.host}:${target.port}`);
  mkdirSync(EVIDENCE_DIR, { recursive: true });

  console.warn("=== 1. Skala Dokumen & Finalisasi Snapshot ===");
  const scaleResults: ScaleMetric[] = [];
  scaleResults.push(await measureScenario({ scenario: "Kecil (30 peserta × 1 sesi)", participants: 30, sessions: 1, signedRatio: 0.8 }));
  scaleResults.push(await measureScenario({ scenario: "Menengah (300 peserta × 1 sesi)", participants: 300, sessions: 1, signedRatio: 0.8 }));
  scaleResults.push(await measureScenario({ scenario: "Besar (1.000 peserta × 1 sesi)", participants: 1000, sessions: 1, signedRatio: 0.7 }));
  scaleResults.push(await measureScenario({ scenario: "Stress (3.174 peserta × 1 sesi)", participants: 3174, sessions: 1, signedRatio: 0.5 }));
  scaleResults.push(await measureScenario({ scenario: "Multi-hari (100 peserta × 5 sesi)", participants: 100, sessions: 5, signedRatio: 0.8 }));
  scaleResults.push(await measureScenario({ scenario: "Stress Multi-sesi (3.174 peserta × 30 sesi, cetak per bagian)", participants: 3174, sessions: 30, signedRatio: 0.1, loadOnlyFirstSection: true }));

  console.warn("=== 2. Monitoring Matriks 1, 5, dan 30 sesi (3.174 peserta) ===");
  const matrixResults: Array<{ sessions: number; p50Ms: number; maxMs: number; rows: number; cols: number }> = [];
  for (const sessCount of [1, 5, 30]) {
    await wipeAll();
    const seeded = await seedScaledTraining({ name: `Matriks ${sessCount} sesi`, participants: 3174, sessions: sessCount, signedRatio: 0.2, signedSessionsCap: Math.min(sessCount, 5) });
    const times: number[] = [];
    let rows = 0;
    let cols = 0;
    for (let r = 0; r < 5; r++) {
      const t0 = performance.now();
      const m = await activityMonitoring(seeded.id, { formType: "PESERTA", view: "matrix", page: 1, colPage: 1 });
      times.push(Math.round(performance.now() - t0));
      rows = m.matrix!.rows.length;
      cols = m.matrix!.columns.length;
    }
    times.sort((a, b) => a - b);
    matrixResults.push({ sessions: sessCount, p50Ms: times[2]!, maxMs: times[times.length - 1]!, rows, cols });
  }

  console.warn("=== 3. Perbandingan Layout 9 Jenis Dokumen & Sampel PDF Sintetis ===");
  const { layoutResults, storageComparison } = await verifyLayoutAndGenerateSamples();

  const summary = { generatedAt: new Date().toISOString(), scaleResults, matrixResults, layoutResults, storageComparison };
  writeFileSync(path.join(EVIDENCE_DIR, "m94-perf-layout-results.json"), JSON.stringify(summary, null, 2));
  console.warn(JSON.stringify(summary, null, 2));

  // Verify model parity check for sanity
  const checkSnap = await db().activity.findFirst({ where: { status: "DIPUBLIKASIKAN" }, select: { id: true } });
  if (checkSnap) {
    const ls = await loadDocumentSnapshot(checkSnap.id, "UMUM").catch(() => null);
    if (ls) await buildOperationalDocumentStepwise(ls.snapshot, "portrait");
  }
  await wipeAll();
  await db().$disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
