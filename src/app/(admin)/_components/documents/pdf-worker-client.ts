/**
 * M9.3C — bila API mengembalikan `{ pdfWorker: { url, ticket } }` (staging cloud), ambil PDF dari worker dengan tiket
 * sekali pakai di BADAN POST (bukan URL), tanpa cookie & tanpa referrer. Respons lain dikembalikan apa adanya, sehingga
 * alur unduh M8 (blob, nama berkas, pesan galat) tetap sama.
 */
export async function followPdfWorker(res: Response): Promise<Response> {
  if (!res.ok || !(res.headers.get("content-type") ?? "").includes("application/json")) return res;
  const j = (await res.clone().json().catch(() => null)) as { pdfWorker?: { url?: unknown; ticket?: unknown } } | null;
  const w = j?.pdfWorker;
  if (!w || typeof w.url !== "string" || typeof w.ticket !== "string" || !w.url.startsWith("https://")) return res;
  return fetch(w.url, {
    method: "POST",
    mode: "cors",
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ticket: w.ticket }),
  });
}
