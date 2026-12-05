/** M9.3 — target deploy cloud: fail-closed, PDF engine, IP tepercaya, batas unggah, kebijakan startup. Fungsi murni. */
import { describe, expect, it } from "vitest";
import {
  CLOUD_UPLOAD_MAX_BYTES,
  clientIpFromHeaders,
  cloudConfigProblems,
  deployTarget,
  DeployConfigError,
  finalizationRunnerEnabled,
  LOCAL_UPLOAD_MAX_BYTES,
  pdfEngine,
  startupFailureAction,
  uploadMaxBytes,
} from "@/shared/config/deploy-target";
import { clientUploadMaxBytes, uploadLimitLabel } from "@/shared/config/upload-limit";

const good = {
  ABSEN_DEPLOY_TARGET: "cloud",
  APP_BASE_URL: "https://absen-digital-staging.netlify.app",
  DATABASE_URL: "postgresql://u:p@ep-x-pooler.us-east-2.aws.neon.tech/absen_staging?sslmode=require",
  PDF_ENGINE: "unavailable",
  ABSEN_CLIENT_IP_HEADER: "x-nf-client-connection-ip",
};
const hdr = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });

describe("target deploy", () => {
  it("bawaan lokal (perilaku M8)", () => {
    expect(deployTarget({})).toBe("local");
    expect(pdfEngine({})).toBe("local");
    expect(finalizationRunnerEnabled({})).toBe(true);
    expect(finalizationRunnerEnabled({ FINALIZATION_RUNNER: "0" })).toBe(false);
    expect(uploadMaxBytes({})).toBe(LOCAL_UPLOAD_MAX_BYTES);
    expect(startupFailureAction({})).toBe("exit");
    expect(cloudConfigProblems({})).toEqual([]);
  });
  it("nilai target tak dikenal ditolak", () => {
    expect(() => deployTarget({ ABSEN_DEPLOY_TARGET: "prod" })).toThrow(DeployConfigError);
  });
  it("cloud valid", () => {
    expect(cloudConfigProblems(good)).toEqual([]);
    expect(finalizationRunnerEnabled(good)).toBe(false);
    expect(finalizationRunnerEnabled({ ...good, FINALIZATION_RUNNER: "1" })).toBe(false);
    expect(uploadMaxBytes(good)).toBe(CLOUD_UPLOAD_MAX_BYTES);
    expect(startupFailureAction(good)).toBe("reject");
  });
  it.each([
    ["APP_BASE_URL http", { APP_BASE_URL: "http://absen.netlify.app" }, "APP_BASE_URL"],
    ["APP_BASE_URL localhost https", { APP_BASE_URL: "https://localhost:3100" }, "APP_BASE_URL"],
    ["DB lokal", { DATABASE_URL: "postgresql://u:p@127.0.0.1:5442/absen_dev?sslmode=require" }, "DATABASE_URL"],
    ["DB tanpa TLS", { DATABASE_URL: "postgresql://u:p@ep-x.neon.tech/db" }, "DATABASE_URL"],
    ["DB sslmode prefer", { DATABASE_URL: "postgresql://u:p@ep-x.neon.tech/db?sslmode=prefer" }, "DATABASE_URL"],
    ["PDF engine kosong", { PDF_ENGINE: undefined }, "PDF_ENGINE"],
    ["PDF engine local di cloud", { PDF_ENGINE: "local" }, "PDF_ENGINE"],
    ["worker tanpa URL/rahasia", { PDF_ENGINE: "worker" }, "WORKER_BASE_URL"],
    ["header IP kosong", { ABSEN_CLIENT_IP_HEADER: undefined }, "ABSEN_CLIENT_IP_HEADER"],
    ["header IP x-forwarded-for", { ABSEN_CLIENT_IP_HEADER: "x-forwarded-for" }, "ABSEN_CLIENT_IP_HEADER"],
    ["PoC PDF aktif", { ENABLE_PDF_POC: "1" }, "ENABLE_PDF_POC"],
  ])("cloud fail-closed: %s", (_n, over, field) => {
    expect(cloudConfigProblems({ ...good, ...over })).toContain(field);
  });
  it("worker lengkap diterima", () => {
    expect(cloudConfigProblems({ ...good, PDF_ENGINE: "worker", WORKER_BASE_URL: "https://w.run.app", WORKER_SERVICE_TOKEN: "x".repeat(40), DOWNLOAD_TICKET_SECRET: "y".repeat(40) })).toEqual([]);
  });
});

describe("IP klien", () => {
  it("lokal: x-forwarded-for paling kiri (M8)", () => {
    expect(clientIpFromHeaders(hdr({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" }), {})).toBe("1.2.3.4");
    expect(clientIpFromHeaders(hdr({ "x-real-ip": "9.9.9.9" }), {})).toBe("9.9.9.9");
  });
  it("cloud: hanya header platform; x-forwarded-for palsu diabaikan", () => {
    expect(clientIpFromHeaders(hdr({ "x-forwarded-for": "6.6.6.6", "x-nf-client-connection-ip": "203.0.113.7" }), good)).toBe("203.0.113.7");
    expect(clientIpFromHeaders(hdr({ "x-forwarded-for": "6.6.6.6" }), good)).toBeNull();
    expect(clientIpFromHeaders(hdr({ "x-nf-client-connection-ip": "<script>" }), good)).toBeNull();
  });
});

describe("batas unggah", () => {
  it("label & klien", () => {
    expect(uploadLimitLabel(LOCAL_UPLOAD_MAX_BYTES)).toBe("5 MB");
    expect(uploadLimitLabel(CLOUD_UPLOAD_MAX_BYTES)).toBe("4,4 MB");
    const prev = process.env.NEXT_PUBLIC_ABSEN_UPLOAD_MAX_BYTES;
    process.env.NEXT_PUBLIC_ABSEN_UPLOAD_MAX_BYTES = "4400000";
    expect(clientUploadMaxBytes()).toBe(4_400_000);
    process.env.NEXT_PUBLIC_ABSEN_UPLOAD_MAX_BYTES = "99999999";
    expect(clientUploadMaxBytes()).toBe(LOCAL_UPLOAD_MAX_BYTES);
    if (prev === undefined) delete process.env.NEXT_PUBLIC_ABSEN_UPLOAD_MAX_BYTES;
    else process.env.NEXT_PUBLIC_ABSEN_UPLOAD_MAX_BYTES = prev;
  });
  it("base64 dari batas cloud muat dalam payload buffered 6 MB", () => {
    expect(Math.ceil(CLOUD_UPLOAD_MAX_BYTES / 3) * 4).toBeLessThan(6_000_000);
  });
});
