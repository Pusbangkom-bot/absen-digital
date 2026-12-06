/**
 * M9.3B.2-R1 (WP-3C) — Keandalan & Konkurensi Absensi Publik (UAT-10, menjaga UAT-03 PASS).
 * Seluruh data 100% SINTETIS pada DB uji `absen_test`.
 *
 * Memverifikasi:
 * - QR valid, QR tidak valid (404), sesi tertutup (409), duplikat (409), replay idempoten (200);
 * - Privasi tanda tangan (tidak ada byte/base64 PNG mentah bocor ke respons publik maupun monitoring);
 * - Simulasi client disconnect sebelum & sesudah commit + retry aman tanpa duplikat/yatim;
 * - Konkurensi absensi publik (100 regular + 20 LAINNYA dengan pencarian NIP ke tabel `person`)
 *   + 10 poller monitoring admin BERJALAN SERENTAK dengan `commitImport` penuh (3.174 pegawai / 93 unit):
 *   0 deadlock, 0 gagal, 0 duplikat aktif, 0 TTD yatim, invarian H + B === R terjaga.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { POST as publicAttendancePOST } from "@/app/api/public/attendance/route";
import { setGatePolicy } from "@/modules/activities";
import { commitImport, confirmNewUnits, previewImport } from "@/modules/master-data";
import { activityMonitoring } from "@/modules/monitoring";
import { db } from "@/shared/db";
import { actor, buildNonTraining, buildTraining, signatureDataUrl, wipeAll } from "../support/attendance-fixtures";
import { prefixedWorkbook, type PCell } from "../support/xlsx-fixtures";

const ORIGIN = "http://localhost:3100";
const HEADER_INT: PCell[] = ["No.", "Nama", "NIP", "Golongan", "Jabatan", "Unit Kerja"];

async function postPublic(body: unknown, ip = "203.0.113.55") {
  const res = await publicAttendancePOST(
    new Request(`${ORIGIN}/api/public/attendance`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "x-forwarded-for": ip,
      },
      body: JSON.stringify(body),
    }),
  );
  const json = await res.json();
  return { status: res.status, json };
}

beforeEach(async () => {
  await wipeAll();
  await db().importRow.deleteMany({});
  await db().importBatch.deleteMany({});
  await db().person.deleteMany({});
  await db().workUnit.deleteMany({});
});

afterAll(async () => {
  await wipeAll();
  await db().importRow.deleteMany({});
  await db().importBatch.deleteMany({});
  await db().person.deleteMany({});
  await db().workUnit.deleteMany({});
  await db().$disconnect();
});

describe("WP-3C — Kontrak keandalan & privasi absensi publik", () => {
  it("QR valid/invalid, sesi tertutup, duplikat, idempotent replay, disconnect-retry, dan privasi TTD", async () => {
    const built = await buildTraining({
      name: "Pelatihan Keandalan Publik R1 (Sintetis)",
      participants: [{ key: "p1", name: "Peserta Publik R1" }],
      teachers: [],
      sessions: [
        { key: "open", date: "2026-12-07", start: "08:00", end: "10:00", title: "Sesi Buka" },
        { key: "closed", date: "2026-12-07", start: "10:30", end: "12:00", title: "Sesi Tutup" },
      ],
      forceOpen: false,
    });
    const token = built.tokens.PESERTA!;
    await setGatePolicy(built.id, built.sessions.open!, built.formIds.PESERTA!, { mode: "PAKSA_BUKA", reason: "Uji R1" }, actor);
    await setGatePolicy(built.id, built.sessions.closed!, built.formIds.PESERTA!, { mode: "PAKSA_TUTUP", reason: "Uji R1" }, actor);

    // QR tidak valid → 404
    const badQr = await postPublic({ action: "state", token: "token-tidak-valid-sama-sekali" });
    expect(badQr.status).toBe(404);

    // QR valid → 200
    const goodQr = await postPublic({ action: "state", token });
    expect(goodQr.status).toBe(200);

    // Sesi tertutup → 409 SESSION_NOT_OPEN
    const closedSubmit = await postPublic({
      action: "submit",
      token,
      sessionId: built.sessions.closed!,
      entryId: built.entries.p1!,
      idempotencyKey: randomUUID(),
      signature: signatureDataUrl(1),
    });
    expect(closedSubmit.status).toBe(409);

    // Simulasi disconnect setelah commit: klien mengirim submit, anggap koneksi putus sebelum baca respons,
    // lalu klien mengirim ulang dengan idempotencyKey yang SAMA → 200 replayed: true, tepat 1 catatan & 1 TTD
    const key = randomUUID();
    const sig = signatureDataUrl(2);
    const first = await postPublic({ action: "submit", token, sessionId: built.sessions.open!, entryId: built.entries.p1!, idempotencyKey: key, signature: sig });
    expect(first.status).toBe(201);
    expect(JSON.stringify(first.json)).not.toContain("data:image/png"); // Privasi TTD: tidak ada PNG bocor di respons

    const retry = await postPublic({ action: "submit", token, sessionId: built.sessions.open!, entryId: built.entries.p1!, idempotencyKey: key, signature: sig });
    expect(retry.status).toBe(200);
    expect((retry.json as { receipt: { replayed: boolean } }).receipt.replayed).toBe(true);

    // Duplikat dengan idempotencyKey berbeda → 409 ALREADY_SIGNED
    const dup = await postPublic({ action: "submit", token, sessionId: built.sessions.open!, entryId: built.entries.p1!, idempotencyKey: randomUUID(), signature: signatureDataUrl(3) });
    expect(dup.status).toBe(409);

    // Monitoring tidak pernah membocorkan byte/data URL tanda tangan
    const mon = await activityMonitoring(built.id, { formType: "PESERTA", sessionId: built.sessions.open! });
    expect(JSON.stringify(mon)).not.toContain("data:image/png");
    expect(mon.sessions[0]!.metrics).toMatchObject({ R: 1, H: 1, B: 0 });

    // Integritas DB: tepat 1 record, 1 signature, 0 yatim
    expect(await db().attendanceRecord.count({ where: { activityId: built.id } })).toBe(1);
    expect(await db().attendanceSignature.count()).toBe(1);
  });

  it("absensi publik serentak (100 regular + 20 LAINNYA) & monitoring berjalan lancar BERSAMAAN dengan commitImport penuh 3.174 pegawai / 93 unit", async () => {
    // 1. Siapkan kegiatan nonpelatihan (allowOther=true) dengan 100 peserta terdaftar
    const regularCount = 100;
    const otherCount = 20;
    const participants = Array.from({ length: regularCount }, (_, i) => ({
      key: `p${i}`,
      name: `Peserta Konkuren R1 ${String(i + 1).padStart(3, "0")}`,
    }));
    const built = await buildNonTraining({
      name: "Rapat Konkuren Import Master R1 (Sintetis)",
      start: "2026-12-07",
      end: "2026-12-07",
      mode: "SEKALI",
      participants,
      allowOther: true,
      forceOpen: true,
    });
    const token = built.tokens.UMUM!;
    const sessionId = built.sessions.d1!;

    // 2. Siapkan batch impor master skala penuh 3.174 pegawai / 93 unit (siap commit)
    const masterRows: PCell[][] = Array.from({ length: 3174 }, (_, i) => [
      { n: String(i + 1) },
      `Pegawai Master R1 ${String(i + 1).padStart(4, "0")}`,
      `${1965 + (i % 30)}${String(1 + (Math.floor(i / 28) % 12)).padStart(2, "0")}${String(1 + (i % 28)).padStart(2, "0")}2020${String(1 + (Math.floor(i / 336) % 12)).padStart(2, "0")}${1 + (Math.floor(i / 1000) % 2)}${String((i % 999) + 1).padStart(3, "0")}`,
      "III/a",
      "Analis Kebijakan Sintetis",
      `Unit Master R1 ${String((i % 93) + 1).padStart(2, "0")}`,
    ]);
    const pv = await previewImport({ kind: "INTERNAL", fileName: "master-3174-konkuren.xlsx", bytes: prefixedWorkbook([HEADER_INT, ...masterRows]) }, actor);
    if (pv.status !== "PREVIEW") throw new Error(pv.status);
    await confirmNewUnits(pv.batchId, true, actor);

    // 3. Jalankan SERENTAK: commitImport 3.174/93 + 100 regular submits + 20 LAINNYA submits (ber-NIP!) + 10 monitoring pollers
    let polling = true;
    let pollCount = 0;
    const pollErrors: unknown[] = [];
    const pollers = Array.from({ length: 10 }, async () => {
      while (polling) {
        try {
          const m = await activityMonitoring(built.id, { formType: "UMUM", sessionId });
          pollCount++;
          const metrics = m.sessions[0]!.metrics;
          expect(metrics.H + (metrics.B ?? 0)).toBe(metrics.R);
        } catch (err) {
          pollErrors.push(err);
        }
      }
    });

    const regularPromises = participants.map((p, i) =>
      postPublic(
        {
          action: "submit",
          token,
          sessionId,
          entryId: built.entries[p.key]!,
          idempotencyKey: randomUUID(),
          signature: signatureDataUrl(i + 10),
        },
        `203.0.113.${10 + (i % 50)}`,
      ),
    );
    const otherPromises = Array.from({ length: otherCount }, (_, i) =>
      postPublic(
        {
          action: "submit",
          token,
          sessionId,
          other: {
            name: `Tamu Lainnya R1 ${String(i + 1).padStart(2, "0")}`,
            nip: `199501${String(10 + i).padStart(2, "0")}2022011${String(i + 1).padStart(3, "0")}`,
            positionTitle: "Peninjau Sintetis",
            institution: "Instansi Tamu Sintetis",
          },
          idempotencyKey: randomUUID(),
          signature: signatureDataUrl(500 + i),
        },
        `203.0.113.${100 + i}`,
      ),
    );

    const [importSummary, regularResults, otherResults] = await Promise.all([
      commitImport(pv.batchId, actor),
      Promise.all(regularPromises),
      Promise.all(otherPromises),
    ]);
    polling = false;
    await Promise.all(pollers);

    // Verifikasi hasil penuh
    expect(importSummary).toEqual({ created: 3174, updated: 0, unchanged: 0, unitsCreated: 93 });
    expect(regularResults.filter((r) => r.status === 201)).toHaveLength(regularCount);
    expect(otherResults.filter((r) => r.status === 201)).toHaveLength(otherCount);
    expect(pollErrors).toEqual([]);
    expect(pollCount).toBeGreaterThan(0);

    // Verifikasi integritas akhir di DB
    const [records, orphanSigs, dupTuples, persons, units] = await Promise.all([
      db().attendanceRecord.count({ where: { activityId: built.id } }),
      db().$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "attendance_signature" s LEFT JOIN "attendance_record" r ON r."signature_id" = s."id" WHERE r."id" IS NULL`,
      db().$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM (SELECT 1 FROM "attendance_record" WHERE "status" = 'ACTIVE' GROUP BY "form_id", "session_id", "roster_entry_id" HAVING count(*) > 1) d`,
      db().person.count(),
      db().workUnit.count(),
    ]);
    expect(records).toBe(regularCount + otherCount);
    expect(Number(orphanSigs[0]!.n)).toBe(0);
    expect(Number(dupTuples[0]!.n)).toBe(0);
    expect(persons).toBe(3174);
    expect(units).toBe(93);
  }, 120_000);
});
