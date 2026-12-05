import { z } from "zod";
import { cloudConfigProblems } from "./deploy-target";

/**
 * Konfigurasi server divalidasi saat pertama dipakai (gagal cepat, docs/05 §5).
 * Nilai rahasia tidak pernah dicetak.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url().refine((v) => v.startsWith("postgres"), "DATABASE_URL harus PostgreSQL"),
  APP_BASE_URL: z.string().url(),
  /** Aktifkan endpoint unduh PoC PDF berdata sintetis (hanya non-produksi). */
  ENABLE_PDF_POC: z.enum(["0", "1"]).default("0"),
});

export type ServerEnv = z.infer<typeof EnvSchema> & { cookieSecure: boolean; appOrigin: string };

let cached: ServerEnv | null = null;

export function serverEnv(): ServerEnv {
  if (cached) return cached;
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Konfigurasi environment tidak valid: ${fields}`);
  }
  // M9.3: target cloud fail-closed (HTTPS, DB TLS non-lokal, mesin PDF & header IP eksplisit). Tanpa nilai di pesan.
  const cloudBad = cloudConfigProblems(process.env);
  if (cloudBad.length) throw new Error(`Konfigurasi environment tidak valid: ${cloudBad.join(", ")}`);
  const url = new URL(parsed.data.APP_BASE_URL);
  cached = { ...parsed.data, cookieSecure: url.protocol === "https:", appOrigin: url.origin };
  // PoC PDF data sintetis hanya untuk lingkungan lokal (http://localhost / 127.0.0.1).
  const isLocal = !cached.cookieSecure && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (cached.ENABLE_PDF_POC === "1" && !isLocal) {
    throw new Error("ENABLE_PDF_POC hanya boleh aktif di lingkungan lokal.");
  }
  return cached;
}
