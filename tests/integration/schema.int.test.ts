import { afterAll, describe, expect, it } from "vitest";
import { db } from "@/shared/db";

afterAll(async () => {
  await db().$disconnect();
});

describe("migrasi M1 — objek SQL manual (docs/06 §11)", () => {
  it("partial unique index satu admin aktif ada", async () => {
    const rows = await db().$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes WHERE tablename = 'admin_account' AND indexname = 'admin_account_single_active'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.indexdef).toMatch(/UNIQUE INDEX .* WHERE is_active/);
  });

  it("trigger append-only audit_log ada", async () => {
    const rows = await db().$queryRaw<Array<{ tgname: string }>>`
      SELECT tgname FROM pg_trigger WHERE tgrelid = 'audit_log'::regclass AND NOT tgisinternal ORDER BY tgname`;
    expect(rows.map((r) => r.tgname)).toEqual(["audit_log_append_only", "audit_log_no_truncate"]);
  });

  it("audit_log menolak UPDATE, DELETE, dan TRUNCATE", async () => {
    const row = await db().auditLog.create({ data: { actorKind: "SYSTEM", action: "test.append_only" } });
    await expect(db().auditLog.update({ where: { id: row.id }, data: { action: "diubah" } })).rejects.toThrow();
    await expect(db().auditLog.delete({ where: { id: row.id } })).rejects.toThrow();
    await expect(db().$executeRawUnsafe('TRUNCATE "audit_log"')).rejects.toThrow();
    const still = await db().auditLog.findUnique({ where: { id: row.id } });
    expect(still?.action).toBe("test.append_only");
  });

  it("hanya satu akun administrator aktif yang diizinkan database", async () => {
    await db().adminAccount.create({ data: { username: "uji_satu", passwordHash: "x", passwordChangedAt: new Date() } });
    await expect(
      db().adminAccount.create({ data: { username: "uji_dua", passwordHash: "x", passwordChangedAt: new Date() } }),
    ).rejects.toThrow();
    await db().adminAccount.deleteMany({ where: { username: "uji_satu" } });
  });

  it("username wajib ter-normalisasi (CHECK)", async () => {
    await expect(
      db().adminAccount.create({ data: { username: "Admin Besar", passwordHash: "x", passwordChangedAt: new Date(), isActive: false } }),
    ).rejects.toThrow();
  });

  it("FK admin_session → admin_account RESTRICT (tidak ada cascade riwayat)", async () => {
    const rows = await db().$queryRaw<Array<{ confdeltype: string }>>`
      SELECT confdeltype::text AS confdeltype FROM pg_constraint WHERE conname = 'admin_session_account_id_fkey'`;
    expect(rows[0]!.confdeltype).toBe("r");
  });

  it("tidak ada tabel manajemen pengguna/peran", async () => {
    const rows = await db().$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`;
    const names = rows.map((r) => r.table_name);
    expect(names).toEqual(
      expect.arrayContaining(["admin_account", "admin_session", "rate_limit_bucket", "audit_log", "organizer_unit", "activity_category"]),
    );
    expect(names.some((n) => /role|user|group|grup|peran/.test(n))).toBe(false);
  });
});
