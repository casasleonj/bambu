-- Soportes privados, append-only. No crea/reconoce dinero ni datos históricos.
BEGIN;
CREATE TABLE IF NOT EXISTS public."FiadoConciliacionSoporte" (
  id TEXT PRIMARY KEY,
  "conciliacionId" TEXT NOT NULL REFERENCES public."FiadoConciliacion"(id) ON DELETE RESTRICT,
  tipo TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  mime TEXT NOT NULL,
  contenido BYTEA NOT NULL,
  referencia VARCHAR(160) NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoConciliacionSoporte_conciliacionId_tipo_key"
  ON public."FiadoConciliacionSoporte"("conciliacionId",tipo);
CREATE INDEX IF NOT EXISTS "FiadoConciliacionSoporte_sha256_idx"
  ON public."FiadoConciliacionSoporte"(sha256);
-- Una revisión de caja puede referenciar un mismo cierre en distintos casos.
-- Un recibo histórico R1 no se reconoce dos veces aunque cambie la referencia.
CREATE UNIQUE INDEX IF NOT EXISTS fiado_conciliacion_soporte_r1_unico
  ON public."FiadoConciliacionSoporte"(sha256) WHERE tipo='RECIBO_R1';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='chk_fiado_conciliacion_soporte_865' AND conrelid='public."FiadoConciliacionSoporte"'::regclass) THEN
    ALTER TABLE public."FiadoConciliacionSoporte" ADD CONSTRAINT chk_fiado_conciliacion_soporte_865 CHECK (
      tipo IN ('RECIBO_R1','CAJA_R1','INTENCION_R2') AND
      mime IN ('image/png','image/jpeg','application/pdf') AND
      sha256 ~ '^[a-f0-9]{64}$' AND octet_length(contenido) BETWEEN 1 AND 921600 AND length(btrim(referencia)) > 0
    );
  END IF;
END $$;
CREATE OR REPLACE FUNCTION public.guardar_fiado_conciliacion_soporte_865()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION 'FIADO_CONCILIACION_SOPORTE_INMUTABLE' USING ERRCODE='P0001';
END $$;
DROP TRIGGER IF EXISTS trg_fiado_conciliacion_soporte_865 ON public."FiadoConciliacionSoporte";
CREATE TRIGGER trg_fiado_conciliacion_soporte_865 BEFORE UPDATE OR DELETE ON public."FiadoConciliacionSoporte"
FOR EACH ROW EXECUTE FUNCTION public.guardar_fiado_conciliacion_soporte_865();
ALTER TABLE public."FiadoConciliacionSoporte" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."FiadoConciliacionSoporte" FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['app_read','anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public."FiadoConciliacionSoporte" FROM %I',r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_write') THEN
    REVOKE ALL ON TABLE public."FiadoConciliacionSoporte" FROM app_write;
    GRANT SELECT, INSERT ON TABLE public."FiadoConciliacionSoporte" TO app_write;
    DROP POLICY IF EXISTS conciliacion_soporte_865_backend_select ON public."FiadoConciliacionSoporte";
    CREATE POLICY conciliacion_soporte_865_backend_select ON public."FiadoConciliacionSoporte" FOR SELECT TO app_write USING (true);
    DROP POLICY IF EXISTS conciliacion_soporte_865_backend_insert ON public."FiadoConciliacionSoporte";
    CREATE POLICY conciliacion_soporte_865_backend_insert ON public."FiadoConciliacionSoporte" FOR INSERT TO app_write WITH CHECK (true);
  END IF;
END $$;
COMMIT;
