/**
 * Menghitung ulang kolom turunan person (sort_key, name_sort_key, birth_date, tingkat jabatan AUTO)
 * dengan fungsi domain terkini. Jalankan SETELAH `npm run db:deploy` bila SORT_KEY_VERSION berubah
 * (closeout M2: v2). Idempoten; koreksi tingkat jabatan MANUAL tidak ditimpa; identitas tidak diubah.
 *   npm run master:recompute
 * Keluaran hanya agregat (tanpa nama/NIP).
 */
import "dotenv/config";
import { recomputeDerivedColumns } from "../src/modules/master-data/application/person-service";
import { SORT_KEY_VERSION } from "../src/shared/domain/administrative-sort";
import { db } from "../src/shared/db";

recomputeDerivedColumns({ sessionId: null, requestId: "cli-recompute" })
  .then((s) => console.warn(`Kolom turunan dihitung ulang (SORT_KEY_VERSION ${SORT_KEY_VERSION}): diperiksa ${s.scanned}, diperbarui ${s.updated} (tingkat jabatan ${s.levelChanged}, sort_key ${s.sortKeyChanged}).`))
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : "Hitung ulang gagal.");
    process.exitCode = 1;
  })
  .finally(() => db().$disconnect());
