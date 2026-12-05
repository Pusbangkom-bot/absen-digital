/**
 * Menetapkan / mengganti username & password administrator (DEC-071, OD-13).
 *
 *   npm run admin:password
 *
 * - Dijalankan LOKAL oleh pemegang kewenangan, di terminal interaktif (PowerShell / Windows Terminal / cmd).
 * - Password diketik tersembunyi (tanpa gema), dikonfirmasi dua kali, tidak dicetak, tidak dicatat di log,
 *   tidak disimpan ke berkas, dan hanya disimpan sebagai hash Argon2id di basis data.
 * - Penggantian password otomatis mencabut seluruh sesi login lama.
 * - Password TIDAK PERNAH dikirim lewat chat, email, atau argumen baris perintah.
 */
import "dotenv/config";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { CREDENTIAL_PROBLEM_MESSAGE, PASSWORD_MIN, normalizeUsername, setAdminCredentials, validateNewPassword, validateUsername } from "@/modules/auth";
import { db } from "@/shared/db";

function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    stdout.write(prompt);
    const chars: string[] = [];
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const finish = (err?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      stdout.write("\n");
      if (err) reject(err);
      else resolve(chars.join(""));
      chars.length = 0;
    };
    const onData = (data: string) => {
      for (const ch of data) {
        if (ch === "\r" || ch === "\n") return finish();
        if (ch === "\u0003") return finish(new Error("Dibatalkan oleh pengguna."));
        if (ch === "\u007f" || ch === "\b") {
          chars.pop();
          continue;
        }
        if (ch === "\u001b" || ch < " ") continue; // abaikan tombol kontrol/escape
        chars.push(ch);
      }
    };
    stdin.on("data", onData);
  });
}

async function main() {
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
    console.error(
      "Skrip ini harus dijalankan di terminal interaktif (PowerShell, Windows Terminal, atau cmd).\n" +
        "Input password lewat pipe/berkas sengaja tidak didukung.",
    );
    process.exit(2);
  }
  const existing = await db().adminAccount.findFirst({ where: { isActive: true }, select: { username: true } });
  console.warn("\n=== Absen Digital — Penetapan Kredensial Administrator ===");
  console.warn(existing ? `Akun administrator sudah ada (username: ${existing.username}). Lanjutkan untuk mengganti kredensial.` : "Belum ada akun administrator. Kredensial baru akan dibuat.");
  console.warn("Penggantian kredensial akan mengeluarkan SEMUA perangkat yang sedang login.\n");

  const rl = createInterface({ input: stdin, output: stdout });
  const answer = (await rl.question(`Username${existing ? ` [${existing.username}]` : ""}: `)).trim();
  rl.close();
  const username = normalizeUsername(answer || existing?.username || "");
  const uProblem = validateUsername(username);
  if (uProblem) {
    console.error(CREDENTIAL_PROBLEM_MESSAGE[uProblem]);
    process.exit(1);
  }

  console.warn(`Password minimal ${PASSWORD_MIN} karakter; disarankan passphrase ≥ 16 karakter. Ketikan tidak ditampilkan.`);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const first = await readHidden("Password baru        : ");
    const problem = validateNewPassword(first, username);
    if (problem) {
      console.error(CREDENTIAL_PROBLEM_MESSAGE[problem]);
      continue;
    }
    const second = await readHidden("Ulangi password baru : ");
    if (first !== second) {
      console.error("Konfirmasi password tidak sama. Silakan ulangi.");
      continue;
    }
    const result = await setAdminCredentials(username, first);
    console.warn(
      result.created
        ? `\n✔ Akun administrator dibuat (username: ${username}).`
        : `\n✔ Kredensial diperbarui (username: ${username}). Sesi lama dicabut: ${result.revokedSessions}.`,
    );
    await db().$disconnect();
    return;
  }
  console.error("Gagal setelah 3 percobaan. Tidak ada perubahan.");
  await db().$disconnect();
  process.exit(1);
}

main().catch(async (err: unknown) => {
  console.error(err instanceof Error ? err.message : "Terjadi kesalahan.");
  await db().$disconnect().catch(() => undefined);
  process.exit(1);
});
