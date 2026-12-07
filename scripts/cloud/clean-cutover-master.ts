/**
 * M9.4.2 (WP-1) — Skrip Operasional Pemindahan Terkendali Master Data untuk Clean Database Replacement (Opsi B).
 *
 * KONTRAK KEAMANAN KETAT:
 * - Sumber (staging lama) dibuka 100% READ-ONLY (`SET default_transaction_read_only = on`). Tidak pernah
 *   memodifikasi, mereset, men-TRUNCATE, menghapus data immutable, maupun mengakali trigger PostgreSQL.
 * - Hanya memindahkan `work_unit` (9 kolom) dan `person` (20 kolom) secara atomik ke database resmi baru
 *   yang benar-benar kosong (`0` kegiatan, `0` roster, `0` kehadiran, `0` TTD, `0` arsip, `0` unit/pegawai,
 *   `0` staging impor) dengan 16/16 migrasi sudah diterapkan.
 * - TIDAK memindahkan `organizer_unit` sintetis, `activity`, `attendance_form`, `session`, `roster_entry`,
 *   `attendance_record`, `attendance_signature`, `document_archive*`, `import_batch/row`, maupun `audit_log` sintetis.
 * - Verifikasi kesetaraan isi 100% menggunakan SHA-256 kanonis lintas seluruh atribut tanpa pernah mencetak PII
 *   (tanpa NIP, tanpa nama, tanpa jabatan, tanpa instansi di stdout/stderr/audit).
 * - TLS klien nyata (≥ TLS 1.2, sertifikat CA + hostname valid), endpoint DIRECT (bukan -pooler), allowlist
 *   eksplisit sumber & target, menolak `absen_dev` / `absen_restore*`, dan menolak bila sumber == target.
 *
 * Penggunaan (dijalankan PO dengan berkas env privat di luar repo):
 *   npx tsx --env-file=<cutover.env> scripts/cloud/clean-cutover-master.ts inspect
 *   npx tsx --env-file=<cutover.env> scripts/cloud/clean-cutover-master.ts transfer --konfirmasi=<target_db>@<target_host> --backup=<path-dump>
 *   npx tsx --env-file=<cutover.env> scripts/cloud/clean-cutover-master.ts verify   --konfirmasi=<target_db>@<target_host>
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { redactSecrets } from "../lib/db-guard";
import { CloudGuardError, assertClientTls, cloudTlsOptions, type CloudTarget } from "./cloud-db";

const ROOT = process.cwd();
const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const ALLOWED_PARAMS = new Set(["sslmode", "channel_binding"]);
const BATCH_SIZE = 200;

export const WORK_UNIT_COLUMNS = [
  "id",
  "name",
  "name_key",
  "name_search",
  "is_active",
  "source",
  "created_at",
  "updated_at",
  "version",
] as const;

export const PERSON_COLUMNS = [
  "id",
  "kind",
  "full_name",
  "nip",
  "position_title",
  "work_unit_id",
  "institution",
  "rank_scheme",
  "rank_grade",
  "position_level",
  "position_level_source",
  "birth_date",
  "status",
  "source",
  "search_text",
  "sort_key",
  "name_sort_key",
  "created_at",
  "updated_at",
  "version",
] as const;

const fail = (m: string): never => {
  throw new CloudGuardError(`Menolak: ${m}`);
};

export interface WorkUnitTransferRow {
  id: string;
  name: string;
  name_key: string;
  name_search: string;
  is_active: boolean;
  source: string;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface PersonTransferRow {
  id: string;
  kind: string;
  full_name: string;
  nip: string | null;
  position_title: string;
  work_unit_id: string | null;
  institution: string | null;
  rank_scheme: string | null;
  rank_grade: string | null;
  position_level: string;
  position_level_source: string;
  birth_date: string | null;
  status: string;
  source: string;
  search_text: string;
  sort_key: string;
  name_sort_key: string;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface MasterDatasetDigest {
  workUnitCount: number;
  workUnitActiveCount: number;
  workUnitSha256: string;
  personCount: number;
  personInternalCount: number;
  personExternalCount: number;
  personActiveCount: number;
  personInactiveCount: number;
  personWithNipCount: number;
  personWithWorkUnitCount: number;
  personSha256: string;
  workUnitDistributionSha256: string;
  combinedSha256: string;
}

export interface TargetCleanliness {
  activities: number;
  rosters: number;
  qrForms: number;
  attendanceRecords: number;
  signatures: number;
  archiveVersions: number;
  binaryArchives: number;
  importBatches: number;
  importRows: number;
  organizerUnits: number;
  seedVolumeAuditLogs: number;
  clean: boolean;
}

function isoTs(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

function isoDate(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return String(v).slice(0, 10);
}

export function normalizeWorkUnitRow(r: Record<string, unknown>): WorkUnitTransferRow {
  return {
    id: String(r.id),
    name: String(r.name),
    name_key: String(r.name_key),
    name_search: String(r.name_search),
    is_active: Boolean(r.is_active),
    source: String(r.source),
    created_at: isoTs(r.created_at),
    updated_at: isoTs(r.updated_at),
    version: Number(r.version),
  };
}

export function normalizePersonRow(r: Record<string, unknown>): PersonTransferRow {
  return {
    id: String(r.id),
    kind: String(r.kind),
    full_name: String(r.full_name),
    nip: r.nip === null || r.nip === undefined ? null : String(r.nip),
    position_title: String(r.position_title),
    work_unit_id: r.work_unit_id === null || r.work_unit_id === undefined ? null : String(r.work_unit_id),
    institution: r.institution === null || r.institution === undefined ? null : String(r.institution),
    rank_scheme: r.rank_scheme === null || r.rank_scheme === undefined ? null : String(r.rank_scheme),
    rank_grade: r.rank_grade === null || r.rank_grade === undefined ? null : String(r.rank_grade),
    position_level: String(r.position_level),
    position_level_source: String(r.position_level_source),
    birth_date: isoDate(r.birth_date),
    status: String(r.status),
    source: String(r.source),
    search_text: String(r.search_text),
    sort_key: String(r.sort_key),
    name_sort_key: String(r.name_sort_key),
    created_at: isoTs(r.created_at),
    updated_at: isoTs(r.updated_at),
    version: Number(r.version),
  };
}

/**
 * Menghitung checksum SHA-256 deterministik atas seluruh atribut `work_unit` & `person`
 * tanpa pernah mengekspos PII. Mengurutkan berdasarkan `id` sehingga urutan fisik baris DB tidak berpengaruh.
 */
export function computeMasterDigest(
  workUnits: readonly WorkUnitTransferRow[],
  persons: readonly PersonTransferRow[],
): MasterDatasetDigest {
  const sortedUnits = [...workUnits].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const sortedPersons = [...persons].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const unitHash = createHash("sha256");
  let workUnitActiveCount = 0;
  for (const u of sortedUnits) {
    if (u.is_active) workUnitActiveCount++;
    unitHash.update(
      JSON.stringify([u.id, u.name, u.name_key, u.name_search, u.is_active, u.source, u.created_at, u.updated_at, u.version]) + "\n",
    );
  }
  const workUnitSha256 = unitHash.digest("hex");

  const personHash = createHash("sha256");
  const byUnit = new Map<string, number>();
  let personInternalCount = 0;
  let personExternalCount = 0;
  let personActiveCount = 0;
  let personInactiveCount = 0;
  let personWithNipCount = 0;
  let personWithWorkUnitCount = 0;

  for (const p of sortedPersons) {
    if (p.kind === "INTERNAL") personInternalCount++;
    else personExternalCount++;
    if (p.status === "ACTIVE") personActiveCount++;
    else personInactiveCount++;
    if (p.nip !== null) personWithNipCount++;
    if (p.work_unit_id !== null) {
      personWithWorkUnitCount++;
      byUnit.set(p.work_unit_id, (byUnit.get(p.work_unit_id) ?? 0) + 1);
    }
    personHash.update(
      JSON.stringify([
        p.id,
        p.kind,
        p.full_name,
        p.nip,
        p.position_title,
        p.work_unit_id,
        p.institution,
        p.rank_scheme,
        p.rank_grade,
        p.position_level,
        p.position_level_source,
        p.birth_date,
        p.status,
        p.source,
        p.search_text,
        p.sort_key,
        p.name_sort_key,
        p.created_at,
        p.updated_at,
        p.version,
      ]) + "\n",
    );
  }
  const personSha256 = personHash.digest("hex");

  const distHash = createHash("sha256");
  for (const [unitId, cnt] of [...byUnit.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    distHash.update(`${unitId}:${cnt}\n`);
  }
  const workUnitDistributionSha256 = distHash.digest("hex");

  const combinedSha256 = createHash("sha256")
    .update(`${sortedUnits.length}:${workUnitSha256}|${sortedPersons.length}:${personSha256}|${workUnitDistributionSha256}`)
    .digest("hex");

  return {
    workUnitCount: sortedUnits.length,
    workUnitActiveCount,
    workUnitSha256,
    personCount: sortedPersons.length,
    personInternalCount,
    personExternalCount,
    personActiveCount,
    personInactiveCount,
    personWithNipCount,
    personWithWorkUnitCount,
    personSha256,
    workUnitDistributionSha256,
    combinedSha256,
  };
}

export function digestsEqual(a: MasterDatasetDigest, b: MasterDatasetDigest): boolean {
  return (
    a.workUnitCount === b.workUnitCount &&
    a.personCount === b.personCount &&
    a.workUnitSha256 === b.workUnitSha256 &&
    a.personSha256 === b.personSha256 &&
    a.workUnitDistributionSha256 === b.workUnitDistributionSha256 &&
    a.combinedSha256 === b.combinedSha256
  );
}

/** Validasi endpoint cloud ber-allowlist (sumber atau target). Fail-closed tanpa mencetak rahasia. */
export function resolveEndpoint(
  env: Readonly<Record<string, string | undefined>>,
  prefix: "CUTOVER_SOURCE" | "CUTOVER_TARGET",
): CloudTarget {
  const raw = env[`${prefix}_URL`] ?? "";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return fail(`${prefix}_URL tidak sah.`);
  }
  if (!/^postgres(ql)?:$/.test(u.protocol)) fail(`${prefix}: protokol harus postgresql.`);
  if (LOCAL.has(u.hostname)) fail(`${prefix}: host lokal tidak diizinkan untuk operasi cloud.`);
  if (u.hostname.includes("-pooler")) fail(`${prefix}: wajib memakai endpoint DIRECT (bukan -pooler).`);
  for (const k of u.searchParams.keys()) if (!ALLOWED_PARAMS.has(k)) fail(`${prefix}: parameter URL '${k}' tidak diizinkan.`);
  const mode = u.searchParams.get("sslmode");
  if (mode !== "require" && mode !== "verify-full") fail(`${prefix}: sslmode wajib require atau verify-full.`);
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  const role = decodeURIComponent(u.username);
  if (!database || !role || !u.password) fail(`${prefix}: URL wajib memuat role, sandi, dan nama database.`);
  if (u.hostname !== env[`${prefix}_ALLOW_HOST`]) fail(`${prefix}: host tidak cocok dengan ${prefix}_ALLOW_HOST.`);
  if (database !== env[`${prefix}_ALLOW_DATABASE`]) fail(`${prefix}: database tidak cocok dengan ${prefix}_ALLOW_DATABASE.`);
  if (role !== env[`${prefix}_ALLOW_ROLE`]) fail(`${prefix}: role tidak cocok dengan ${prefix}_ALLOW_ROLE.`);
  if (/absen_dev|absen_restore/i.test(database)) fail(`${prefix}: database lokal operasional/salinan aktual dilarang menjadi target cutover.`);
  return { url: raw, host: u.hostname, database, role, password: decodeURIComponent(u.password), port: Number(u.port || 5432) };
}

export function assertDistinctEndpoints(source: Pick<CloudTarget, "host" | "port" | "database">, target: Pick<CloudTarget, "host" | "port" | "database">): void {
  if (source.host === target.host && source.port === target.port && source.database === target.database) {
    fail("CUTOVER_TARGET tidak boleh menunjuk ke database yang sama dengan CUTOVER_SOURCE.");
  }
}

function migrationDirs(): string[] {
  const d = path.join(ROOT, "prisma", "migrations");
  return readdirSync(d, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(d, e.name, "migration.sql")))
    .map((e) => e.name)
    .sort();
}

async function appliedMigrations(c: Client): Promise<string[]> {
  const has = (await c.query("select to_regclass('public._prisma_migrations') is not null as ok")).rows[0]?.ok === true;
  if (!has) return [];
  return (await c.query("select migration_name from public._prisma_migrations where finished_at is not null and rolled_back_at is null order by 1")).rows.map(
    (r: { migration_name: string }) => r.migration_name,
  );
}

async function connectVerifiedCloud(t: CloudTarget, readOnly: boolean): Promise<Client> {
  const c = new Client({
    host: t.host,
    port: t.port,
    database: t.database,
    user: t.role,
    password: t.password,
    ssl: cloudTlsOptions(t.host),
    application_name: readOnly ? "absen-cutover-ro" : "absen-cutover-rw",
  });
  await c.connect();
  try {
    const stream = (c as unknown as { connection?: { stream?: unknown } }).connection?.stream;
    assertClientTls(stream, t.host);
    if (readOnly) await c.query("SET default_transaction_read_only = on");
    const r = (await c.query(`select current_database() as db, current_user as role, current_setting('server_version_num')::int as ver`)).rows[0] as {
      db: string;
      role: string;
      ver: number;
    };
    if (r.db !== t.database || r.role !== t.role) fail("identitas koneksi nyata tidak cocok dengan allowlist.");
    if (r.ver < 180000) fail("server PostgreSQL minimal versi 18.");
    return c;
  } catch (err) {
    await c.end().catch(() => undefined);
    throw err;
  }
}

/**
 * Fail-closed: verifikasi seluruh kolom aktual `public.work_unit` & `public.person` pada database
 * tercakup 100% oleh daftar kolom pemindahan agar tidak ada atribut yang terlewat saat skema berkembang.
 */
export async function assertSchemaColumnsCovered(c: Client): Promise<{ workUnitCols: number; personCols: number }> {
  const res = await c.query<{ table_name: string; column_name: string }>(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name IN ('work_unit', 'person')
    ORDER BY table_name, ordinal_position
  `);
  const actualUnits = res.rows.filter((r) => r.table_name === "work_unit").map((r) => r.column_name).sort();
  const actualPersons = res.rows.filter((r) => r.table_name === "person").map((r) => r.column_name).sort();
  const expectedUnits = [...WORK_UNIT_COLUMNS].sort();
  const expectedPersons = [...PERSON_COLUMNS].sort();

  const missingUnit = actualUnits.filter((col) => !expectedUnits.includes(col as (typeof WORK_UNIT_COLUMNS)[number]));
  const extraUnit = expectedUnits.filter((col) => !actualUnits.includes(col));
  if (missingUnit.length || extraUnit.length) {
    fail(`kolom tabel work_unit tidak sinkron (belum tercakup: [${missingUnit.join(", ")}], tidak ditemukan: [${extraUnit.join(", ")}]).`);
  }

  const missingPerson = actualPersons.filter((col) => !expectedPersons.includes(col as (typeof PERSON_COLUMNS)[number]));
  const extraPerson = expectedPersons.filter((col) => !actualPersons.includes(col));
  if (missingPerson.length || extraPerson.length) {
    fail(`kolom tabel person tidak sinkron (belum tercakup: [${missingPerson.join(", ")}], tidak ditemukan: [${extraPerson.join(", ")}]).`);
  }

  return { workUnitCols: actualUnits.length, personCols: actualPersons.length };
}

export async function readMasterRows(c: Client): Promise<{ workUnits: WorkUnitTransferRow[]; persons: PersonTransferRow[] }> {
  const uRes = await c.query(`
    SELECT
      id, name, name_key, name_search, is_active, source::text AS source,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
      to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
      version
    FROM public.work_unit
    ORDER BY id ASC
  `);
  const pRes = await c.query(`
    SELECT
      id, kind::text AS kind, full_name, nip, position_title, work_unit_id, institution,
      rank_scheme::text AS rank_scheme, rank_grade, position_level::text AS position_level,
      position_level_source::text AS position_level_source,
      to_char(birth_date, 'YYYY-MM-DD') AS birth_date,
      status::text AS status, source::text AS source, search_text, sort_key, name_sort_key,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
      to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
      version
    FROM public.person
    ORDER BY id ASC
  `);
  return {
    workUnits: uRes.rows.map((r) => normalizeWorkUnitRow(r as Record<string, unknown>)),
    persons: pRes.rows.map((r) => normalizePersonRow(r as Record<string, unknown>)),
  };
}

/**
 * Membaca `work_unit` & `person` dari SATU snapshot MVCC konsisten (`REPEATABLE READ READ ONLY`),
 * sekaligus memverifikasi kecocokan 100% kolom terhadap skema aktual.
 */
export async function readMasterRowsSnapshot(c: Client): Promise<{
  workUnits: WorkUnitTransferRow[];
  persons: PersonTransferRow[];
  schemaCols: { workUnitCols: number; personCols: number };
}> {
  await c.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    const schemaCols = await assertSchemaColumnsCovered(c);
    const data = await readMasterRows(c);
    await c.query("COMMIT");
    return { ...data, schemaCols };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

export async function inspectTargetCleanliness(c: Client): Promise<TargetCleanliness> {
  const count = async (sql: string) => Number((await c.query(sql)).rows[0]?.n ?? 0);
  const activities = await count("SELECT count(*)::int AS n FROM public.activity");
  const rosters = await count("SELECT count(*)::int AS n FROM public.roster_entry");
  const qrForms = await count("SELECT count(*)::int AS n FROM public.attendance_form");
  const attendanceRecords = await count("SELECT count(*)::int AS n FROM public.attendance_record");
  const signatures = await count("SELECT count(*)::int AS n FROM public.attendance_signature");
  const archiveVersions = await count("SELECT count(*)::int AS n FROM public.document_archive_version");
  const binaryArchives = await count("SELECT count(*)::int AS n FROM public.document_archive");
  const importBatches = await count("SELECT count(*)::int AS n FROM public.import_batch");
  const importRows = await count("SELECT count(*)::int AS n FROM public.import_row");
  const organizerUnits = await count("SELECT count(*)::int AS n FROM public.organizer_unit");
  const seedVolumeAuditLogs = await count("SELECT count(*)::int AS n FROM public.audit_log WHERE request_id LIKE 'seed-volume-v1-%'");
  const clean =
    activities === 0 &&
    rosters === 0 &&
    qrForms === 0 &&
    attendanceRecords === 0 &&
    signatures === 0 &&
    archiveVersions === 0 &&
    binaryArchives === 0 &&
    importBatches === 0 &&
    importRows === 0 &&
    organizerUnits === 0 &&
    seedVolumeAuditLogs === 0;
  return {
    activities,
    rosters,
    qrForms,
    attendanceRecords,
    signatures,
    archiveVersions,
    binaryArchives,
    importBatches,
    importRows,
    organizerUnits,
    seedVolumeAuditLogs,
    clean,
  };
}

export interface AtomicTransferOptions {
  /** Hook opsional khusus pengujian failure-injection rollback di tengah transaksi. */
  onBeforePersonBatch?: (batchIndex: number) => Promise<void> | void;
}

/**
 * Memindahkan `work_unit` & `person` ke client target yang sudah kosong dalam satu transaksi atomik.
 * Tidak menyentuh trigger, tidak melakukan TRUNCATE/DELETE, memverifikasi cakupan 100% kolom skema,
 * dan memverifikasi SHA-256 non-PII sebelum COMMIT.
 */
export async function executeAtomicMasterTransfer(
  targetClient: Client,
  workUnits: readonly WorkUnitTransferRow[],
  persons: readonly PersonTransferRow[],
  sourceDigest: MasterDatasetDigest,
  opts?: AtomicTransferOptions,
): Promise<{ targetDigest: MasterDatasetDigest; cleanliness: TargetCleanliness }> {
  await assertSchemaColumnsCovered(targetClient);
  const preClean = await inspectTargetCleanliness(targetClient);
  if (!preClean.clean) {
    fail("database target TIDAK kosong (mengandung kegiatan/roster/kehadiran/arsip/penyelenggara/impor/audit seed) — cutover dibatalkan.");
  }
  const existingMaster = (
    await targetClient.query("SELECT (SELECT count(*)::int FROM public.work_unit) AS wu, (SELECT count(*)::int FROM public.person) AS ps")
  ).rows[0] as { wu: number; ps: number };
  if (existingMaster.wu > 0 || existingMaster.ps > 0) {
    fail(`database target sudah memuat master data (work_unit=${existingMaster.wu}, person=${existingMaster.ps}) — hanya target kosong yang diizinkan.`);
  }

  await targetClient.query("BEGIN");
  try {
    // 1. Sisipkan seluruh work_unit terlebih dahulu (FK target dari person.work_unit_id).
    for (let i = 0; i < workUnits.length; i += BATCH_SIZE) {
      const batch = workUnits.slice(i, i + BATCH_SIZE);
      const values: unknown[] = [];
      const placeholders = batch.map((u, idx) => {
        const base = idx * 9;
        values.push(u.id, u.name, u.name_key, u.name_search, u.is_active, u.source, u.created_at, u.updated_at, u.version);
        return `($${base + 1}::uuid, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}::boolean, $${base + 6}::data_source, $${base + 7}::timestamptz, $${base + 8}::timestamptz, $${base + 9}::int)`;
      });
      await targetClient.query(
        `INSERT INTO public.work_unit (id, name, name_key, name_search, is_active, source, created_at, updated_at, version)
         VALUES ${placeholders.join(", ")}`,
        values,
      );
    }

    // 2. Sisipkan seluruh person beserta seluruh atribut & relasi work_unit_id.
    for (let i = 0; i < persons.length; i += BATCH_SIZE) {
      if (opts?.onBeforePersonBatch) await opts.onBeforePersonBatch(Math.floor(i / BATCH_SIZE));
      const batch = persons.slice(i, i + BATCH_SIZE);
      const values: unknown[] = [];
      const placeholders = batch.map((p, idx) => {
        const base = idx * 20;
        values.push(
          p.id,
          p.kind,
          p.full_name,
          p.nip,
          p.position_title,
          p.work_unit_id,
          p.institution,
          p.rank_scheme,
          p.rank_grade,
          p.position_level,
          p.position_level_source,
          p.birth_date,
          p.status,
          p.source,
          p.search_text,
          p.sort_key,
          p.name_sort_key,
          p.created_at,
          p.updated_at,
          p.version,
        );
        return `($${base + 1}::uuid, $${base + 2}::person_kind, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}::uuid, $${base + 7}, $${base + 8}::rank_scheme, $${base + 9}, $${base + 10}::position_level, $${base + 11}::level_source, $${base + 12}::date, $${base + 13}::record_status, $${base + 14}::data_source, $${base + 15}, $${base + 16}, $${base + 17}, $${base + 18}::timestamptz, $${base + 19}::timestamptz, $${base + 20}::int)`;
      });
      await targetClient.query(
        `INSERT INTO public.person (
          id, kind, full_name, nip, position_title, work_unit_id, institution,
          rank_scheme, rank_grade, position_level, position_level_source, birth_date,
          status, source, search_text, sort_key, name_sort_key, created_at, updated_at, version
        ) VALUES ${placeholders.join(", ")}`,
        values,
      );
    }

    // 3. Verifikasi kesetaraan SHA-256 di dalam transaksi sebelum COMMIT (fail-closed).
    const readBack = await readMasterRows(targetClient);
    const targetDigest = computeMasterDigest(readBack.workUnits, readBack.persons);
    if (!digestsEqual(sourceDigest, targetDigest)) {
      fail("checksum SHA-256 pasca-transfer tidak cocok dengan sumber — transaksi di-ROLLBACK.");
    }

    // 4. Catat 1 jejak audit sistem non-PII (hanya jumlah & checksum SHA-256).
    await targetClient.query(
      `INSERT INTO public.audit_log (actor_kind, action, entity_type, reason, changes, request_id)
       VALUES ('SYSTEM', 'cutover.master_transfer.completed', 'master_data', $1, $2::jsonb, $3)`,
      [
        "Clean Database Replacement (Opsi B): pemindahan terkendali work_unit dan person tanpa data kegiatan/sintetis",
        JSON.stringify({
          workUnitCount: targetDigest.workUnitCount,
          personCount: targetDigest.personCount,
          personInternalCount: targetDigest.personInternalCount,
          personExternalCount: targetDigest.personExternalCount,
          workUnitSha256: targetDigest.workUnitSha256,
          personSha256: targetDigest.personSha256,
          combinedSha256: targetDigest.combinedSha256,
        }),
        "m942-clean-cutover-v1",
      ],
    );

    const cleanliness = await inspectTargetCleanliness(targetClient);
    if (!cleanliness.clean) {
      fail("verifikasi kebersihan target gagal — transaksi di-ROLLBACK.");
    }

    await targetClient.query("COMMIT");
    return { targetDigest, cleanliness };
  } catch (err) {
    await targetClient.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

function argValue(argv: readonly string[], key: string): string | null {
  const a = argv.find((x) => x.startsWith(`--${key}=`));
  return a ? a.slice(key.length + 3) : null;
}

async function main(argv: readonly string[]): Promise<void> {
  const cmd = argv[0] ?? "inspect";
  const expectedMigs = migrationDirs();

  if (cmd === "inspect") {
    const src = resolveEndpoint(process.env, "CUTOVER_SOURCE");
    const c = await connectVerifiedCloud(src, true);
    try {
      const migs = await appliedMigrations(c);
      const { workUnits, persons, schemaCols } = await readMasterRowsSnapshot(c);
      const digest = computeMasterDigest(workUnits, persons);
      const sourceClean = await inspectTargetCleanliness(c);
      process.stdout.write(
        `${JSON.stringify(
          {
            command: "inspect",
            source: { database: src.database, host: src.host, appliedMigrations: migs.length, expectedMigrations: expectedMigs.length, schemaCols },
            masterDigest: digest,
            excludedFromCutover: {
              activities: sourceClean.activities,
              rosters: sourceClean.rosters,
              qrForms: sourceClean.qrForms,
              attendanceRecords: sourceClean.attendanceRecords,
              signatures: sourceClean.signatures,
              archiveVersions: sourceClean.archiveVersions,
              organizerUnits: sourceClean.organizerUnits,
              seedVolumeAuditLogs: sourceClean.seedVolumeAuditLogs,
            },
            note: "Tidak ada PII yang dicetak. Master unit penyelenggara tidak dipindahkan otomatis.",
          },
          null,
          2,
        )}\n`,
      );
    } finally {
      await c.end();
    }
    return;
  }

  if (cmd === "transfer" || cmd === "verify") {
    const src = resolveEndpoint(process.env, "CUTOVER_SOURCE");
    const tgt = resolveEndpoint(process.env, "CUTOVER_TARGET");
    assertDistinctEndpoints(src, tgt);
    const confirm = argValue(argv, "konfirmasi");
    if (confirm !== `${tgt.database}@${tgt.host}`) {
      fail(`konfirmasi target eksak wajib: --konfirmasi=${tgt.database}@${tgt.host}`);
    }

    if (cmd === "transfer") {
      const backupPath = argValue(argv, "backup");
      if (!backupPath || !existsSync(backupPath) || statSync(backupPath).size < 1024) {
        return fail("--backup=<berkas dump terverifikasi> wajib ada dan tidak kosong sebelum pemindahan master data.");
      }
      const absBackup = path.resolve(backupPath);
      if (absBackup.startsWith(path.resolve(ROOT) + path.sep)) {
        return fail("berkas backup tidak boleh berada di dalam repositori.");
      }
    }

    const srcClient = await connectVerifiedCloud(src, true);
    let srcData: { workUnits: WorkUnitTransferRow[]; persons: PersonTransferRow[] };
    let srcDigest: MasterDatasetDigest;
    try {
      const srcMigs = await appliedMigrations(srcClient);
      if (srcMigs.length !== expectedMigs.length) {
        fail(`skema sumber belum lengkap (${srcMigs.length}/${expectedMigs.length} migrasi).`);
      }
      const snap = await readMasterRowsSnapshot(srcClient);
      srcData = { workUnits: snap.workUnits, persons: snap.persons };
      srcDigest = computeMasterDigest(srcData.workUnits, srcData.persons);
    } finally {
      await srcClient.end();
    }

    const tgtClient = await connectVerifiedCloud(tgt, cmd === "verify");
    try {
      const tgtMigs = await appliedMigrations(tgtClient);
      if (tgtMigs.length !== expectedMigs.length) {
        fail(`skema target belum lengkap (${tgtMigs.length}/${expectedMigs.length} migrasi) — jalankan cloud-db.ts migrate dahulu.`);
      }

      if (cmd === "transfer") {
        const res = await executeAtomicMasterTransfer(tgtClient, srcData.workUnits, srcData.persons, srcDigest);
        process.stdout.write(
          `${JSON.stringify(
            {
              command: "transfer",
              status: "COMMITTED_AND_VERIFIED",
              target: { database: tgt.database, host: tgt.host },
              checksumMatched: digestsEqual(srcDigest, res.targetDigest),
              sourceDigest: srcDigest,
              targetDigest: res.targetDigest,
              targetCleanliness: res.cleanliness,
            },
            null,
            2,
          )}\n`,
        );
      } else {
        const tgtSnap = await readMasterRowsSnapshot(tgtClient);
        const tgtDigest = computeMasterDigest(tgtSnap.workUnits, tgtSnap.persons);
        const cleanliness = await inspectTargetCleanliness(tgtClient);
        const matched = digestsEqual(srcDigest, tgtDigest);
        process.stdout.write(
          `${JSON.stringify(
            {
              command: "verify",
              status: matched && cleanliness.clean ? "PASS" : "MISMATCH",
              target: { database: tgt.database, host: tgt.host },
              checksumMatched: matched,
              sourceDigest: srcDigest,
              targetDigest: tgtDigest,
              targetCleanliness: cleanliness,
            },
            null,
            2,
          )}\n`,
        );
        if (!matched || !cleanliness.clean) process.exit(1);
      }
    } finally {
      await tgtClient.end();
    }
    return;
  }

  fail("perintah: inspect | transfer --konfirmasi=<db>@<host> --backup=<dump> | verify --konfirmasi=<db>@<host>");
}

if (process.argv[1] && /clean-cutover-master\.ts$/.test(process.argv[1])) {
  main(process.argv.slice(2)).then(
    () => process.exit(0),
    (e: unknown) => {
      console.error(e instanceof CloudGuardError ? e.message : `Gagal: ${redactSecrets(e instanceof Error ? e.message : String(e))}`);
      process.exit(1);
    },
  );
}
