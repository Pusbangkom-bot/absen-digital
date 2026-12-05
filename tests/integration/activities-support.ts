/** Pembantu uji integrasi M3 (bukan berkas uji). */
import { findReferences } from "@/modules/master-data/infrastructure/person-queries";
import { db } from "@/shared/db";
import { truncateEvidence } from "../support/evidence-reset";

export { createOrganizer, createPerson, createWorkUnit, deletePerson, setPersonStatus, updateOrganizer, updatePerson } from "@/modules/master-data";

export function findReferencesForTest(personId: string) {
  return findReferences(db(), "person", personId);
}

/** Hapus seluruh data M3/M4 (urutan anak → induk; tanpa cascade). Kehadiran append-only → TRUNCATE (uji saja). */
export async function resetActivities() {
  await truncateEvidence(db());
  await db().personBulkBatch.deleteMany({});
  await db().rateLimitBucket.deleteMany({});
  await db().importRow.deleteMany({ where: { batch: { kind: "SCHEDULE" } } });
  await db().importBatch.deleteMany({ where: { kind: "SCHEDULE" } });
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
}
