/** M9.3C — tiket unduh: tanda tangan HMAC, TTL, struktur, manipulasi (tanpa DB). */
import { describe, expect, it } from "vitest";
import { issueTicket, TICKET_TTL_MS, TicketError, verifyTicket } from "@/shared/security/download-ticket";

const S = "s".repeat(48);
const SID = "0190f1e2-1111-7aaa-8bbb-cccccccccccc";
const ACT = "0190f1e2-2222-7aaa-8bbb-dddddddddddd";
const reason = (f: () => unknown) => {
  try {
    f();
    return "OK";
  } catch (e) {
    return e instanceof TicketError ? e.reason : String(e);
  }
};

describe("tiket unduh", () => {
  it("valid: dinamis & arsip", () => {
    const t = issueTicket({ sid: SID, act: ACT, mode: "dynamic", kind: "PESERTA", o: "landscape" }, S, 1_000);
    expect(verifyTicket(t, S, 1_000 + TICKET_TTL_MS - 1)).toMatchObject({ sid: SID, act: ACT, mode: "dynamic", kind: "PESERTA", o: "landscape" });
    const a = issueTicket({ sid: SID, act: ACT, mode: "archive", aid: ACT }, S, 1_000);
    expect(verifyTicket(a, S, 2_000)).toMatchObject({ mode: "archive", aid: ACT });
  });
  it("jti unik per tiket", () => {
    const x = verifyTicket(issueTicket({ sid: SID, act: ACT, mode: "archive", aid: ACT }, S), S);
    const y = verifyTicket(issueTicket({ sid: SID, act: ACT, mode: "archive", aid: ACT }, S), S);
    expect(x.jti).not.toBe(y.jti);
  });
  it("kedaluwarsa tepat pada 60 s", () => {
    const t = issueTicket({ sid: SID, act: ACT, mode: "dynamic", kind: "UMUM", o: "portrait" }, S, 1_000);
    expect(reason(() => verifyTicket(t, S, 1_000 + TICKET_TTL_MS))).toBe("EXPIRED");
  });
  it("rahasia lain / payload dimanipulasi / tanda tangan dipotong ditolak", () => {
    const t = issueTicket({ sid: SID, act: ACT, mode: "dynamic", kind: "PESERTA", o: "portrait" }, S, 1_000);
    expect(reason(() => verifyTicket(t, "x".repeat(48), 1_500))).toBe("BAD_SIGNATURE");
    const [body, sig] = t.split(".");
    const forged = Buffer.from(Buffer.from(body!, "base64url").toString().replace("PESERTA", "PENGAJAR")).toString("base64url");
    expect(reason(() => verifyTicket(`${forged}.${sig}`, S, 1_500))).toBe("BAD_SIGNATURE");
    expect(reason(() => verifyTicket(`${body}.`, S, 1_500))).toBe("MALFORMED");
    expect(reason(() => verifyTicket(123, S, 1_500))).toBe("MALFORMED");
    expect(reason(() => verifyTicket("a".repeat(3000), S, 1_500))).toBe("MALFORMED");
  });
  it("jenis/orientasi di luar allowlist ditolak walau bertanda tangan sah", () => {
    const t = issueTicket({ sid: SID, act: ACT, mode: "dynamic", kind: "LAIN", o: "portrait" }, S, 1_000);
    expect(reason(() => verifyTicket(t, S, 1_500))).toBe("MALFORMED");
  });
  it("rahasia pendek ditolak", () => {
    expect(() => issueTicket({ sid: SID, act: ACT, mode: "archive", aid: ACT }, "pendek")).toThrow();
  });
});
