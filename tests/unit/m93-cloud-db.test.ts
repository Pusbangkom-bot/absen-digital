/** M9.3 — pengaman tooling DB cloud (tanpa koneksi): target/URL/allowlist/TLS/konfirmasi. */
import { describe, expect, it } from "vitest";
import { confirmationOk, resolveCloudTarget } from "../../scripts/cloud/cloud-db";

const H = "ep-quiet-sun-123456.us-east-2.aws.neon.tech";
const ok = {
  CLOUD_DB_TARGET: "staging",
  CLOUD_DB_OWNER_URL: `postgresql://neondb_owner:s3cret@${H}/absen_staging?sslmode=require&channel_binding=require`,
  CLOUD_DB_ALLOW_HOST: H,
  CLOUD_DB_ALLOW_DATABASE: "absen_staging",
  CLOUD_DB_ALLOW_ROLE: "neondb_owner",
};
const msg = (env: Record<string, string | undefined>) => {
  try {
    resolveCloudTarget(env);
    return "OK";
  } catch (e) {
    return (e as Error).message;
  }
};

describe("resolveCloudTarget", () => {
  it("target sah diterima", () => {
    const t = resolveCloudTarget(ok);
    expect(t).toMatchObject({ host: H, database: "absen_staging", role: "neondb_owner", port: 5432 });
  });
  it.each([
    ["target produksi", { CLOUD_DB_TARGET: "production" }, /staging/],
    ["target kosong", { CLOUD_DB_TARGET: undefined }, /staging/],
    ["host lokal", { CLOUD_DB_OWNER_URL: "postgresql://a:b@127.0.0.1:5442/absen_staging?sslmode=require" }, /lokal/],
    ["endpoint pooler", { CLOUD_DB_OWNER_URL: `postgresql://neondb_owner:s@ep-quiet-sun-123456-pooler.us-east-2.aws.neon.tech/absen_staging?sslmode=require` }, /DIRECT/],
    ["tanpa TLS", { CLOUD_DB_OWNER_URL: `postgresql://neondb_owner:s@${H}/absen_staging` }, /sslmode/],
    ["sslmode prefer", { CLOUD_DB_OWNER_URL: `postgresql://neondb_owner:s@${H}/absen_staging?sslmode=prefer` }, /sslmode/],
    ["parameter ?host=", { CLOUD_DB_OWNER_URL: `postgresql://neondb_owner:s@${H}/absen_staging?sslmode=require&host=10.0.0.1` }, /parameter/],
    ["host beda allowlist", { CLOUD_DB_ALLOW_HOST: "ep-other.neon.tech" }, /CLOUD_DB_ALLOW_HOST/],
    ["database beda", { CLOUD_DB_ALLOW_DATABASE: "lain" }, /CLOUD_DB_ALLOW_DATABASE/],
    ["role beda", { CLOUD_DB_ALLOW_ROLE: "absen_runtime" }, /CLOUD_DB_ALLOW_ROLE/],
    ["nama DB aktual", { CLOUD_DB_OWNER_URL: `postgresql://neondb_owner:s@${H}/absen_dev?sslmode=require`, CLOUD_DB_ALLOW_DATABASE: "absen_dev" }, /operasional/],
    ["tanpa sandi", { CLOUD_DB_OWNER_URL: `postgresql://neondb_owner@${H}/absen_staging?sslmode=require` }, /sandi/],
    ["URL rusak", { CLOUD_DB_OWNER_URL: "bukan-url" }, /tidak sah/],
  ])("menolak: %s", (_n, over, re) => {
    expect(msg({ ...ok, ...over })).toMatch(re);
  });
  it("pesan galat tidak memuat sandi", () => {
    expect(msg({ ...ok, CLOUD_DB_ALLOW_HOST: "x" })).not.toMatch(/s3cret/);
  });
  it("konfirmasi target eksak", () => {
    const t = resolveCloudTarget(ok);
    expect(confirmationOk(t, [`--konfirmasi=absen_staging@${H}`])).toBe(true);
    expect(confirmationOk(t, ["--konfirmasi=absen_staging"])).toBe(false);
    expect(confirmationOk(t, [`--konfirmasi=absen_staging@${H}x`])).toBe(false);
  });
});
