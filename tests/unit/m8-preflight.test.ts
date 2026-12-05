import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EXPECTED_MIGRATIONS } from "@/shared/startup/expected-schema";
import { compareMigrations, formatPreflight } from "@/shared/startup/preflight";

const done = (names: readonly string[]) => names.map((name) => ({ name, finished: true, rolledBack: false }));

describe("M8 Startup Preflight (RSK-82) — logika murni", () => {
  it("daftar migrasi build = folder prisma/migrations (urutan sama)", () => {
    const dirs = readdirSync(path.join(process.cwd(), "prisma", "migrations"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    expect([...EXPECTED_MIGRATIONS]).toEqual(dirs);
  });
  it("cocok → tanpa masalah; tertinggal → SCHEMA_BEHIND; tidak dikenal → SCHEMA_AHEAD; gagal → MIGRATION_FAILED", () => {
    expect(compareMigrations(done(EXPECTED_MIGRATIONS))).toEqual([]);
    expect(compareMigrations(done(EXPECTED_MIGRATIONS.slice(0, -1))).map((p) => p.code)).toEqual(["SCHEMA_BEHIND"]);
    expect(compareMigrations(done([...EXPECTED_MIGRATIONS, "20991231000000_masa_depan"])).map((p) => p.code)).toEqual(["SCHEMA_AHEAD"]);
    const failed = [...done(EXPECTED_MIGRATIONS.slice(0, -1)), { name: EXPECTED_MIGRATIONS.at(-1)!, finished: false, rolledBack: false }];
    expect(compareMigrations(failed).map((p) => p.code)).toEqual(["MIGRATION_FAILED", "SCHEMA_BEHIND"]);
    // Migrasi yang di-rollback lalu diterapkan ulang tidak dianggap gagal.
    const rolled = [...done(EXPECTED_MIGRATIONS), { name: EXPECTED_MIGRATIONS.at(-1)!, finished: false, rolledBack: true }];
    expect(compareMigrations(rolled)).toEqual([]);
  });
  it("pesan operator berbahasa Indonesia, menyebut tindakan, tanpa rahasia", () => {
    const msg = formatPreflight({ ok: false, problems: compareMigrations(done(EXPECTED_MIGRATIONS.slice(0, -1))), applied: EXPECTED_MIGRATIONS.length - 1, expected: EXPECTED_MIGRATIONS.length, latestApplied: null, latestExpected: EXPECTED_MIGRATIONS.at(-1)! });
    expect(msg).toContain("SERVER TIDAK DIJALANKAN");
    expect(msg).toContain("npm run db:deploy");
    expect(msg).toContain("Tidak ada migrasi otomatis");
    expect(msg).not.toMatch(/postgres(ql)?:\/\//i);
  });
});
