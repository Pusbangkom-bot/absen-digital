/**
 * Pengisian data SINTETIS (dipakai bersama UAT lokal `m8c-uat.ts` dan staging cloud `cloud/cloud-db.ts`).
 * Tidak mereset DB — pemanggil wajib menyiapkan DB kosong yang terverifikasi. Seluruh nama/NIP/TTD fiktif.
 * `withFinalization` membuat satu arsip final (butuh mesin PDF lokal); staging tanpa worker → false.
 * Kredensial admin acak ditulis ke berkas privat (mode 0600), tidak pernah dicetak.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface PopulateOptions {
  withFinalization: boolean;
  credentialFile: string;
  baseUrl: string;
  credentialNote: string;
}

export async function populateSynthetic(opts: PopulateOptions): Promise<void> {
  const wib = (d: number) => new Date(Date.now() + 7 * 3600_000 + d * 86_400_000).toISOString().slice(0, 10);
  const fx = await import("../../tests/support/attendance-fixtures");
  const acts = await import("../../src/modules/activities");
  const att = await import("../../src/modules/attendance");
  const archive = await import("../../src/modules/archive");
  const { setAdminCredentials } = await import("../../src/modules/auth");
  const { recordAudit } = await import("../../src/modules/audit");
  const { db } = await import("../../src/shared/db");
  const { actor } = fx;
  let n = 9000;
  const sign = (token: string, sessionId: string, entryId: string, extra: object = {}) => att.submitAttendance({ token, sessionId, entryId, idempotencyKey: randomUUID(), signature: fx.signatureDataUrl(n++), ...extra });
  const setCategory = (id: string, code: string) => db().$executeRaw`UPDATE "activity" SET "category_id" = (SELECT "id" FROM "activity_category" WHERE "code" = ${code}) WHERE "id" = ${id}::uuid`;
  const people = (prefix: string, k: number) => Array.from({ length: k }, (_, i) => ({ key: `${prefix}${i + 1}`, name: `${prefix === "p" ? "Peserta" : "Pengajar"} Sintetis ${String(i + 1).padStart(2, "0")}` }));

  // 1 QR — Rapat Koordinasi harian, 16 peserta, 5 sesi (skenario masukan PO §3.1, data sintetis).
  const rakor = await fx.buildNonTraining({ name: "Rapat Koordinasi Penyetaraan Dokumen (Sintetis)", start: wib(-1), end: wib(3), mode: "HARIAN", startTime: "08:00", endTime: "16:00", participants: people("p", 16) });
  await setCategory(rakor.id, "RAPAT_KOORDINASI");
  const rs = Object.values(rakor.sessions);
  await acts.setGatePolicy(rakor.id, rs[0]!, rakor.formIds.UMUM!, { mode: "PAKSA_BUKA", reason: "Data UAT" }, actor);
  for (const k of ["p1", "p2", "p3", "p4", "p5"]) await sign(rakor.tokens.UMUM!, rs[0]!, rakor.entries[k]!);
  await acts.setGatePolicy(rakor.id, rs[0]!, rakor.formIds.UMUM!, { mode: "IKUTI_JADWAL" }, actor);

  // 2 QR — Pelatihan Peserta + Pengajar (berlangsung hari ini, sesi pagi & siang).
  const t2 = await fx.buildTraining({
    name: "Pelatihan Penulisan Naskah Akademik (Sintetis)",
    start: wib(0),
    end: wib(1),
    participants: people("p", 12),
    teachers: people("g", 2),
    sessions: [
      { key: "s1", date: wib(0), start: "00:00", end: "23:59", title: "Kerangka Naskah", teachers: ["g1"] },
      { key: "s2", date: wib(1), start: "08:00", end: "11:00", title: "Teknik Sitasi", teachers: ["g2"] },
    ],
  });
  for (const k of ["p1", "p2", "p3"]) await sign(t2.tokens.PESERTA!, t2.sessions.s1!, t2.entries[k]!);

  // 3 QR — + Seminar Kit.
  const t3 = await fx.buildTraining({ name: "Pelatihan Analisis Kebijakan (Sintetis)", start: wib(1), end: wib(2), participants: people("p", 8), teachers: people("g", 1), sessions: [{ key: "s1", date: wib(1), start: "08:00", end: "12:00", title: "Kerangka Analisis", teachers: ["g1"] }] });
  await acts.enableAuxForm(t3.id, "SEMINAR_KIT", actor);
  await acts.saveKitConfig(t3.id, null, [{ label: "Tas pelatihan" }, { label: "Modul cetak" }, { label: "Alat tulis" }], actor);
  await acts.setAuxWindow(t3.id, "SEMINAR_KIT", { startDate: wib(1), startTime: "07:00", endDate: wib(1), endTime: "09:00", reason: "Atur jadwal" }, actor);

  // 4 QR — + Seminar Kit + Check-in.
  const t4 = await fx.buildTraining({ name: "Pelatihan Kepemimpinan Pengawas (Sintetis)", start: wib(0), end: wib(2), participants: people("p", 10), teachers: people("g", 2), sessions: [{ key: "s1", date: wib(0), start: "00:00", end: "23:59", title: "Kepemimpinan Adaptif", teachers: ["g1"] }, { key: "s2", date: wib(2), start: "08:00", end: "12:00", title: "Coaching", teachers: ["g2"] }] });
  await acts.enableAuxForm(t4.id, "SEMINAR_KIT", actor);
  await acts.enableAuxForm(t4.id, "CHECKIN", actor);
  await acts.saveKitConfig(t4.id, null, [{ label: "Tas pelatihan" }, { label: "Kaos" }], actor);
  await acts.setCheckinLocation(t4.id, "Wisma Sintetis Blok A", actor);
  await acts.setAuxWindow(t4.id, "SEMINAR_KIT", { startDate: wib(0), startTime: "00:00", endDate: wib(0), endTime: "23:59", reason: "Atur jadwal" }, actor);
  await acts.setAuxWindow(t4.id, "CHECKIN", { startDate: wib(0), startTime: "00:00", endDate: wib(1), endTime: "12:00", reason: "Atur jadwal" }, actor);

  // Alur tanda tangan → batal → hapus (Sosialisasi).
  const sos = await fx.buildNonTraining({ name: "Sosialisasi Tata Naskah Dinas (Sintetis)", start: wib(0), end: wib(0), mode: "SEKALI", startTime: "00:00", endTime: "23:59", participants: people("p", 3), forceOpen: true });
  await setCategory(sos.id, "SOSIALISASI");
  await sign(sos.tokens.UMUM!, Object.values(sos.sessions)[0]!, sos.entries.p1!);

  // Kegiatan Lainnya + Bentuk Kegiatan manual.
  const lain = await fx.buildNonTraining({ name: "Bimbingan Teknis Arsip Digital (Sintetis)", start: wib(4), end: wib(4), mode: "SEKALI", participants: people("p", 4) });
  await db().$executeRaw`UPDATE "activity" SET "activity_form" = 'Bimbingan Teknis', "category_id" = (SELECT "id" FROM "activity_category" WHERE "code" = 'LAINNYA') WHERE "id" = ${lain.id}::uuid`;

  // FINAL (arsip) — Buka Kembali/unduh arsip.
  const fin = await fx.buildNonTraining({ name: "FGD Evaluasi Program (Sintetis)", start: wib(-2), end: wib(-2), mode: "SEKALI", participants: people("p", 5), forceOpen: true });
  await setCategory(fin.id, "FGD");
  const fs = Object.values(fin.sessions)[0]!;
  for (const k of ["p1", "p2", "p3", "p4"]) await sign(fin.tokens.UMUM!, fs, fin.entries[k]!);
  await acts.setGatePolicy(fin.id, fs, fin.formIds.UMUM!, { mode: "IKUTI_JADWAL" }, actor);
  if (opts.withFinalization) {
    await archive.requestFinalization(fin.id, { version: (await acts.getActivity(fin.id)).version, reason: "Kegiatan selesai", confirm: "FINAL", requestKey: randomUUID() }, actor);
    await archive.runFinalizationOnce("uat-seed");
  }

  // M8 Final Recovery — skenario jadwal Seminar Kit: pelatihan TERPUBLIKASI, Seminar Kit aktif + 3 barang (Versi 3),
  // BELUM berjadwal; Check-in sudah berjadwal sendiri (kondisi laporan PO, data sintetis).
  const kitCase = await fx.buildTraining({ name: "Pelatihan Uji Jadwal Seminar Kit (Sintetis)", start: wib(1), end: wib(2), participants: people("p", 6), teachers: people("g", 1), sessions: [{ key: "s1", date: wib(1), start: "08:00", end: "12:00", title: "Materi Pembuka", teachers: ["g1"] }] });
  await acts.enableAuxForm(kitCase.id, "SEMINAR_KIT", actor);
  await acts.saveKitConfig(kitCase.id, null, [{ label: "Tas pelatihan" }], actor);
  const k1 = await db().kitVersionItem.findMany({ where: { version: { activityId: kitCase.id, versionNo: 1 } }, orderBy: { position: "asc" }, select: { itemId: true, label: true } });
  await acts.saveKitConfig(kitCase.id, 1, [...k1.map((i) => ({ id: i.itemId, label: i.label })), { label: "Modul cetak" }], actor);
  const k2 = await db().kitVersionItem.findMany({ where: { version: { activityId: kitCase.id, versionNo: 2 } }, orderBy: { position: "asc" }, select: { itemId: true, label: true } });
  await acts.saveKitConfig(kitCase.id, 2, [...k2.map((i) => ({ id: i.itemId, label: i.label })), { label: "Alat tulis" }], actor);
  await acts.enableAuxForm(kitCase.id, "CHECKIN", actor);
  await acts.setCheckinLocation(kitCase.id, "Wisma Sintetis Blok B", actor);
  await acts.setAuxWindow(kitCase.id, "CHECKIN", { startDate: wib(0), startTime: "14:00", endDate: wib(1), endTime: "10:00", reason: "Jadwal check-in" }, actor);

  // M8 Final Recovery — Monitoring Matriks: 1, 5, dan 30 sesi (16 peserta; separuh sesi sudah lewat dengan sebagian TTD).
  for (const total of [1, 5, 30]) {
    const past = Math.floor(total / 2);
    const m = await fx.buildTraining({
      name: `Pelatihan Monitoring ${total} Sesi (Sintetis)`,
      start: wib(-past),
      end: wib(total - past - 1),
      participants: people("p", 16),
      teachers: people("g", 2),
      sessions: Array.from({ length: total }, (_, i) => ({ key: `s${i + 1}`, date: wib(i - past), start: "08:00", end: "16:00", title: `Mata Pelatihan ${i + 1}`, teachers: [i % 2 ? "g2" : "g1"] })),
    });
    const sids = Object.values(m.sessions);
    for (let i = 0; i <= past && i < sids.length; i++) {
      for (const f of [m.formIds.PESERTA!, m.formIds.PENGAJAR!]) await acts.setGatePolicy(m.id, sids[i]!, f, { mode: "PAKSA_BUKA", reason: "Data UAT matriks" }, actor);
      for (let p = 1; p <= 16; p++) if ((p + i) % 3 !== 0) await sign(m.tokens.PESERTA!, sids[i]!, m.entries[`p${p}`]!);
      for (const f of [m.formIds.PESERTA!, m.formIds.PENGAJAR!]) await acts.setGatePolicy(m.id, sids[i]!, f, { mode: "IKUTI_JADWAL" }, actor);
    }
  }

  // Riwayat Aktivitas bervolume (lintas halaman) untuk uji Hapus Terpilih / Hapus Semua.
  const actions = ["activity.publish", "activity.gate.set", "document.download", "auth.login", "auth.logout", "attendance.void"];
  for (let i = 0; i < 140; i++) await recordAudit({ actorKind: "ADMIN", actorSessionId: "55555555-5555-4555-8555-555555555555", action: actions[i % actions.length]!, entityType: "activity", activityId: [rakor.id, t2.id, sos.id][i % 3]!, ...(i % 7 === 0 ? { reason: "Catatan percobaan UAT" } : {}) });

  // Akun admin (acak; hanya di berkas privat).
  const user = "admin_uat";
  const pass = `UAT-${randomBytes(12).toString("base64url")}`;
  await setAdminCredentials(user, pass);
  mkdirSync(path.dirname(opts.credentialFile), { recursive: true });
  writeFileSync(opts.credentialFile, [opts.credentialNote, `Alamat   : ${opts.baseUrl}`, `Pengguna : ${user}`, `Kata sandi: ${pass}`, ""].join("\r\n"), { mode: 0o600 });
  await db().$disconnect();
}
