import { listPersons, listWorkUnits, personStats, POSITION_LEVELS, type PersonListQuery } from "@/modules/master-data";
import type { PersonKind, PositionLevel } from "@/modules/master-data/client";
import { PersonDirectory, type DirectoryFilters } from "./person-directory";

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function one(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RANK = /^(NONE|PNS|PPPK)(:[IVX]+(\/[a-e])?)?$/;

/** Halaman daftar master (server): membaca parameter URL, memuat SATU halaman data (server-side). */
export async function DirectoryPage({ kind, searchParams }: { kind: PersonKind; searchParams: SearchParams }) {
  const sp = await searchParams;
  const status = one(sp.status);
  const level = one(sp.tingkat);
  const rank = one(sp.gol);
  const unit = one(sp.unit);
  const per = Number(one(sp.per) || "25");
  const filters: DirectoryFilters = {
    q: one(sp.q).slice(0, 100),
    status: status === "ACTIVE" || status === "INACTIVE" ? status : "",
    level: (POSITION_LEVELS as readonly string[]).includes(level) ? level : "",
    rank: RANK.test(rank) ? rank : "",
    unit: kind === "INTERNAL" && UUID.test(unit) ? unit : "",
    sort: one(sp.urut) === "name" ? "name" : "admin",
    pageSize: [25, 50, 100].includes(per) ? per : 25,
  };
  const query: PersonListQuery = {
    kind,
    q: filters.q || null,
    status: (filters.status || null) as PersonListQuery["status"],
    level: (filters.level || null) as PositionLevel | null,
    rank: filters.rank || null,
    workUnitId: filters.unit || null,
    sort: filters.sort,
    page: Math.max(1, Number(one(sp.hal) || "1") || 1),
    pageSize: filters.pageSize,
  };
  const [data, stats, units] = await Promise.all([
    listPersons(query),
    personStats(kind),
    filters.unit ? listWorkUnits({ limit: 500 }) : Promise.resolve([]),
  ]);
  const unitFilter = filters.unit ? (units.find((u) => u.id === filters.unit) ?? null) : null;
  return (
    <PersonDirectory
      kind={kind}
      data={data}
      stats={stats}
      filters={filters}
      unitFilter={unitFilter ? { id: unitFilter.id, name: unitFilter.name } : null}
    />
  );
}
