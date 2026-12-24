-- #865 B: hecho neutro de conciliación distinto de CorreccionAbono.
-- Infraestructura aditiva; no ejecuta conciliaciones ni habilita rutas.
BEGIN;
CREATE TABLE IF NOT EXISTS public."FiadoConciliacion" (
  id TEXT PRIMARY KEY,
  "pagoR1Id" TEXT NOT NULL REFERENCES public."Pago"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "pagoR2Id" TEXT NOT NULL REFERENCES public."Pago"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "facturaOrigenId" TEXT NOT NULL REFERENCES public."Factura"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "facturaDestinoId" TEXT NOT NULL REFERENCES public."Factura"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "casoId" TEXT NOT NULL REFERENCES public."ResponsibilityCase"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "auditoriaR2Id" TEXT NOT NULL REFERENCES public."Historial"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "actorId" TEXT NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "autorizadoPorId" TEXT NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "clienteIdEnActo" TEXT NOT NULL,
  "negocioIdEnActo" TEXT,
  "reciboR1Clave" TEXT NOT NULL,
  "evidenciaR1Ref" TEXT NOT NULL,
  "evidenciaIntencionR2Ref" TEXT NOT NULL,
  "evidenciaCajaR2Ref" TEXT NOT NULL,
  "autorizacionRef" TEXT NOT NULL,
  "requestKey" TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  "previewVersion" TEXT NOT NULL,
  monto DECIMAL(10,2) NOT NULL,
  "fechaRecepcionR2" TIMESTAMPTZ NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public."FiadoConciliacion"
  ADD COLUMN IF NOT EXISTS "pendienteRevisionR1" DECIMAL(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "pendienteRevisionR2" DECIMAL(10,2) NOT NULL DEFAULT 0;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='chk_fiado_conciliacion_865_pendientes' AND conrelid='public."FiadoConciliacion"'::regclass) THEN
   ALTER TABLE public."FiadoConciliacion" ADD CONSTRAINT chk_fiado_conciliacion_865_pendientes CHECK (
     "pendienteRevisionR1" >= 0 AND "pendienteRevisionR2" >= 0 AND monto + "pendienteRevisionR1" <= 99999999.99 AND monto + "pendienteRevisionR2" <= 99999999.99
   );
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoConciliacion_pagoR1Id_key" ON public."FiadoConciliacion"("pagoR1Id");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoConciliacion_pagoR2Id_key" ON public."FiadoConciliacion"("pagoR2Id");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoConciliacion_casoId_key" ON public."FiadoConciliacion"("casoId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoConciliacion_reciboR1Clave_key" ON public."FiadoConciliacion"("reciboR1Clave");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoConciliacion_autorizacionRef_key" ON public."FiadoConciliacion"("autorizacionRef");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoConciliacion_requestKey_key" ON public."FiadoConciliacion"("requestKey");
CREATE INDEX IF NOT EXISTS "FiadoConciliacion_facturaOrigenId_idx" ON public."FiadoConciliacion"("facturaOrigenId");
CREATE INDEX IF NOT EXISTS "FiadoConciliacion_facturaDestinoId_idx" ON public."FiadoConciliacion"("facturaDestinoId");
CREATE INDEX IF NOT EXISTS "FiadoConciliacion_auditoriaR2Id_idx" ON public."FiadoConciliacion"("auditoriaR2Id");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='chk_fiado_conciliacion_865' AND conrelid='public."FiadoConciliacion"'::regclass) THEN
    ALTER TABLE public."FiadoConciliacion" ADD CONSTRAINT chk_fiado_conciliacion_865 CHECK (
      monto > 0 AND "pagoR1Id" <> "pagoR2Id" AND "facturaOrigenId" <> "facturaDestinoId"
      AND length(btrim("reciboR1Clave")) > 0 AND length(btrim("evidenciaR1Ref")) > 0
      AND length(btrim("evidenciaIntencionR2Ref")) > 0 AND length(btrim("evidenciaCajaR2Ref")) > 0
      AND length(btrim("autorizacionRef")) > 0 AND length(btrim("requestKey")) > 0
      AND fingerprint ~ '^[0-9a-f]{64}$' AND "previewVersion" ~ '^[0-9a-f]{64}$' AND length(btrim("clienteIdEnActo")) > 0
      AND "fechaRecepcionR2" <= "createdAt"
    );
  END IF;
END $$;

-- Guardar el vínculo financiero mínimo independientemente del caller.
-- El caso debe nacer ABIERTA; no materializar un cargo como efecto colateral.
CREATE OR REPLACE FUNCTION public.guardar_fiado_conciliacion_865() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'FIADO_CONCILIACION_865_INMUTABLE' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public."Factura" a
    JOIN public."Factura" b ON b.id = NEW."facturaDestinoId"
    JOIN public."Pedido" pa ON pa.id = a."pedidoId"
    JOIN public."Pedido" pb ON pb.id = b."pedidoId"
    JOIN public."Pago" r1 ON r1.id = NEW."pagoR1Id" AND r1."pedidoId" = a."pedidoId"
    JOIN public."Pago" r2 ON r2.id = NEW."pagoR2Id" AND r2."pedidoId" = a."pedidoId"
    JOIN public."Regularizacion" reg ON reg.id = r1."regularizacionId"
    JOIN public."ResponsibilityCase" ca ON ca.id = NEW."casoId" AND ca."pedidoId" = a."pedidoId"
    JOIN public."Historial" h ON h.id = NEW."auditoriaR2Id"
    WHERE a.id = NEW."facturaOrigenId"
      AND a."clienteId" = NEW."clienteIdEnActo" AND b."clienteId" = a."clienteId"
      AND a."negocioId" IS NOT DISTINCT FROM NEW."negocioIdEnActo"
      AND b."negocioId" IS NOT DISTINCT FROM a."negocioId"
      AND pa."estadoEntrega" = 'ENTREGADO' AND pb."estadoEntrega" = 'ENTREGADO'
      AND pa."clienteId" = a."clienteId" AND pb."clienteId" = b."clienteId"
      AND pa."negocioId" IS NOT DISTINCT FROM a."negocioId"
      AND pb."negocioId" IS NOT DISTINCT FROM b."negocioId"
      AND r1."regularizacionId" IS NOT NULL AND r2."regularizacionId" IS NULL AND r2.confirmacion = 'CONFIRMADO'
      AND reg."autorizadoPorId" = NEW."autorizadoPorId" AND reg."ejecutadoPorId" = NEW."actorId"
      AND reg."simulacionHash" = NEW."previewVersion" AND reg.lote = 'conciliacion865:' || NEW."requestKey"
      AND r1.monto = NEW.monto AND r2.monto = NEW.monto + NEW."pendienteRevisionR2"
      AND r1.confirmacion='CONFIRMADO'
      AND NOT EXISTS (SELECT 1 FROM public."EntregaEncargadoItem" i LEFT JOIN public."Abono" ab ON ab.id=i."abonoId"
        WHERE COALESCE(i."pagoId",ab."pagoOrigenId")=r1.id)
      AND (
        (r2.metodo='EFECTIVO' AND EXISTS (
          SELECT 1 FROM public."EntregaEncargadoItem" i LEFT JOIN public."Abono" ab ON ab.id=i."abonoId"
          WHERE NEW."evidenciaCajaR2Ref"='EntregaEncargadoItem:'||i.id
            AND (i."pagoId"=r2.id OR (ab."pagoOrigenId"=r2.id AND ab."origenCobro"='ESPEJO_PAGO'))
            AND i.monto >= NEW.monto AND i.monto <= r2.monto
        ) AND (SELECT count(*) FROM public."EntregaEncargadoItem" i LEFT JOIN public."Abono" ab ON ab.id=i."abonoId"
          WHERE i."pagoId"=r2.id OR (ab."pagoOrigenId"=r2.id AND ab."origenCobro"='ESPEJO_PAGO'))=1)
        OR
        (r2.metodo IN ('NEQUI','DAVIPLATA','TRANSFERENCIA') AND r2."confirmadoPorId" IS NOT NULL AND r2."confirmadoAt" IS NOT NULL
          AND r2."confirmadoAt" <= NEW."createdAt"
          AND NEW."evidenciaCajaR2Ref" = 'PagoConfirmacion:'||r2.id||':'||to_char(r2."confirmadoAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
      )
      AND NOT EXISTS (
        SELECT 1 FROM public."CorreccionAbono" co
        LEFT JOIN public."Abono" ab ON ab.id = co."abonoId"
        WHERE co."pagoId" IN (r1.id, r2.id) OR ab."pagoOrigenId" IN (r1.id, r2.id)
      )
      AND r1."recibidoPorId" IS NOT NULL AND ca."trabajadorId" = r1."recibidoPorId"
      AND ca."clienteId" = a."clienteId" AND ca.tipo = 'FALTANTE_CAJA' AND ca.estado = 'ABIERTA'
      AND ca."montoEstimado" = NEW.monto AND ca."hechoEconomicoId" IS NULL
      AND ca."hechoEconomicoTipo" IS NULL AND ca."autorizadoPorId" IS NULL AND ca."resueltoPorId" IS NULL AND ca."resueltoAt" IS NULL
      AND r2."offlineId" IS NOT NULL AND h.id = 'cobro-fiado:entrega:' || r2."offlineId"
      AND h.entidad = 'Pedido' AND h.accion = 'UPDATE'
      AND date_trunc('milliseconds', COALESCE(r2."ocurridoAt",r2."createdAt")) = date_trunc('milliseconds', NEW."fechaRecepcionR2")
  ) THEN
    RAISE EXCEPTION 'FIADO_CONCILIACION_865_NEXO_INVALIDO' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guardar_fiado_conciliacion_865() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_fiado_conciliacion_865 ON public."FiadoConciliacion";
CREATE TRIGGER trg_fiado_conciliacion_865 BEFORE INSERT OR UPDATE OR DELETE ON public."FiadoConciliacion"
FOR EACH ROW EXECUTE FUNCTION public.guardar_fiado_conciliacion_865();

ALTER TABLE public."FiadoConciliacion" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."FiadoConciliacion" FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public."FiadoConciliacion" FROM %I',r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_write') THEN
    REVOKE ALL ON TABLE public."FiadoConciliacion" FROM app_write;
    GRANT SELECT, INSERT ON TABLE public."FiadoConciliacion" TO app_write;
    DROP POLICY IF EXISTS conciliacion_865_backend_select ON public."FiadoConciliacion";
    CREATE POLICY conciliacion_865_backend_select ON public."FiadoConciliacion" FOR SELECT TO app_write USING (true);
    DROP POLICY IF EXISTS conciliacion_865_backend_insert ON public."FiadoConciliacion";
    CREATE POLICY conciliacion_865_backend_insert ON public."FiadoConciliacion" FOR INSERT TO app_write WITH CHECK (true);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_read') THEN
    REVOKE ALL ON TABLE public."FiadoConciliacion" FROM app_read;
    GRANT SELECT ON TABLE public."FiadoConciliacion" TO app_read;
    DROP POLICY IF EXISTS conciliacion_865_lectura ON public."FiadoConciliacion";
    CREATE POLICY conciliacion_865_lectura ON public."FiadoConciliacion" FOR SELECT TO app_read USING (true);
  END IF;
END $$;
COMMIT;
