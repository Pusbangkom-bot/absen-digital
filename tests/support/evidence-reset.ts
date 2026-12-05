/**
 * Reset bukti kehadiran & arsip M7 — HANYA DB UJI. Tabel arsip immutable (trigger menolak UPDATE/DELETE/TRUNCATE);
 * untuk mengosongkan DB uji, trigger USER dinonaktifkan sementara DI DALAM satu transaksi (pemilik tabel) lalu
 * diaktifkan kembali sebelum commit. Tidak pernah dipakai pada DB operasional.
 */
import { assertIdentity, assertResetAllowed, type ConnectionIdentity, IDENTITY_SQL, LOCAL_SCHEMA, readLocalClusterId } from "../../scripts/lib/db-guard";
import type { db as dbFn } from "../../src/shared/db";

const IMMUTABLE = ["document_archive_blob", "document_archive", "document_archive_version", "finalization_job", "correction_grant", "other_identity_resolution", "retention_hold_event", "retention_policy_version"];
const TABLES = ["attendance_void", "attendance_kit_item", "attendance_record", "attendance_signature", "session_gate_event", "finalization_staging", ...IMMUTABLE];

export async function truncateEvidence(client: ReturnType<typeof dbFn>): Promise<void> {
  const clusterId = readLocalClusterId();
  await client.$transaction(async (tx) => {
    // TD-M8-30: periksa DB yang BENAR-BENAR terhubung (bukan env) di transaksi yang sama dengan TRUNCATE.
    const [actual] = await tx.$queryRawUnsafe<ConnectionIdentity[]>(IDENTITY_SQL);
    const name = typeof actual?.database === "string" ? actual.database : "";
    assertResetAllowed(name);
    assertIdentity(actual, { database: name, schema: LOCAL_SCHEMA }, clusterId);
    for (const t of IMMUTABLE) await tx.$executeRawUnsafe(`ALTER TABLE "${t}" DISABLE TRIGGER USER`);
    await tx.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")}`);
    for (const t of IMMUTABLE) await tx.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER USER`);
  });
}
