// Kontrol PostgreSQL portabel khusus Absen Digital (.local/pgsql, data .local/pgdata, 127.0.0.1:5442).
//   npm run db:start | db:stop | db:status
// Tidak memasang service Windows, tidak mengubah PATH, tidak membuka port ke jaringan.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const bin = path.join(root, ".local", "pgsql", "bin", process.platform === "win32" ? "pg_ctl.exe" : "pg_ctl");
const data = path.join(root, ".local", "pgdata");
const log = path.join(root, ".local", "pg.log");
const say = (msg) => process.stdout.write(`${msg}\n`);

if (!existsSync(bin) || !existsSync(data)) {
  console.error("PostgreSQL lokal belum disiapkan. Lihat docs/operasional/PANDUAN_OPERASIONAL.md §1.");
  process.exit(1);
}

const cmd = process.argv[2];
if (cmd === "start") {
  const status = spawnSync(bin, ["-D", data, "status"], { stdio: "pipe" });
  if (status.status === 0) {
    say("PostgreSQL lokal sudah berjalan (127.0.0.1:5442).");
    process.exit(0);
  }
  // Detached + stdio diabaikan agar terminal tidak tertahan oleh proses server.
  const child = spawn(bin, ["-D", data, "-l", log, "-w", "-t", "60", "start"], { detached: true, stdio: "ignore", windowsHide: true });
  child.on("exit", (code) => {
    if (code === 0) say("PostgreSQL lokal berjalan di 127.0.0.1:5442.");
    else console.error(`Gagal menjalankan PostgreSQL (kode ${code}). Periksa ${log}.`);
    process.exit(code ?? 1);
  });
} else if (cmd === "stop") {
  const r = spawnSync(bin, ["-D", data, "-m", "fast", "stop"], { stdio: "inherit" });
  process.exit(r.status ?? 1);
} else if (cmd === "status") {
  const r = spawnSync(bin, ["-D", data, "status"], { stdio: "inherit" });
  process.exit(r.status ?? 1);
} else {
  console.error("Penggunaan: node scripts/db-local.mjs start|stop|status");
  process.exit(2);
}
