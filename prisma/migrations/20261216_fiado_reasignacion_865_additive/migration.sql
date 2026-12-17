-- #865 fase C: tramos de responsabilidad, solo infraestructura aditiva.
-- NO habilita escrituras. Aplicar dos veces es seguro, también tras prisma db push.
BEGIN;
CREATE TABLE IF NOT EXISTS public."FiadoReasignacion" (
  id TEXT PRIMARY KEY,
  "trasladoId" TEXT NOT NULL REFERENCES public."FiadoTraslado"(id) ON DELETE RESTRICT,
  "pedidoId" TEXT NOT NULL,
  "origenId" TEXT NOT NULL REFERENCES public."DeudaTrabajador"(id) ON DELETE RESTRICT,
  "destinoId" TEXT NOT NULL REFERENCES public."DeudaTrabajador"(id) ON DELETE RESTRICT,
  "origenWorkerId" TEXT NOT NULL,
  "destinoWorkerId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  "authorizerId" TEXT NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  "autorizacionRef" TEXT NOT NULL,
  motivo TEXT NOT NULL,
  "requestKey" TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  monto DECIMAL(10,2) NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoReasignacion_destinoId_key" ON public."FiadoReasignacion"("destinoId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoReasignacion_requestKey_key" ON public."FiadoReasignacion"("requestKey");
CREATE INDEX IF NOT EXISTS "FiadoReasignacion_trasladoId_idx" ON public."FiadoReasignacion"("trasladoId");
CREATE INDEX IF NOT EXISTS "FiadoReasignacion_origenId_idx" ON public."FiadoReasignacion"("origenId");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='uq_865_traslado_pedido' AND conrelid='public."FiadoTraslado"'::regclass) THEN
    ALTER TABLE public."FiadoTraslado" ADD CONSTRAINT uq_865_traslado_pedido UNIQUE (id, "pedidoId");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_865_reasignacion_raiz' AND conrelid='public."FiadoReasignacion"'::regclass) THEN
    ALTER TABLE public."FiadoReasignacion" ADD CONSTRAINT fk_865_reasignacion_raiz
      FOREIGN KEY ("trasladoId", "pedidoId") REFERENCES public."FiadoTraslado"(id, "pedidoId") ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_865_reasignacion_origen' AND conrelid='public."FiadoReasignacion"'::regclass) THEN
    ALTER TABLE public."FiadoReasignacion" ADD CONSTRAINT fk_865_reasignacion_origen
      FOREIGN KEY ("origenId", "pedidoId", "origenWorkerId") REFERENCES public."DeudaTrabajador"(id, "pedidoId", "trabajadorId") ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_865_reasignacion_destino' AND conrelid='public."FiadoReasignacion"'::regclass) THEN
    ALTER TABLE public."FiadoReasignacion" ADD CONSTRAINT fk_865_reasignacion_destino
      FOREIGN KEY ("destinoId", "pedidoId", "destinoWorkerId") REFERENCES public."DeudaTrabajador"(id, "pedidoId", "trabajadorId") ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='chk_865_reasignacion_valida' AND conrelid='public."FiadoReasignacion"'::regclass) THEN
    ALTER TABLE public."FiadoReasignacion" ADD CONSTRAINT chk_865_reasignacion_valida CHECK (
      monto > 0 AND "origenId" <> "destinoId" AND "origenWorkerId" <> "destinoWorkerId"
      AND length(btrim("autorizacionRef")) BETWEEN 1 AND 512
      AND length(btrim(motivo)) BETWEEN 1 AND 4000
      AND length(btrim("requestKey")) BETWEEN 1 AND 256
      AND length(fingerprint) = 64
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='chk_865_reasignacion_inactiva' AND conrelid='public."FiadoReasignacion"'::regclass) THEN
    ALTER TABLE public."FiadoReasignacion" ADD CONSTRAINT chk_865_reasignacion_inactiva CHECK (false) NOT VALID;
  END IF;
END $$;
CREATE OR REPLACE FUNCTION public.fn_fiado_reasignacion_inmutable_865() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION 'REASIGNACION_865_INMUTABLE';
END;
$$;
DROP TRIGGER IF EXISTS trg_fiado_reasignacion_inmutable_865 ON public."FiadoReasignacion";
CREATE TRIGGER trg_fiado_reasignacion_inmutable_865
  BEFORE UPDATE OR DELETE ON public."FiadoReasignacion"
  FOR EACH ROW EXECUTE FUNCTION public.fn_fiado_reasignacion_inmutable_865();
-- Datos personales y financieros: misma frontera de acceso privado que las
-- tablas de Equipos (#630). Prisma puede consultar e insertar el historial,
-- pero la API pública y los roles de lectura no pueden escribir.
ALTER TABLE public."FiadoReasignacion" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."FiadoReasignacion" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public."FiadoReasignacion" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public."FiadoReasignacion" FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_write') THEN
    -- Los privilegios por defecto del proyecto incluyen UPDATE y DELETE.
    -- Revocarlos explícitamente; el movimiento es append-only.
    REVOKE ALL ON TABLE public."FiadoReasignacion" FROM app_write;
    GRANT SELECT, INSERT ON TABLE public."FiadoReasignacion" TO app_write;
    DROP POLICY IF EXISTS reasignacion_865_backend_select ON public."FiadoReasignacion";
    CREATE POLICY reasignacion_865_backend_select ON public."FiadoReasignacion" FOR SELECT TO app_write USING (true);
    DROP POLICY IF EXISTS reasignacion_865_backend_insert ON public."FiadoReasignacion";
    CREATE POLICY reasignacion_865_backend_insert ON public."FiadoReasignacion" FOR INSERT TO app_write WITH CHECK (true);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_read') THEN
    REVOKE ALL ON TABLE public."FiadoReasignacion" FROM app_read;
    GRANT SELECT ON TABLE public."FiadoReasignacion" TO app_read;
    DROP POLICY IF EXISTS reasignacion_865_lectura ON public."FiadoReasignacion";
    CREATE POLICY reasignacion_865_lectura ON public."FiadoReasignacion" FOR SELECT TO app_read USING (true);
  END IF;
END $$;
COMMIT;
