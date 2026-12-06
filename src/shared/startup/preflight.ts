/**
 * M8 (RSK-82) — Startup Preflight. Dijalankan SEBELUM server dianggap siap dan sebelum pelaksana job finalisasi mulai.
 * Hanya MEMBACA: konfigurasi environment (tanpa mencetak nilai rahasia), konektivitas DB, status migrasi Prisma
 * (`_prisma_migrations`) terhadap daftar migrasi build ini, dan keberadaan tabel/kolom wajib.
 * TIDAK pernah menjalankan migrasi, reset, atau drop. Hasil gagal → pesan berbahasa Indonesia + tindakan.
 */
import pg from "pg";
import { EXPECTED_MIGRATIONS, REQUIRED_COLUMNS } from "./expected-schema";

export type PreflightProblem = { code: "ENV" | "DB_UNREACHABLE" | "DB_NOT_INITIALIZED" | "MIGRATION_FAILED" | "SCHEMA_BEHIND" | "SCHEMA_AHEAD" | "SCHEMA_INCOMPLETE"; message: string; action: string };
export type PreflightResult = { ok: boolean; problems: PreflightProblem[]; applied: number; expected: number; latestApplied: string | null; latestExpected: string };

type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;

/** Logika perbandingan murni (diuji unit). */
export function compareMigrations(applied: Array<{ name: string; finished: boolean; rolledBack: boolean }>, expected: readonly string[] = EXPECTED_MIGRATIONS): PreflightProblem[] {
  const problems: PreflightProblem[] = [];
  const failed = applied.filter((m) => !m.finished && !m.rolledBack);
  if (failed.length) {
    problems.push({ code: "MIGRATION_FAILED", message: `Migrasi database belum selesai/gagal: ${failed.map((m) => m.name).join(", ")}.`, action: "Hentikan server, pulihkan dari cadangan atau selesaikan migrasi sesuai Runbook (bagian migrasi), lalu jalankan ulang." });
  }
  const done = new Set(applied.filter((m) => m.finished).map((m) => m.name));
  const missing = expected.filter((m) => !done.has(m));
  const unknown = [...done].filter((m) => !expected.includes(m));
  if (missing.length) {
    problems.push({ code: "SCHEMA_BEHIND", message: `Skema database belum sesuai versi aplikasi: ${missing.length} migrasi belum diterapkan (terakhir yang diharapkan: ${expected[expected.length - 1]}).`, action: "Hentikan server, buat cadangan, jalankan migrasi sesuai Runbook (npm run db:deploy), lalu jalankan ulang server." });
  }
  if (unknown.length) {
    problems.push({ code: "SCHEMA_AHEAD", message: `Database memakai skema yang lebih baru dari aplikasi ini (${unknown.length} migrasi tidak dikenal: ${unknown.join(", ")}).`, action: "Jalankan build aplikasi versi terbaru yang sesuai skema (npm run build), lalu jalankan ulang server." });
  }
  return problems;
}

/**
 * `appDb: true` (M9.3B.2, target cloud): pemeriksaan IDENTIK, tetapi kueri lewat pool aplikasi (`db()`) — bukan klien
 * `pg` terpisah yang dibuang. Di serverless satu handshake TCP+TLS+auth per cold start hilang dan koneksi yang sama
 * langsung siap untuk permintaan pertama. Target lokal tetap memakai klien khusus (perilaku M8).
 */
export async function runStartupPreflight(opts: { connectionString?: string; query?: Query; appDb?: boolean } = {}): Promise<PreflightResult> {
  const expected = EXPECTED_MIGRATIONS;
  const base: PreflightResult = { ok: false, problems: [], applied: 0, expected: expected.length, latestApplied: null, latestExpected: expected[expected.length - 1]! };
  let client: pg.Client | null = null;
  let query = opts.query;
  try {
    if (!query) {
      try {
        const { serverEnv } = await import("@/shared/config/env");
        serverEnv();
      } catch (err) {
        // Pesan konfigurasi hanya menyebut NAMA variabel, tidak pernah nilainya.
        return { ...base, problems: [{ code: "ENV", message: err instanceof Error ? err.message : "Konfigurasi environment tidak valid.", action: "Periksa berkas .env sesuai .env.example (tanpa menyalin rahasia ke log/chat), lalu jalankan ulang." }] };
      }
      if (opts.appDb) {
        const { db } = await import("@/shared/db");
        query = async (sql, params) => ({ rows: await db().$queryRawUnsafe<Array<Record<string, unknown>>>(sql, ...((params as unknown[] | undefined) ?? [])) });
      } else {
        const cs = opts.connectionString ?? process.env.DATABASE_URL ?? "";
        client = new pg.Client({ connectionString: cs, connectionTimeoutMillis: 5_000, statement_timeout: 10_000, application_name: "absen-preflight" });
        try {
          await client.connect();
        } catch {
          return { ...base, problems: [{ code: "DB_UNREACHABLE", message: "Database tidak dapat dihubungi.", action: "Pastikan PostgreSQL berjalan (npm run db:status / db:start) dan DATABASE_URL benar, lalu jalankan ulang server." }] };
        }
        const c = client;
        query = async (sql, params) => c.query(sql, params as unknown[]);
      }
    }
    let existence: Awaited<ReturnType<Query>>;
    try {
      existence = await query(`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS ok`);
    } catch (err) {
      // Pool aplikasi: koneksi dibuka pada kueri pertama → kegagalannya = DB tidak terjangkau (tetap gagal-tertutup).
      if (!opts.appDb) throw err;
      return { ...base, problems: [{ code: "DB_UNREACHABLE", message: "Database tidak dapat dihubungi.", action: "Periksa DATABASE_URL pada konfigurasi platform (tanpa menyalin rahasia ke log/chat) dan ketersediaan database." }] };
    }
    const hasTable = existence.rows[0]?.ok === true;
    if (!hasTable) return { ...base, problems: [{ code: "DB_NOT_INITIALIZED", message: "Database belum diinisialisasi (tabel riwayat migrasi tidak ada).", action: "Untuk instalasi baru: jalankan npm run db:deploy pada database yang benar, lalu jalankan ulang server." }] };
    const rows = (await query(`SELECT "migration_name" AS name, ("finished_at" IS NOT NULL) AS finished, ("rolled_back_at" IS NOT NULL) AS rolled FROM "_prisma_migrations"`)).rows;
    const applied = rows.map((r) => ({ name: String(r.name), finished: r.finished === true, rolledBack: r.rolled === true }));
    const problems = compareMigrations(applied, expected);
    if (!problems.length) {
      const cols = (await query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`)).rows.map((r) => `${String(r.table_name)}.${String(r.column_name)}`);
      const have = new Set(cols);
      const missing = REQUIRED_COLUMNS.filter(([t, c]) => !have.has(`${t}.${c}`)).map(([t, c]) => `${t}.${c}`);
      if (missing.length) problems.push({ code: "SCHEMA_INCOMPLETE", message: `Struktur database tidak lengkap: ${missing.join(", ")}.`, action: "Jangan menjalankan server pada database ini. Pulihkan dari cadangan atau hubungi pengembang." });
    }
    const finished = applied.filter((m) => m.finished).map((m) => m.name).sort();
    return { ...base, ok: problems.length === 0, problems, applied: finished.length, latestApplied: finished[finished.length - 1] ?? null };
  } finally {
    await client?.end().catch(() => undefined);
  }
}

/** Gagal-tertutup: tulis pesan operator lalu keluar dengan kode ≠ 0 (hanya runtime Node). */
export function failClosed(r: PreflightResult): never {
  console.error(formatPreflight(r));
  process.exit(1);
}

/** Format satu blok pesan untuk konsol operator (Bahasa Indonesia, tanpa rahasia). */
export function formatPreflight(r: PreflightResult): string {
  if (r.ok) return `Pemeriksaan awal OK — skema database sesuai (${r.applied}/${r.expected} migrasi, terakhir ${r.latestApplied}).`;
  const lines = ["", "══════════ ABSEN DIGITAL — SERVER TIDAK DIJALANKAN ══════════", "Pemeriksaan awal menemukan masalah yang harus diselesaikan lebih dulu:"];
  for (const p of r.problems) lines.push(`• [${p.code}] ${p.message}`, `  Tindakan: ${p.action}`);
  lines.push("Tidak ada perubahan yang dilakukan pada database. Tidak ada migrasi otomatis.", "═════════════════════════════════════════════════════════════", "");
  return lines.join("\n");
}
