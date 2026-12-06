/**
 * M9.3 — Target deploy eksplisit (lokal vs cloud) dan kebijakan turunannya. Fungsi murni (env diteruskan) agar teruji.
 *
 * - `ABSEN_DEPLOY_TARGET` tidak diset → `local` (perilaku M8 tidak berubah).
 * - `cloud` (Netlify/Cloud Run) bersifat FAIL-CLOSED: APP_BASE_URL wajib HTTPS, DATABASE_URL wajib host non-lokal
 *   dengan TLS (`sslmode=require|verify-ca|verify-full`), mesin PDF wajib dinyatakan eksplisit (tidak ada fallback ke
 *   render sinkron di fungsi), header IP klien wajib dinyatakan eksplisit, runner finalisasi tidak pernah aktif.
 * Pesan galat tidak pernah memuat nilai rahasia.
 */
export type DeployTarget = "local" | "cloud";
/**
 * `local` = Chromium in-process (M8);
 * `unavailable` = fitur PDF ditolak jelas (503);
 * `worker` = worker PDF terpisah;
 * `browser-print` = pencetakan via browser (`window.print()`) + finalisasi berbasis snapshot (M9.4).
 */
export type PdfEngine = "local" | "unavailable" | "worker" | "browser-print";

type Env = Readonly<Record<string, string | undefined>>;

import { LOCAL_UPLOAD_MAX_BYTES } from "./upload-limit";

export { LOCAL_UPLOAD_MAX_BYTES };
/** Staging cloud (DEC-M92-11): fungsi Netlify membatasi payload biner ±4,5 MB (base64 dari 6 MB) → margin untuk header. */
export const CLOUD_UPLOAD_MAX_BYTES = 4_400_000;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const TLS_MODES = new Set(["require", "verify-ca", "verify-full"]);
const HEADER_RE = /^[a-z0-9-]{1,64}$/;

export class DeployConfigError extends Error {
  constructor(readonly fields: string[]) {
    super(`Konfigurasi deploy cloud tidak valid: ${fields.join(", ")}`);
    this.name = "DeployConfigError";
  }
}

export function deployTarget(env: Env = process.env): DeployTarget {
  const v = env.ABSEN_DEPLOY_TARGET;
  if (v === undefined || v === "" || v === "local") return "local";
  if (v === "cloud") return "cloud";
  throw new DeployConfigError(["ABSEN_DEPLOY_TARGET"]);
}

export function pdfEngine(env: Env = process.env): PdfEngine {
  const t = deployTarget(env);
  const v = env.PDF_ENGINE;
  if (t === "local") {
    if (v === undefined || v === "" || v === "local") return "local";
    if (v === "unavailable" || v === "browser-print") return v;
    throw new DeployConfigError(["PDF_ENGINE"]);
  }
  // Cloud: wajib eksplisit; `local` (Chromium di fungsi) dilarang.
  if (v === "unavailable" || v === "worker" || v === "browser-print") return v;
  throw new DeployConfigError(["PDF_ENGINE"]);
}

/** Runner finalisasi in-process hanya untuk target lokal bermesin `local` (dan tidak dimatikan lewat FINALIZATION_RUNNER=0). */
export function finalizationRunnerEnabled(env: Env = process.env): boolean {
  if (deployTarget(env) !== "local" || env.FINALIZATION_RUNNER === "0") return false;
  try {
    return pdfEngine(env) === "local";
  } catch {
    return false;
  }
}

/** Batas unggah Excel (master & jadwal) per target. Kontrak lokal/produksi tetap 5 MB. */
export function uploadMaxBytes(env: Env = process.env): number {
  return deployTarget(env) === "cloud" ? CLOUD_UPLOAD_MAX_BYTES : LOCAL_UPLOAD_MAX_BYTES;
}

/**
 * Header IP klien tepercaya. Lokal: perilaku M8 (`x-forwarded-for` paling kiri, lalu `x-real-ip`).
 * Cloud: HANYA header yang dinyatakan eksplisit di `ABSEN_CLIENT_IP_HEADER` (ditetapkan platform, diverifikasi di
 * staging); header lain — termasuk `x-forwarded-for` kiriman klien — diabaikan. Header tidak ada → IP null.
 */
export function clientIpFromHeaders(headers: { get(name: string): string | null }, env: Env = process.env): string | null {
  if (deployTarget(env) === "local") {
    const fwd = headers.get("x-forwarded-for");
    return fwd ? (fwd.split(",")[0]?.trim() ?? null) : (headers.get("x-real-ip") ?? null);
  }
  const name = (env.ABSEN_CLIENT_IP_HEADER ?? "").toLowerCase();
  if (!HEADER_RE.test(name) || name === "x-forwarded-for" || name === "x-real-ip") throw new DeployConfigError(["ABSEN_CLIENT_IP_HEADER"]);
  const raw = headers.get(name);
  if (!raw) return null;
  const ip = raw.split(",")[0]?.trim() ?? "";
  return /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip : null;
}

/** Validasi menyeluruh konfigurasi cloud. Mengembalikan daftar nama variabel yang bermasalah (tanpa nilai). */
export function cloudConfigProblems(env: Env = process.env): string[] {
  if (deployTarget(env) !== "cloud") return [];
  const bad: string[] = [];
  try {
    const u = new URL(env.APP_BASE_URL ?? "");
    if (u.protocol !== "https:" || LOCAL_HOSTS.has(u.hostname)) bad.push("APP_BASE_URL");
  } catch {
    bad.push("APP_BASE_URL");
  }
  try {
    const d = new URL(env.DATABASE_URL ?? "");
    const mode = d.searchParams.get("sslmode") ?? "";
    // `uselibpqcompat` menurunkan `sslmode=require` di node-postgres menjadi tanpa verifikasi sertifikat → ditolak.
    if (!/^postgres(ql)?:$/.test(d.protocol) || LOCAL_HOSTS.has(d.hostname) || !TLS_MODES.has(mode) || d.searchParams.has("uselibpqcompat")) bad.push("DATABASE_URL");
  } catch {
    bad.push("DATABASE_URL");
  }
  try {
    const e = pdfEngine(env);
    if (e === "worker") {
      try {
        const w = new URL(env.WORKER_BASE_URL ?? "");
        if (w.protocol !== "https:") bad.push("WORKER_BASE_URL");
      } catch {
        bad.push("WORKER_BASE_URL");
      }
      if ((env.WORKER_SERVICE_TOKEN ?? "").length < 32) bad.push("WORKER_SERVICE_TOKEN");
      if ((env.DOWNLOAD_TICKET_SECRET ?? "").length < 32) bad.push("DOWNLOAD_TICKET_SECRET");
    }
  } catch {
    bad.push("PDF_ENGINE");
  }
  const role = env.ABSEN_RUNTIME_ROLE ?? "web";
  if (role !== "web" && role !== "worker") bad.push("ABSEN_RUNTIME_ROLE");
  // Header IP klien hanya relevan untuk peran web (Netlify); worker tidak menerima lalu lintas publik pengisian.
  if (role === "web") {
    try {
      clientIpFromHeaders({ get: () => null }, env);
    } catch {
      bad.push("ABSEN_CLIENT_IP_HEADER");
    }
  }
  if (env.ENABLE_PDF_POC === "1") bad.push("ENABLE_PDF_POC");
  return bad;
}

export type StartupAction = "ok" | "exit" | "reject";
/** Preflight gagal: lokal → keluar proses (M8, fail-closed); cloud → tolak (lempar) tanpa mematikan runtime serverless. */
export function startupFailureAction(env: Env = process.env): Exclude<StartupAction, "ok"> {
  return deployTarget(env) === "cloud" ? "reject" : "exit";
}
