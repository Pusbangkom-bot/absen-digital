import type { Metadata } from "next";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { listActivities, organizerOptions } from "@/modules/activities";
import { listQuery } from "@/modules/activities/interface/http";
import { ActivityList } from "../../_components/activities/activity-list";

export const metadata: Metadata = { title: "Kegiatan" };
export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  await requireAdminPage();
  const raw = Object.fromEntries(Object.entries(await searchParams).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]).filter(([, v]) => v !== undefined));
  const parsed = listQuery.safeParse(raw);
  const q = parsed.success ? parsed.data : {};
  const [data, organizers] = await Promise.all([
    listActivities({ q: q.q ?? null, category: q.kategori ?? null, status: q.status ?? null, organizerId: q.penyelenggara ?? null, from: q.dari ?? null, to: q.sampai ?? null, page: q.hal ?? 1 }),
    organizerOptions(),
  ]);
  return (
    <ActivityList
      data={data}
      organizers={organizers}
      filters={{ q: q.q ?? "", kategori: q.kategori ?? "", status: q.status ?? "", penyelenggara: q.penyelenggara ?? "", dari: q.dari ?? "", sampai: q.sampai ?? "" }}
    />
  );
}
