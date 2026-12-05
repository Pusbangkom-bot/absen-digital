import type { Metadata } from "next";
import { Suspense } from "react";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { activityLog, type LogGroup, type LogOutcome } from "@/modules/governance";
import { ActivityLogView } from "../_components/governance/activity-log";

export const metadata: Metadata = { title: "Riwayat Aktivitas" };
export const dynamic = "force-dynamic";

const GROUPS = ["FINALISASI", "ARSIP", "BUKA_KEMBALI", "KOREKSI", "UJI_COBA", "HAPUS", "LAINNYA_ID", "RETENSI", "KEGIATAN", "AKSES"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** M7 §10 — Riwayat Aktivitas admin (audit teredaksi, append-only, berhalaman; tanpa ekspor). `lengkap=1` = penelusuran audit lengkap (hanya baca). */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const filters = {
    dari: DATE.test(s("dari")) ? s("dari") : "",
    sampai: DATE.test(s("sampai")) ? s("sampai") : "",
    aksi: GROUPS.includes(s("aksi")) ? s("aksi") : "",
    hasil: ["BERHASIL", "GAGAL", "DIBATALKAN"].includes(s("hasil")) ? s("hasil") : "",
    kegiatan: UUID.test(s("kegiatan")) ? s("kegiatan") : "",
  };
  const data = await activityLog({ from: filters.dari || null, to: filters.sampai || null, group: (filters.aksi || null) as LogGroup | null, outcome: (filters.hasil || null) as LogOutcome | null, activityId: filters.kegiatan || null, page: Number(s("hal")) || 1, trace: s("lengkap") === "1" });
  return (
    <Suspense>
      <ActivityLogView data={data} filters={filters} />
    </Suspense>
  );
}
