/** Agregat & checksum read-only DB dari DATABASE_URL (verifikasi sebelum/sesudah perubahan versi — docs/operasional). Tanpa data pribadi di keluaran. */
import "dotenv/config"; import pg from "pg"; import { createHash } from "node:crypto";
const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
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
process.stdout.write(JSON.stringify(out));
await c.end();
