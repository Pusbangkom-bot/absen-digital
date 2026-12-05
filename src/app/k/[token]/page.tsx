import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { correctionState } from "@/modules/attendance";
import { AppError } from "@/shared/errors";
import { PublicFrame } from "../../h/_components/public-frame";
import { CorrectionForm } from "../_components/correction-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Pengisian Ulang Daftar Hadir",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

/**
 * M7 §7 — halaman PUBLIK pengisian ulang individual (tanpa login). Hanya sasaran grant (nama, form, sesi tetap);
 * tidak menampilkan daftar nama/sesi lain. Token tidak dikenal → 404 netral; dipakai/dicabut/kedaluwarsa → pesan.
 */
export default async function CorrectionPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let initial;
  try {
    initial = await correctionState(token);
  } catch (err) {
    if (err instanceof AppError && err.code === "GRANT_UNAVAILABLE") notFound();
    throw err;
  }
  return (
    <PublicFrame>
      <CorrectionForm token={token} initial={initial} />
    </PublicFrame>
  );
}
