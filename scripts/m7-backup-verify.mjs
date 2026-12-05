/**
 * M7 — cadangan operasional + uji pulih TERISOLASI (non-destruktif terhadap absen_dev).
 *   node scripts/m7-backup-verify.mjs <db_sumber> <db_salinan_baru> [--migrate]
 * 1) pg_dump -Fc sumber → var/backup/<sumber>_<BACKUP_LABEL|pre_cutover>_<waktu>.dump (+ SHA-256 berkas)
 * 2) CREATE DATABASE salinan (WAJIB belum ada; tidak pernah DROP) → pg_restore
 * 3) agregat & checksum sumber vs salinan (harus identik)
 * 4) --migrate: prisma migrate deploy pada SALINAN saja → agregat ulang (hanya tabel M7 baru & _migrations boleh beda)
 * Kredensial dari DATABASE_URL lewat env PGPASSWORD (tidak di argumen/log).
 */
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync } from "node:fs";
import path from "node:path";
import pg from "pg";

const [src, copy, flag] = process.argv.slice(2);
if (!src || !copy || copy === src || !/(_restore|_check|_copy|_m7c|_m8c)/.test(copy)) throw new Error("Nama salinan harus berbeda & bertanda salinan (mis. absen_restore_m7c).");
const base = new URL(process.env.DATABASE_URL);
const bin = path.join(process.cwd(), ".local", "pgsql", "bin");
const env = { ...process.env, PGPASSWORD: decodeURIComponent(base.password) };
const conn = ["-h", base.hostname, "-p", base.port, "-U", decodeURIComponent(base.username)];
const urlOf = (d) => { const u = new URL(base); u.pathname = "/" + d; return u.toString(); };
const sha = (f) => new Promise((res) => { const h = createHash("sha256"); createReadStream(f).on("data", (c) => h.update(c)).on("end", () => res(h.digest("hex"))); });

async function counts(d) {
  const c = new pg.Client({ connectionString: urlOf(d) }); await c.connect();
  await c.query("SET default_transaction_read_only = on");
  const out = {};
  const tables = (await c.query(`select tablename from pg_tables where schemaname='public' and tablename not like '\_prisma%' order by 1`)).rows.map((r) => r.tablename);
  for (const t of tables) out[t] = (await c.query(`select count(*)::int n from "${t}"`)).rows[0].n;
  const h = (rows) => createHash("sha256").update(rows.map((r) => Object.values(r).join("|")).join("\n")).digest("hex").slice(0, 16);
  out._chk_attendance = h((await c.query(`select id, integrity_sha256, status from attendance_record order by id`)).rows);
  out._chk_signature = h((await c.query(`select id, sha256 from attendance_signature order by id`)).rows);
  out._chk_person = h((await c.query(`select id, version, sort_key from person order by id`)).rows);
  out._chk_roster = h((await c.query(`select id, version, status from roster_entry order by id`)).rows);
  out._chk_activity = h((await c.query(`select id, version, status, deleted_at from activity order by id`)).rows);
  out._chk_audit = h((await c.query(`select id, action from audit_log order by id`)).rows);
  out._migrations = (await c.query(`select count(*)::int n from _prisma_migrations where finished_at is not null`)).rows[0].n;
  await c.end();
  return out;
}
const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).map((k) => `${k}: ${a[k]} -> ${b[k]}`);

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
mkdirSync("var/backup", { recursive: true });
const file = path.join("var", "backup", `${src}_${process.env.BACKUP_LABEL ?? "pre_cutover"}_${stamp}.dump`);
const before = await counts(src);
execFileSync(path.join(bin, "pg_dump.exe"), [...conn, "-Fc", "-f", file, src], { env, stdio: ["ignore", "ignore", "inherit"] });
const fileSha = await sha(file);
const admin = new pg.Client({ connectionString: urlOf("postgres") }); await admin.connect();
const exists = (await admin.query("select 1 from pg_database where datname = $1", [copy])).rowCount;
if (exists) throw new Error(`DB ${copy} sudah ada — tidak ditimpa.`);
await admin.query(`CREATE DATABASE "${copy}"`); await admin.end();
execFileSync(path.join(bin, "pg_restore.exe"), [...conn, "--no-owner", "-d", copy, file], { env, stdio: ["ignore", "ignore", "inherit"] });
const restored = await counts(copy);
const after = await counts(src);
const report = { backup: file, backupSha256: fileSha, sourceUnchangedDuringBackup: diff(before, after), restoreDiff: diff(before, restored), source: before };
if (flag === "--migrate") {
  execFileSync(process.execPath, [path.join("node_modules", "prisma", "build", "index.js"), "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: urlOf(copy) }, stdio: ["ignore", "ignore", "inherit"] });
  const migrated = await counts(copy);
  report.migratedDiff = diff(restored, migrated);
}
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
