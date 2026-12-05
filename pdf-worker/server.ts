/**
 * M9.3C — Worker PDF Absen Digital (Google Cloud Run). Mesin PDF yang SAMA dengan aplikasi (modul `documents` &
 * `archive`, template M1/M6, kop `assets/kop-surat.png`, worker merge `workers/`), dijalankan di container Linux.
 *
 * Endpoint:
 *   GET  /healthz                 — 200 bila siap (tanpa detail).
 *   POST /v1/unduh                — unduh PDF dinamis / arsip final dengan tiket sekali pakai (badan JSON {ticket}).
 *                                   Origin wajib = APP_BASE_URL (CORS hanya origin itu). Tiket: HMAC, ≤60 s, terikat sesi
 *                                   admin aktif, dikonsumsi atomik di DB. Respons attachment, no-store.
 *   POST /v1/finalisasi/sapu      — proses job finalisasi tertunda (lease/fencing M7) selama permintaan berlangsung.
 *                                   Hanya dengan `Authorization: Bearer <WORKER_SERVICE_TOKEN>` (Cloud Scheduler / kick).
 * Tidak ada endpoint render tanpa autentikasi. Arial wajib terpasang (fail-closed: tanpa font substitusi).
 * Jalankan: `node --import tsx pdf-worker/server.ts` (PORT dari Cloud Run).
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import http from "node:http";
import { downloadArchive, runFinalizationOnce } from "@/modules/archive";
import { generateActivityDocument, warmDocumentAssets } from "@/modules/documents";
import { serverEnv } from "@/shared/config/env";
import { AppError, toEnvelope } from "@/shared/errors";
import { logger } from "@/shared/logging/logger";
import { safeEqual } from "@/shared/security/crypto";
import { consumeTicket, TicketError, ticketSessionActive, verifyTicket } from "@/shared/security/download-ticket";
import { runStartupPreflight } from "@/shared/startup/preflight";

const MAX_BODY = 4096;
const SWEEP_BUDGET_MS = 50 * 60_000;
const OWNER = `cloudrun:${process.env.K_REVISION ?? "lokal"}:${randomUUID()}`;

export function arialAvailable(): boolean {
  if (process.platform === "win32") return existsSync("C:\\Windows\\Fonts\\arial.ttf");
  try {
    return /arial/i.test(execFileSync("fc-list", [":family=Arial", "family"], { encoding: "utf8", timeout: 5000 }));
  } catch {
    return false;
  }
}

function send(res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra });
  res.end(data);
}

function fail(res: http.ServerResponse, err: unknown, cors: Record<string, string>): void {
  if (err instanceof TicketError) {
    const status = err.reason === "SESSION_INVALID" ? 401 : 403;
    return send(res, status, { error: { code: "DOWNLOAD_TICKET_INVALID", message: "Tautan unduhan tidak berlaku. Silakan klik Unduh lagi." } }, cors);
  }
  if (!(err instanceof AppError)) logger.error("worker.error", { error: err instanceof Error ? err.name : "unknown" });
  const env = toEnvelope(err);
  send(res, env.status, env.body, cors);
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > MAX_BODY) throw new AppError("PAYLOAD_TOO_LARGE");
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new AppError("VALIDATION_FAILED");
  }
}

export function createWorkerServer(opts: { appOrigin: string; serviceToken: string; ticketSecret: string; fontOk: () => boolean }): http.Server {
  const corsFor = (origin: string | undefined): Record<string, string> =>
    origin === opts.appOrigin
      ? { "Access-Control-Allow-Origin": opts.appOrigin, "Access-Control-Expose-Headers": "Content-Disposition", Vary: "Origin" }
      : { Vary: "Origin" };

  return http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://worker.invalid");
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    const cors = corsFor(origin);
    void (async () => {
      try {
        if (req.method === "GET" && url.pathname === "/healthz") return send(res, opts.fontOk() ? 200 : 503, { ok: opts.fontOk() });

        if (url.pathname === "/v1/unduh") {
          if (req.method === "OPTIONS") {
            if (origin !== opts.appOrigin) return send(res, 403, { error: { code: "FORBIDDEN_ORIGIN" } });
            res.writeHead(204, { ...cors, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" });
            return res.end();
          }
          if (req.method !== "POST") return send(res, 405, { error: { code: "METHOD_NOT_ALLOWED" } }, cors);
          if (origin !== opts.appOrigin) throw new AppError("FORBIDDEN_ORIGIN");
          if (!opts.fontOk()) throw new AppError("PDF_ENGINE_UNAVAILABLE");
          const body = (await readJson(req)) as { ticket?: unknown };
          const t = verifyTicket(body?.ticket, opts.ticketSecret);
          if (!(await ticketSessionActive(t))) throw new TicketError("SESSION_INVALID");
          if (!(await consumeTicket(t))) throw new TicketError("REPLAYED");
          const actor = { sessionId: t.sid, requestId: (req.headers["x-cloud-trace-context"] as string | undefined)?.slice(0, 64) ?? null };
          const out = t.mode === "dynamic"
            ? await generateActivityDocument(t.act, t.kind as Parameters<typeof generateActivityDocument>[1], t.o, actor)
            : await downloadArchive(t.act, t.aid, actor);
          const name = out.fileName;
          if (!/^[A-Za-z0-9._-]{1,160}$/.test(name)) throw new AppError("PDF_RENDER_FAILED");
          res.writeHead(200, {
            ...cors,
            "Content-Type": "application/pdf",
            "Content-Disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
            "Content-Length": String(out.pdf.length),
            "Cache-Control": "no-store, private",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
          });
          return res.end(out.pdf);
        }

        if (req.method === "POST" && url.pathname === "/v1/finalisasi/sapu") {
          const auth = req.headers.authorization ?? "";
          if (!auth.startsWith("Bearer ") || !safeEqual(auth.slice(7), opts.serviceToken)) return send(res, 401, { error: { code: "UNAUTHENTICATED" } });
          if (!opts.fontOk()) return send(res, 503, { error: { code: "PDF_ENGINE_UNAVAILABLE" } });
          const until = Date.now() + SWEEP_BUDGET_MS;
          let processed = 0;
          while (Date.now() < until) {
            const r = await runFinalizationOnce(OWNER);
            if (!r) break;
            processed++;
            logger.info("finalization.job", { jobId: r.jobId, outcome: r.outcome });
          }
          return send(res, 200, { processed });
        }
        send(res, 404, { error: { code: "NOT_FOUND" } });
      } catch (err) {
        fail(res, err, cors);
      }
    })();
  });
}

async function main(): Promise<void> {
  const env = serverEnv();
  if (process.env.ABSEN_RUNTIME_ROLE !== "worker") throw new Error("ABSEN_RUNTIME_ROLE harus 'worker'.");
  const serviceToken = process.env.WORKER_SERVICE_TOKEN ?? "";
  const ticketSecret = process.env.DOWNLOAD_TICKET_SECRET ?? "";
  if (serviceToken.length < 32 || ticketSecret.length < 32) throw new Error("WORKER_SERVICE_TOKEN/DOWNLOAD_TICKET_SECRET wajib ≥ 32 karakter.");
  const pre = await runStartupPreflight();
  if (!pre.ok) {
    logger.error("startup.preflight.failed", { problems: pre.problems.map((p) => p.code) });
    process.exit(1);
  }
  const fontOk = arialAvailable();
  if (!fontOk) logger.error("worker.font.missing", { font: "Arial" });
  await warmDocumentAssets();
  const server = createWorkerServer({ appOrigin: env.appOrigin, serviceToken, ticketSecret, fontOk: () => fontOk });
  server.requestTimeout = 0;
  server.listen(Number(process.env.PORT ?? 8080), () => logger.info("worker.ready", { arial: fontOk }));
}

if (process.argv[1] && /pdf-worker[\\/]server\.ts$/.test(process.argv[1])) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : "Worker gagal dijalankan.");
    process.exit(1);
  });
}
