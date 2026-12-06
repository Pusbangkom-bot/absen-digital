/**
 * M9.3 hotfix — Cloud Database Guard: bukti TLS dari transport klien (bukan `pg_stat_ssl`), migrasi Prisma
 * `sslaccept=strict`, dan penolakan `uselibpqcompat` di runtime. Tanpa jaringan: socket & klien `pg` tiruan.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// Klien `pg` tiruan: `connection.stream` & hasil kueri dikendalikan per uji.
const fake = vi.hoisted(() => ({
  stream: null as unknown,
  identity: { db: "absen_staging", role: "neondb_owner", ver: 180007 },
  queries: [] as string[],
  ended: 0,
  lastOptions: null as unknown,
}));
vi.mock("pg", () => ({
  Client: class {
    connection: { stream: unknown };
    constructor(opts: unknown) {
      fake.lastOptions = opts;
      this.connection = { stream: fake.stream };
    }
    async connect() {}
    async query(sql: string) {
      fake.queries.push(sql);
      // Perilaku nyata Neon: sisi server melihat hop internal proxy→compute tanpa TLS.
      if (/pg_stat_ssl/.test(sql)) return { rows: [{ ssl: false }] };
      if (/current_database/.test(sql)) return { rows: [{ ...fake.identity }] };
      return { rows: [] };
    }
    async end() {
      fake.ended++;
    }
  },
}));

import { assertClientTls, cloudTlsOptions, connect, prismaMigrationUrl, resolveCloudTarget, verifiedAppUrl } from "../../scripts/cloud/cloud-db";
import { cloudConfigProblems } from "@/shared/config/deploy-target";

const H = "ep-quiet-sun-123456.c-1.us-east-2.aws.neon.tech";
const neonCert = { subject: { CN: "*.c-1.us-east-2.aws.neon.tech" }, subjectaltname: "DNS:*.c-1.us-east-2.aws.neon.tech", issuer: { O: "Let's Encrypt" } };
const socket = (over: Record<string, unknown> = {}) => ({
  encrypted: true,
  authorized: true,
  authorizationError: null,
  getProtocol: () => "TLSv1.3",
  getPeerCertificate: () => neonCert,
  ...over,
});
const target = resolveCloudTarget({
  CLOUD_DB_TARGET: "staging",
  CLOUD_DB_OWNER_URL: `postgresql://neondb_owner:s3cret@${H}/absen_staging?sslmode=require&channel_binding=require`,
  CLOUD_DB_ALLOW_HOST: H,
  CLOUD_DB_ALLOW_DATABASE: "absen_staging",
  CLOUD_DB_ALLOW_ROLE: "neondb_owner",
});
const err = (f: () => unknown) => {
  try {
    f();
    return "OK";
  } catch (e) {
    return (e as Error).message;
  }
};

describe("assertClientTls — transport klien", () => {
  it("TLS valid melalui proxy (sertifikat wildcard Neon, hostname cocok) diterima", () => {
    expect(assertClientTls(socket(), H)).toBe("TLSv1.3");
    expect(assertClientTls(socket({ getProtocol: () => "TLSv1.2" }), H)).toBe("TLSv1.2");
  });
  it.each([
    ["socket tidak ada", null, /tidak terenkripsi/],
    ["socket TCP polos (bukan TLSSocket)", { remoteAddress: "x" }, /tidak terenkripsi/],
    ["encrypted=false", socket({ encrypted: false }), /tidak terenkripsi/],
    ["tanpa getPeerCertificate", socket({ getPeerCertificate: undefined }), /tidak terenkripsi/],
  ])("TLS tidak valid ditolak: %s", (_n, s, re) => {
    expect(err(() => assertClientTls(s, H))).toMatch(re);
  });
  it.each([
    ["authorized=false (CA tidak dipercaya)", socket({ authorized: false, authorizationError: "SELF_SIGNED_CERT_IN_CHAIN" }), /tidak terverifikasi/],
    ["authorized tidak boolean true", socket({ authorized: "true" }), /tidak terverifikasi/],
    ["authorizationError ada", socket({ authorizationError: "CERT_HAS_EXPIRED" }), /tidak terverifikasi/],
    ["hostname tidak cocok", socket({ getPeerCertificate: () => ({ subject: { CN: "*.evil.example" }, subjectaltname: "DNS:*.evil.example" }) }), /nama host/],
    ["wildcard region lain", socket({ getPeerCertificate: () => ({ subject: { CN: "*.c-2.us-east-2.aws.neon.tech" }, subjectaltname: "DNS:*.c-2.us-east-2.aws.neon.tech" }) }), /nama host/],
    ["sertifikat kosong", socket({ getPeerCertificate: () => ({}) }), /tidak tersedia/],
    ["TLS 1.1", socket({ getProtocol: () => "TLSv1.1" }), /versi TLS/],
    ["protokol null", socket({ getProtocol: () => null }), /versi TLS/],
  ])("sertifikat/versi tidak valid ditolak: %s", (_n, s, re) => {
    expect(err(() => assertClientTls(s, H))).toMatch(re);
  });
  it("koneksi lewat IP (hostname tidak cocok sertifikat) ditolak", () => {
    expect(err(() => assertClientTls(socket(), "54.0.0.1"))).toMatch(/nama host/);
  });
});

describe("connect — pg_stat_ssl tidak lagi menjadi gerbang TLS", () => {
  beforeEach(() => {
    fake.queries = [];
    fake.ended = 0;
    fake.identity = { db: "absen_staging", role: "neondb_owner", ver: 180007 };
  });
  it("pg_stat_ssl=false TETAPI transport klien terverifikasi → diterima", async () => {
    fake.stream = socket();
    const c = await connect(target, true);
    expect(c).toBeTruthy();
    expect(fake.queries.some((q) => /pg_stat_ssl/.test(q))).toBe(false);
    expect(fake.queries[0]).toMatch(/default_transaction_read_only = on/);
    expect(fake.ended).toBe(0);
  });
  it("opsi TLS klien: verifikasi CA, SNI = host target, minimal TLS 1.2", async () => {
    fake.stream = socket();
    await connect(target, true);
    expect((fake.lastOptions as { ssl: unknown }).ssl).toEqual({ rejectUnauthorized: true, servername: H, minVersion: "TLSv1.2" });
    expect(cloudTlsOptions(H).rejectUnauthorized).toBe(true);
  });
  it("transport tidak terenkripsi → ditolak SEBELUM kueri apa pun, koneksi ditutup", async () => {
    fake.stream = { encrypted: false };
    await expect(connect(target, true)).rejects.toThrow(/tidak terenkripsi/);
    expect(fake.queries).toEqual([]);
    expect(fake.ended).toBe(1);
  });
  it("sertifikat tidak valid → ditolak, koneksi ditutup", async () => {
    fake.stream = socket({ authorized: false, authorizationError: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" });
    await expect(connect(target, true)).rejects.toThrow(/tidak terverifikasi/);
    expect(fake.ended).toBe(1);
  });
  it("pengaman identitas & versi tetap berlaku", async () => {
    fake.stream = socket();
    fake.identity = { db: "lain", role: "neondb_owner", ver: 180007 };
    await expect(connect(target, true)).rejects.toThrow(/identitas/);
    fake.identity = { db: "absen_staging", role: "neondb_owner", ver: 170005 };
    await expect(connect(target, true)).rejects.toThrow(/versi 18/);
    expect(fake.ended).toBe(2);
  });
});

describe("prismaMigrationUrl — koneksi migrasi Prisma", () => {
  it("memaksa sslmode=require & sslaccept=strict, membuang parameter lain", () => {
    const u = new URL(prismaMigrationUrl(target));
    expect(u.searchParams.get("sslmode")).toBe("require");
    expect(u.searchParams.get("sslaccept")).toBe("strict");
    expect([...u.searchParams.keys()].sort()).toEqual(["sslaccept", "sslmode"]);
    expect(u.hostname).toBe(H);
  });
  it("kredensial ber-karakter khusus tetap utuh (round-trip)", () => {
    const t = { ...target, password: "p@ss:w/rd#?&=%", role: "neondb_owner" };
    const u = new URL(prismaMigrationUrl(t));
    expect(decodeURIComponent(u.password)).toBe(t.password);
    expect(decodeURIComponent(u.username)).toBe("neondb_owner");
    expect(decodeURIComponent(u.pathname.slice(1))).toBe("absen_staging");
    expect(u.hostname).toBe(H);
  });
});

describe("verifiedAppUrl — M9.3B admin-password (modul aplikasi → staging terverifikasi)", () => {
  it("sslmode=verify-full saja; node-postgres memverifikasi CA & hostname", async () => {
    const { parse } = await import("pg-connection-string");
    const t = { ...target, password: "p@ss:w/rd#?&=%" };
    const url = verifiedAppUrl(t);
    const u = new URL(url);
    expect([...u.searchParams.entries()]).toEqual([["sslmode", "verify-full"]]);
    const cfg = parse(url);
    expect(cfg.host).toBe(H);
    expect(cfg.database).toBe("absen_staging");
    expect(cfg.user).toBe("neondb_owner");
    expect(cfg.password).toBe(t.password);
    expect(cfg.ssl).toBeTypeOf("object");
    expect((cfg.ssl as { rejectUnauthorized?: boolean }).rejectUnauthorized).not.toBe(false);
  });
});

describe("runtime cloud — penurunan verifikasi lewat URL ditolak", () => {
  const good = {
    ABSEN_DEPLOY_TARGET: "cloud",
    APP_BASE_URL: "https://absen-digital-staging.netlify.app",
    DATABASE_URL: `postgresql://u:p@${H}/absen_staging?sslmode=require`,
    PDF_ENGINE: "unavailable",
    ABSEN_CLIENT_IP_HEADER: "x-nf-client-connection-ip",
  };
  it("sslmode=require (node-postgres = verify-full) diterima", () => {
    expect(cloudConfigProblems(good)).toEqual([]);
  });
  it.each(["uselibpqcompat=true&sslmode=require", "sslmode=require&uselibpqcompat=false", "sslmode=no-verify"])("ditolak: %s", (q) => {
    expect(cloudConfigProblems({ ...good, DATABASE_URL: `postgresql://u:p@${H}/absen_staging?${q}` })).toContain("DATABASE_URL");
  });
});
