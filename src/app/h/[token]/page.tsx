import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { publicState } from "@/modules/attendance";
import { AppError } from "@/shared/errors";
import { PublicAttendance } from "../_components/public-attendance";
import { PublicFrame } from "../_components/public-frame";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Daftar Hadir",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

/**
 * Halaman PUBLIK pengisian daftar hadir (M4). Tanpa login/sidebar. Token hanya diteruskan ke API lewat badan
 * permintaan; tidak ditulis ke log/analytics (tidak ada skrip pihak ketiga). Token tidak valid/draf → 404 netral.
 */
export default async function PublicFormPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let initial;
  try {
    initial = await publicState(token);
  } catch (err) {
    if (err instanceof AppError && err.code === "FORM_NOT_FOUND") notFound();
    throw err;
  }
  return (
    <PublicFrame>
      <PublicAttendance token={token} initial={initial} />
    </PublicFrame>
  );
}
