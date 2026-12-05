// M8 Final Validation/Gate — checksum tambahan READ-ONLY untuk verifikasi backup/pulih (void, kit, arsip, retensi, Riwayat, audit penuh, sesi, form).
//   node scripts/m8-extra-checksums.mjs <db_sumber> <db_salinan>
import "dotenv/config";
import { createHash } from "node:crypto";
import pg from "pg";
const Q = {
  void: `select record_id::text a, reason_code b from attendance_void order by 1`,
  kit_version_item: `select version_id::text a, item_id::text b, position::text c, label d from kit_version_item order by 1,2`,
  archive: `select id::text a, sha256 b, byte_size::text c from document_archive order by 1`,
  archive_blob: `select archive_id::text a, encode(sha256(pdf),'hex') b from document_archive_blob order by 1`,
  retention_hold: `select id::text a, activity_id::text b, action c from retention_hold_event order by 1`,
  retention_policy: `select id::text a, version_no::text b from retention_policy_version order by 1`,
  cleanup: `select id::text a, scope b, hidden_count::text c from activity_log_cleanup order by 1`,
  hidden: `select audit_log_id::text a, cleanup_id::text b from activity_log_hidden order by 1`,
  audit_full: `select id::text a, md5(concat_ws('|',occurred_at,actor_session_id,actor_kind,action,entity_type,entity_id,activity_id,reason,changes::text,request_id)) b from audit_log order by id`,
  sessions: `select id::text a, version::text b, status::text c from session order by 1`,
  forms: `select id::text a, version::text b, enabled::text c from attendance_form order by 1`,
};
const out = {};
for (const db of process.argv.slice(2)) {
  const u = new URL(process.env.DATABASE_URL); u.pathname = "/" + db;
  const c = new pg.Client({ connectionString: u.toString() }); await c.connect();
  await c.query("SET default_transaction_read_only = on");
  out[db] = {};
  for (const [k, q] of Object.entries(Q)) {
    try { const r = await c.query(q); out[db][k] = `${r.rowCount}:${createHash("sha256").update(r.rows.map((x) => Object.values(x).join("|")).join("\n")).digest("hex").slice(0, 16)}`; }
    catch (e) { out[db][k] = "ERR " + e.message.slice(0, 60); }
  }
  await c.end();
}
const [a, b] = Object.keys(out);
console.warn(JSON.stringify(out[a]));
console.warn("beda:", Object.keys(out[a]).filter((k) => out[a][k] !== out[b][k]));
