"use client";

import { Download } from "lucide-react";
import * as React from "react";
import { Button } from "@/shared/ui/button";

const VARIANTS = [
  { value: "peserta", label: "Peserta Pelatihan" },
  { value: "pengajar", label: "Pengajar Pelatihan" },
  { value: "nonpelatihan", label: "Nonpelatihan" },
] as const;

/** Unduh langsung PDF PoC berdata sintetis (server-side Chromium). Mode pengembangan saja. */
export function PdfPocPanel() {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  async function download(variant: string, orientation: "portrait" | "landscape") {
    const key = `${variant}-${orientation}`;
    setBusy(key);
    setError(null);
    try {
      const res = await fetch(`/api/admin/pdf-poc?variant=${variant}&orientation=${orientation}`, { credentials: "same-origin" });
      if (!res.ok) {
        setError(res.status === 401 ? "Sesi Anda telah berakhir. Silakan masuk kembali." : "Dokumen PDF gagal dibuat. Silakan coba lagi.");
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get("content-disposition") ?? "";
      const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? "daftar-hadir.pdf";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError("Tidak dapat terhubung ke server. Periksa koneksi lalu coba lagi.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 md:grid-cols-3">
        {VARIANTS.map((v) => (
          <div key={v.value} className="flex flex-col gap-2 rounded-[var(--radius-sm)] border border-line p-3">
            <p className="text-[13px] font-medium text-fg">{v.label}</p>
            <div className="flex flex-wrap gap-2">
              {(["portrait", "landscape"] as const).map((o) => (
                <Button
                  key={o}
                  size="sm"
                  variant="secondary"
                  loading={busy === `${v.value}-${o}`}
                  disabled={busy !== null && busy !== `${v.value}-${o}`}
                  onClick={() => download(v.value, o)}
                >
                  <Download aria-hidden="true" />
                  {o === "portrait" ? "A4 Portrait" : "A4 Landscape"}
                </Button>
              ))}
            </div>
          </div>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
