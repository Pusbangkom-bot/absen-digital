// M8 Closeout — peluncur instance UAT M8 TERPISAH (data sintetis). Tidak menyentuh server :3100, `.next`, atau absen_dev.
//   node scripts/uat/uat-server.mjs start | stop | status
// - Build: `.next-uat` (dibangun dari sumber yang sama; lihat docs/operasional/PANDUAN_OPERASIONAL.md §6). DB: `absen_m8uat_test` (sintetis). Alamat: http://127.0.0.1:3101
//   (hanya perangkat ini; host 127.0.0.1 ≠ localhost sehingga cookie sesi tidak bercampur dengan :3100).
// - Kredensial koneksi DB dibaca dari `.env` lokal (tidak dicetak). Log: var/uat/server.log, PID: var/uat/server.pid.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
process.chdir(root);
const HOST = "127.0.0.1";
const PORT = 3101;
const DIST = ".next-uat"; // Clean Release: build UAT lokal — `NEXT_DIST_DIR=.next-uat npm run build` (docs/operasional)
const DB = "absen_m8uat_test";
const PID = path.join("var", "uat", "server.pid");
const LOG = path.join("var", "uat", "server.log");

function env() {
  const txt = readFileSync(".env", "utf8");
  const get = (k) => (txt.match(new RegExp(`^${k}=\"?([^\"\r\n]*)\"?`, "m")) ?? [])[1];
  const u = new URL(get("TEST_DATABASE_URL"));
  if (!["127.0.0.1", "localhost"].includes(u.hostname)) throw new Error("DB UAT harus lokal.");
  u.pathname = `/${DB}`;
  return { ...process.env, NODE_ENV: "production", NEXT_DIST_DIR: DIST, DATABASE_URL: u.toString(), APP_BASE_URL: `http://${HOST}:${PORT}`, ENABLE_PDF_POC: "0", NEXT_TELEMETRY_DISABLED: "1" };
}
const portBusy = () => new Promise((res) => { const s = net.connect(PORT, HOST); s.once("connect", () => { s.destroy(); res(true); }); s.once("error", () => res(false)); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const cmd = process.argv[2];
if (cmd === "start") {
  if (!existsSync(path.join(DIST, "BUILD_ID"))) throw new Error(`Build ${DIST} tidak ditemukan.`);
  if (await portBusy()) { console.warn(`Instance UAT sudah berjalan (atau port ${PORT} dipakai): http://${HOST}:${PORT}`); process.exit(0); }
  mkdirSync(path.dirname(LOG), { recursive: true });
  const out = openSync(LOG, "a");
  const next = path.join(root, "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, [next, "start", "-H", HOST, "-p", String(PORT)], { env: env(), detached: true, stdio: ["ignore", out, out], windowsHide: true });
  writeFileSync(PID, String(child.pid));
  child.unref();
  for (let i = 0; i < 60 && !(await portBusy()); i++) await new Promise((r) => setTimeout(r, 1000));
  console.warn((await portBusy()) ? `Instance UAT M8 berjalan: http://${HOST}:${PORT}  (build ${readFileSync(path.join(DIST, "BUILD_ID"), "utf8").trim()})` : `Instance belum siap — lihat ${LOG}`);
  process.exit(0);
}
if (cmd === "stop") {
  const pid = existsSync(PID) ? Number(readFileSync(PID, "utf8")) : NaN;
  if (Number.isFinite(pid) && alive(pid)) {
    // Hanya proses yang dicatat peluncur ini (PID UAT) — server :3100 tidak pernah disentuh.
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-pid);
    console.warn("Instance UAT M8 dihentikan.");
  } else console.warn("Instance UAT M8 tidak berjalan.");
  rmSync(PID, { force: true });
  process.exit(0);
}
if (cmd === "status") {
  console.warn((await portBusy()) ? `Berjalan: http://${HOST}:${PORT}` : "Tidak berjalan.");
  process.exit(0);
}
console.error("Perintah: start | stop | status");
process.exit(2);
