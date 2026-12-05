-- CreateEnum
CREATE TYPE "audit_actor_kind" AS ENUM ('ADMIN', 'PUBLIC', 'SYSTEM');

-- CreateEnum
CREATE TYPE "activity_kind" AS ENUM ('PELATIHAN', 'NONPELATIHAN');

-- CreateTable
CREATE TABLE "admin_account" (
    "id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "password_changed_at" TIMESTAMPTZ(6) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "admin_account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_session" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "token_hash" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL,
    "idle_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "absolute_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" TEXT,
    "user_agent_summary" TEXT,
    "ip_prefix" TEXT,

    CONSTRAINT "admin_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_limit_bucket" (
    "key" TEXT NOT NULL,
    "window_start" TIMESTAMPTZ(6) NOT NULL,
    "count" INTEGER NOT NULL,
    "blocked_until" TIMESTAMPTZ(6),

    CONSTRAINT "rate_limit_bucket_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" BIGSERIAL NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_session_id" UUID,
    "actor_kind" "audit_actor_kind" NOT NULL,
    "action" TEXT NOT NULL,
    "entity_type" TEXT,
    "entity_id" TEXT,
    "activity_id" UUID,
    "reason" TEXT,
    "changes" JSONB,
    "request_id" TEXT,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizer_unit" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "short_name" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "organizer_unit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "activity_category" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "activity_kind" NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "activity_category_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "admin_account_username_key" ON "admin_account"("username");

-- CreateIndex
CREATE UNIQUE INDEX "admin_session_token_hash_key" ON "admin_session"("token_hash");

-- CreateIndex
CREATE INDEX "admin_session_account_id_revoked_at_idx" ON "admin_session"("account_id", "revoked_at");

-- CreateIndex
CREATE INDEX "audit_log_occurred_at_idx" ON "audit_log"("occurred_at");

-- CreateIndex
CREATE INDEX "audit_log_action_occurred_at_idx" ON "audit_log"("action", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "organizer_unit_name_key" ON "organizer_unit"("name");

-- CreateIndex
CREATE UNIQUE INDEX "activity_category_code_key" ON "activity_category"("code");

-- AddForeignKey
ALTER TABLE "admin_session" ADD CONSTRAINT "admin_session_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "admin_account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────────────────────────────────────────────────────────────────────
-- SQL manual M1 (docs/06 §3, §11). Diverifikasi oleh tests/integration/schema.int.test.ts
-- ───────────────────────────────────────────────────────────────────────────

-- Tepat satu akun administrator aktif (DEC-054/055).
CREATE UNIQUE INDEX "admin_account_single_active" ON "admin_account" ("is_active") WHERE "is_active";

-- Username tersimpan ter-normalisasi.
ALTER TABLE "admin_account"
  ADD CONSTRAINT "admin_account_username_normalized"
  CHECK ("username" = lower(btrim("username")) AND length("username") BETWEEN 3 AND 64);

ALTER TABLE "admin_session"
  ADD CONSTRAINT "admin_session_expiry_order"
  CHECK ("idle_expires_at" <= "absolute_expires_at" AND "created_at" <= "absolute_expires_at");

ALTER TABLE "rate_limit_bucket"
  ADD CONSTRAINT "rate_limit_bucket_count_nonneg" CHECK ("count" >= 0);

-- Audit log append-only: UPDATE/DELETE ditolak di tingkat database.
CREATE FUNCTION "audit_log_reject_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log bersifat append-only (operasi % ditolak)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "audit_log_append_only"
  BEFORE UPDATE OR DELETE ON "audit_log"
  FOR EACH ROW EXECUTE FUNCTION "audit_log_reject_mutation"();

CREATE TRIGGER "audit_log_no_truncate"
  BEFORE TRUNCATE ON "audit_log"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit_log_reject_mutation"();
