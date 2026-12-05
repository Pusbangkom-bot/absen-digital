import { config as loadEnv } from "dotenv";
import { resetTestDatabase } from "../../scripts/reset-test-db";

/** Reset database uji (absen_test) dari nol + migrate deploy sebelum suite integrasi. */
export default async function setup() {
  loadEnv({ quiet: true });
  await resetTestDatabase();
}
