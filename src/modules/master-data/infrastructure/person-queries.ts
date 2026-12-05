import { db, Prisma } from "@/shared/db";
import type { PersonKind, PositionLevel } from "@/shared/domain/administrative-sort";

export type PersonListFilter = {
  kind: PersonKind;
  /** Kunci pencarian ter-normalisasi (searchKey). */
  search: string | null;
  status: "ACTIVE" | "INACTIVE" | null;
  level: PositionLevel | null;
  /** "PNS" | "PPPK" | "NONE" | "PNS:III/a" | "PPPK:IX" */
  rank: string | null;
  workUnitId: string | null;
  sort: "admin" | "name";
  limit: number;
  offset: number;
};

export type PersonListRow = {
  id: string;
  kind: PersonKind;
  full_name: string;
  nip: string | null;
  position_title: string;
  work_unit_id: string | null;
  work_unit_name: string | null;
  institution: string | null;
  rank_scheme: "PNS" | "PPPK" | null;
  rank_grade: string | null;
  position_level: PositionLevel;
  position_level_source: "AUTO" | "MANUAL";
  status: "ACTIVE" | "INACTIVE";
  version: number;
  updated_at: Date;
};

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function whereClause(f: PersonListFilter): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`p."kind" = ${f.kind}::"person_kind"`];
  if (f.status) parts.push(Prisma.sql`p."status" = ${f.status}::"record_status"`);
  if (f.level) parts.push(Prisma.sql`p."position_level" = ${f.level}::"position_level"`);
  if (f.workUnitId) parts.push(Prisma.sql`p."work_unit_id" = ${f.workUnitId}::uuid`);
  if (f.rank) {
    if (f.rank === "NONE") parts.push(Prisma.sql`p."rank_scheme" IS NULL`);
    else {
      const [scheme, grade] = f.rank.split(":");
      if (scheme === "PNS" || scheme === "PPPK") {
        parts.push(Prisma.sql`p."rank_scheme" = ${scheme}::"rank_scheme"`);
        if (grade) parts.push(Prisma.sql`p."rank_grade" = ${grade}`);
      }
    }
  }
  if (f.search) {
    const like = `%${escapeLike(f.search)}%`;
    parts.push(Prisma.sql`(p."search_text" LIKE ${like} OR wu."name_search" LIKE ${like})`);
  }
  return Prisma.join(parts, " AND ");
}

/** Semua ID (+versi) yang cocok filter, urutan stabil, dibatasi `cap + 1` (untuk deteksi kelebihan). */
export async function queryPersonIds(f: Omit<PersonListFilter, "sort" | "limit" | "offset">, cap: number): Promise<Array<{ id: string; version: number }>> {
  const where = whereClause({ ...f, sort: "admin", limit: cap, offset: 0 });
  return db().$queryRaw<Array<{ id: string; version: number }>>`
    SELECT p."id", p."version" FROM "person" p LEFT JOIN "work_unit" wu ON wu."id" = p."work_unit_id"
    WHERE ${where} ORDER BY p."sort_key" COLLATE "C", p."id" LIMIT ${cap + 1}`;
}

export async function queryPersonList(f: PersonListFilter): Promise<{ rows: PersonListRow[]; total: number }> {
  const where = whereClause(f);
  const order =
    f.sort === "name"
      ? Prisma.sql`p."name_sort_key" COLLATE "C", p."id"`
      : Prisma.sql`p."sort_key" COLLATE "C", p."id"`;
  const [rows, count] = await Promise.all([
    db().$queryRaw<PersonListRow[]>`
      SELECT p."id", p."kind", p."full_name", p."nip", p."position_title", p."work_unit_id", wu."name" AS "work_unit_name",
             p."institution", p."rank_scheme", p."rank_grade", p."position_level", p."position_level_source", p."status",
             p."version", p."updated_at"
      FROM "person" p LEFT JOIN "work_unit" wu ON wu."id" = p."work_unit_id"
      WHERE ${where}
      ORDER BY ${order}
      LIMIT ${f.limit} OFFSET ${f.offset}`,
    db().$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM "person" p LEFT JOIN "work_unit" wu ON wu."id" = p."work_unit_id" WHERE ${where}`,
  ]);
  return { rows, total: Number(count[0]?.n ?? 0) };
}

export type Reference = { table: string; column: string; count: number };

/**
 * Pemeriksaan referensi GENERIK: semua foreign key di skema `public` yang menunjuk ke tabel target
 * dibaca dari katalog PostgreSQL, lalu setiap tabel perujuk dihitung. Tabel masa depan (roster M3,
 * kehadiran M4, …) otomatis ikut diperiksa tanpa perubahan kode. FK RESTRICT tetap menjadi pengaman akhir.
 */
export async function findReferences(
  client: Pick<Prisma.TransactionClient, "$queryRaw" | "$queryRawUnsafe">,
  targetTable: string,
  id: string,
): Promise<Reference[]> {
  const fks = await client.$queryRaw<Array<{ tbl: string; col: string }>>`
    SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = ${`"${targetTable}"`}::regclass AND array_length(c.conkey, 1) = 1`;
  const refs: Reference[] = [];
  for (const fk of fks) {
    // Identifier berasal dari katalog (bukan input pengguna) dan di-quote ulang.
    const table = fk.tbl.replace(/"/g, "");
    const quotedTable = table.split(".").map((p) => `"${p.replace(/"/g, '""')}"`).join(".");
    const quotedCol = `"${fk.col.replace(/"/g, '""')}"`;
    const r = await client.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM ${quotedTable} WHERE ${quotedCol} = $1::uuid`, id);
    const n = Number(r[0]?.n ?? 0);
    if (n > 0) refs.push({ table, column: fk.col, count: n });
  }
  return refs;
}

/**
 * Versi himpunan dari findReferences: ID mana (dari daftar) yang dirujuk tabel lain mana pun (FK dari katalog).
 * Satu query per FK (bukan per orang) — layak untuk ribuan ID.
 */
export async function findReferencedIds(
  client: Pick<Prisma.TransactionClient, "$queryRaw" | "$queryRawUnsafe">,
  targetTable: string,
  ids: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  const fks = await client.$queryRaw<Array<{ tbl: string; col: string }>>`
    SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = ${`"${targetTable}"`}::regclass AND array_length(c.conkey, 1) = 1`;
  for (const fk of fks) {
    const table = fk.tbl.replace(/"/g, "");
    const quotedTable = table.split(".").map((p) => `"${p.replace(/"/g, '""')}"`).join(".");
    const quotedCol = `"${fk.col.replace(/"/g, '""')}"`;
    const rows = await client.$queryRawUnsafe<Array<{ id: string }>>(`SELECT DISTINCT ${quotedCol}::text AS id FROM ${quotedTable} WHERE ${quotedCol} = ANY($1::uuid[])`, ids);
    for (const r of rows) out.set(r.id, [...(out.get(r.id) ?? []), table]);
  }
  return out;
}

export function isForeignKeyViolation(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) return err.code === "P2003" || err.message.includes("23503");
  const e = err as { code?: string; cause?: { code?: string }; message?: string };
  return e?.code === "23503" || e?.cause?.code === "23503" || /foreign key/i.test(String(e?.message ?? ""));
}

export function isUniqueViolation(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) return err.code === "P2002";
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}
