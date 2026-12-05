-- M6.1: kolom generated STORED ("entry_form_type") belum dihitung pada NEW di trigger BEFORE (NULL),
-- sehingga dikecualikan dari pembandingan; nilainya diturunkan dari "form_type" yang tetap dibandingkan.
CREATE OR REPLACE FUNCTION "attendance_reject_mutation"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'attendance_record'
     AND OLD."status" = 'ACTIVE' AND NEW."status" = 'VOIDED'
     AND (to_jsonb(NEW) - 'status' - 'entry_form_type') = (to_jsonb(OLD) - 'status' - 'entry_form_type')
     AND EXISTS (SELECT 1 FROM "attendance_void" v WHERE v."record_id" = OLD."id") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Catatan kehadiran dan tanda tangan bersifat append-only (hanya pembatalan terkontrol yang diizinkan).'
    USING ERRCODE = 'restrict_violation';
END;
$$;
