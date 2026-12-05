"use client";

import { AlertCircle, Eye, EyeOff, LogIn } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Button } from "@/shared/ui/button";
import { FieldError, Input, Label } from "@/shared/ui/field";

type FieldErrors = { username?: string; password?: string };

export function LoginForm() {
  const router = useRouter();
  const [showPassword, setShowPassword] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<FieldErrors>({});
  const usernameRef = React.useRef<HTMLInputElement>(null);
  const passwordRef = React.useRef<HTMLInputElement>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const username = String(data.get("username") ?? "").trim();
    const password = String(data.get("password") ?? "");

    const errs: FieldErrors = {};
    if (!username) errs.username = "Username wajib diisi.";
    if (!password) errs.password = "Password wajib diisi.";
    setFieldErrors(errs);
    setFormError(null);
    if (errs.username) return usernameRef.current?.focus();
    if (errs.password) return passwordRef.current?.focus();

    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (res.ok) {
        router.replace("/");
        router.refresh();
        return;
      }
      const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (res.status === 429) {
        const retry = Number(res.headers.get("retry-after") ?? "0");
        const minutes = Math.max(1, Math.ceil(retry / 60));
        setFormError(`Terlalu banyak percobaan masuk. Coba lagi dalam ${minutes} menit.`);
      } else {
        setFormError(json?.error?.message ?? "Gagal masuk. Silakan coba lagi.");
      }
      if (passwordRef.current) {
        passwordRef.current.value = "";
        passwordRef.current.focus();
      }
    } catch {
      setFormError("Tidak dapat terhubung ke server. Periksa koneksi lalu coba lagi.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="mt-7 flex flex-col gap-5" aria-describedby={formError ? "login-error" : undefined}>
      <div aria-live="assertive">
        {formError ? (
          <div
            id="login-error"
            role="alert"
            className="flex items-start gap-2.5 rounded-[var(--radius-sm)] border border-danger/30 bg-danger-soft px-3.5 py-3 text-[13px] text-danger"
          >
            <AlertCircle className="mt-px size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span>{formError}</span>
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="username">Username</Label>
        <Input
          ref={usernameRef}
          id="username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={64}
          aria-invalid={fieldErrors.username ? true : undefined}
          aria-describedby={fieldErrors.username ? "username-error" : undefined}
          disabled={submitting}
          autoFocus
        />
        <FieldError id="username-error">{fieldErrors.username}</FieldError>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="password">Password</Label>
        <div className="relative">
          <Input
            ref={passwordRef}
            id="password"
            name="password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            maxLength={256}
            className="pr-11"
            aria-invalid={fieldErrors.password ? true : undefined}
            aria-describedby={fieldErrors.password ? "password-error" : undefined}
            disabled={submitting}
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? "Sembunyikan password" : "Tampilkan password"}
            aria-pressed={showPassword}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-[var(--radius-sm)] text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus"
          >
            {showPassword ? <EyeOff className="size-[18px]" strokeWidth={1.75} /> : <Eye className="size-[18px]" strokeWidth={1.75} />}
          </button>
        </div>
        <FieldError id="password-error">{fieldErrors.password}</FieldError>
      </div>

      <Button type="submit" size="lg" loading={submitting} loadingLabel="Memeriksa…" className="mt-1 w-full">
        <LogIn aria-hidden="true" />
        Masuk
      </Button>
    </form>
  );
}
