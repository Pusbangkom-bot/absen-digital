import "server-only";
import { NextResponse } from "next/server";
import { pdfEngine } from "@/shared/config/deploy-target";
import { AppError } from "@/shared/errors";
import { logger } from "@/shared/logging/logger";
import { issueTicket, type TicketInput } from "@/shared/security/download-ticket";

/**
 * M9.3C / M9.4 — jembatan kebijakan mesin PDF. Dipanggil SETELAH otorisasi admin (+CSRF untuk mutasi).
 * - `local`: render in-process seperti M8 (pemanggil melanjutkan jalur lama).
 * - `worker`: terbitkan tiket sekali pakai (≤60 s) → klien mengirim tiket di BADAN POST ke worker; tidak ada PDF yang
 *   melewati fungsi Netlify (batas respons 6/20 MB).
 * - `browser-print`: pencetakan dokumen lewat browser (`window.print()`) dan finalisasi berbasis snapshot (M9.4).
 * - `unavailable`: 503 jelas.
 */
export function pdfDelivery(): "local" | "worker" | "browser-print" {
  const e = pdfEngine();
  if (e === "unavailable") throw new AppError("PDF_ENGINE_UNAVAILABLE");
  return e;
}

export function workerTicketResponse(input: TicketInput): NextResponse {
  const base = process.env.WORKER_BASE_URL ?? "";
  const secret = process.env.DOWNLOAD_TICKET_SECRET ?? "";
  const ticket = issueTicket(input, secret);
  return NextResponse.json(
    { pdfWorker: { url: `${base.replace(/\/+$/, "")}/v1/unduh`, ticket } },
    { status: 200, headers: { "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer" } },
  );
}

/** Percepat pemrosesan job finalisasi (best effort, ≤2 s). Pemicu tahan-gagal tetap sapuan terjadwal ke worker. */
export async function kickFinalizationWorker(): Promise<void> {
  if (pdfEngine() !== "worker") return;
  const base = (process.env.WORKER_BASE_URL ?? "").replace(/\/+$/, "");
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 2_000);
  try {
    await fetch(`${base}/v1/finalisasi/sapu`, { method: "POST", headers: { Authorization: `Bearer ${process.env.WORKER_SERVICE_TOKEN ?? ""}` }, signal: ac.signal });
  } catch {
    logger.info("finalization.kick.deferred", {});
  } finally {
    clearTimeout(t);
  }
}
