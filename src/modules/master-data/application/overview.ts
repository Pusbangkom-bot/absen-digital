import { db } from "@/shared/db";
import { personStats } from "./person-service";

/** Ringkasan nyata untuk Dashboard (tanpa angka contoh). */
export async function masterOverview() {
  const [internal, external, workUnits, organizers] = await Promise.all([
    personStats("INTERNAL"),
    personStats("EXTERNAL"),
    db().workUnit.count({ where: { isActive: true } }),
    db().organizerUnit.count({ where: { isActive: true } }),
  ]);
  return { internal, external, workUnits, organizers };
}
