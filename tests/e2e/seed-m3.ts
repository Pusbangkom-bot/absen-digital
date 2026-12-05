/**
 * Penyemai data SINTETIS untuk E2E M3 (dijalankan terhadap DB uji). Memakai layanan aplikasi asli
 * sehingga kunci urut/derivasi valid. Mode: `seed` (cetak JSON id) atau `cleanup` (hapus semua data M3 & master).
 */
import { createOrganizer, createPerson, createWorkUnit, setPersonStatus } from "../../src/modules/master-data";
import { db } from "../../src/shared/db";
import { truncateEvidence } from "../support/evidence-reset";

const actor = { sessionId: null, requestId: "e2e-m3-seed" };
const nip = (y: number, m: number, d: number, seq: number) => `${y}${String(m).padStart(2, "0")}${String(d).padStart(2, "0")}209901${1}${String(seq).padStart(3, "0")}`;

async function cleanup() {
  // M4: catatan kehadiran append-only (trigger) → TRUNCATE khusus DB uji.
  await truncateEvidence(db());
  await db().personBulkBatch.deleteMany({});
  await db().rateLimitBucket.deleteMany({});
  await db().importRow.deleteMany({});
  await db().importBatch.deleteMany({});
  await db().sessionTeacher.deleteMany({});
  await db().sessionFormPolicy.deleteMany({});
  await db().rosterEntry.deleteMany({});
  await db().session.deleteMany({});
  await db().kitVersionItem.deleteMany({});
  await db().kitVersion.deleteMany({});
  await db().kitItem.deleteMany({});
  await db().attendanceForm.deleteMany({});
  await db().activity.updateMany({ data: { duplicatedFromId: null } });
  await db().activity.deleteMany({});
  await db().person.deleteMany({});
  await db().workUnit.deleteMany({});
  await db().organizerUnit.deleteMany({});
}

async function seed() {
  await cleanup();
  await createOrganizer({ name: "Unit Penyelenggara Sintetis M3" }, actor);
  const a = await createWorkUnit("Biro Sintetis Alfa", actor);
  const b = await createWorkUnit("Biro Sintetis Beta", actor);
  const mk = (kind: "INTERNAL" | "EXTERNAL", name: string, n: string | null, unit: string | null, rank: string | null, title: string) =>
    createPerson(kind, { name, nip: n, positionTitle: title, workUnitId: unit, institution: kind === "EXTERNAL" ? "Lembaga Mitra Sintetis" : null, rank, confirmPossibleDuplicate: true }, actor);
  await mk("INTERNAL", "Ardiansyah Sintetis, S.H., M.H.", nip(1972, 3, 4, 1), a.id, "IV/d", "Kepala Badan Keahlian");
  await mk("INTERNAL", "Bunga Sintetis Lestari", nip(1980, 5, 6, 2), a.id, "III/c", "Analis Kebijakan Ahli Muda");
  await mk("INTERNAL", "Cakra Sintetis Wibowo", "19850707", a.id, "IX", "Pranata Komputer Ahli Pertama");
  const inactive = await mk("INTERNAL", "Dewi Sintetis Nonaktif", nip(1990, 1, 2, 4), a.id, "III/a", "Analis");
  await mk("INTERNAL", "Eko Sintetis Pratama", nip(1988, 8, 8, 5), a.id, "III/b", "Perencana Ahli Muda");
  await mk("INTERNAL", "Fitri Sintetis Anggraini", nip(1979, 9, 9, 6), b.id, "IV/a", "Kepala Bagian Program Sintetis");
  await mk("INTERNAL", "Gilang Sintetis Saputra", nip(1992, 2, 2, 7), b.id, "II/c", "Pengadministrasi Perkantoran");
  await mk("INTERNAL", "Hana Sintetis Kusuma", nip(1983, 3, 3, 8), b.id, "V", "Operator Layanan Operasional");
  await mk("EXTERNAL", "Prof. Irawan Narasumber Sintetis", "012345", null, "IV/e", "Guru Besar");
  await mk("EXTERNAL", "Jelita Pengajar Tamu Sintetis", null, null, null, "Praktisi");
  await mk("EXTERNAL", "Kevin Fasilitator Sintetis", null, null, null, "Fasilitator");
  await setPersonStatus(inactive.id, inactive.version, "INACTIVE", null, actor);
  return { unitA: a.name, unitB: b.name };
}

const mode = process.argv[2];
(mode === "cleanup" ? cleanup().then(() => ({ ok: true })) : seed())
  .then((r) => process.stdout.write(JSON.stringify(r)))
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => db().$disconnect());
