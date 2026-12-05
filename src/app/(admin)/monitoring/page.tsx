import type { Metadata } from "next";
import { Suspense } from "react";
import { categoryOptions, organizerOptions } from "@/modules/activities";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { monitoringCenter, type CenterStatusFilter } from "@/modules/monitoring";
import { MonitoringCenter } from "../_components/monitoring/monitoring-center";

export const metadata: Metadata = { title: "Monitoring Center" };
export const dynamic = "force-dynamic";

const STATUSES = ["AKTIF", "BERLANGSUNG", "TERJADWAL", "SELESAI", "FINAL"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const filters = {
    q: s("q").slice(0, 100),
    kategori: /^[A-Z_]{2,40}$/.test(s("kategori")) ? s("kategori") : "",
    penyelenggara: UUID.test(s("penyelenggara")) ? s("penyelenggara") : "",
    status: STATUSES.includes(s("status")) ? s("status") : "",
    dari: DATE.test(s("dari")) ? s("dari") : "",
    sampai: DATE.test(s("sampai")) ? s("sampai") : "",
    hal: /^\d{1,5}$/.test(s("hal")) ? s("hal") : "",
  };
  const [initial, organizers] = await Promise.all([
    monitoringCenter({ q: filters.q || null, category: filters.kategori || null, organizerId: filters.penyelenggara || null, status: (filters.status || null) as CenterStatusFilter | null, from: filters.dari || null, to: filters.sampai || null, page: Number(filters.hal || 1) }),
    organizerOptions(),
  ]);
  return (
    <Suspense>
      <MonitoringCenter initial={initial} filters={filters} categories={categoryOptions().map((c) => ({ code: c.code, name: c.name }))} organizers={organizers} />
    </Suspense>
  );
}
