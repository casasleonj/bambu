-- #865 C1: aditivo e inactivo. Ningún cargo real ni reclasificación.
BEGIN;
CREATE TABLE IF NOT EXISTS public."FiadoCargoHistorico" (
 id TEXT PRIMARY KEY,
 "conciliacionId" TEXT NOT NULL REFERENCES public."FiadoConciliacion"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "casoId" TEXT NOT NULL REFERENCES public."ResponsibilityCase"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "deudaId" TEXT NOT NULL REFERENCES public."DeudaTrabajador"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "trabajadorId" TEXT NOT NULL REFERENCES public."Trabajador"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "actorId" TEXT NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "autorizadoPorId" TEXT NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "autorizacionRef" TEXT NOT NULL, motivo TEXT NOT NULL, "requestKey" TEXT NOT NULL,
 fingerprint TEXT NOT NULL, "previewVersion" TEXT NOT NULL, monto DECIMAL(10,2) NOT NULL,
 "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoCargoHistorico_conciliacionId_key" ON public."FiadoCargoHistorico"("conciliacionId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoCargoHistorico_casoId_key" ON public."FiadoCargoHistorico"("casoId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoCargoHistorico_deudaId_key" ON public."FiadoCargoHistorico"("deudaId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoCargoHistorico_autorizacionRef_key" ON public."FiadoCargoHistorico"("autorizacionRef");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoCargoHistorico_requestKey_key" ON public."FiadoCargoHistorico"("requestKey");
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='chk_865_cargo_historico_inactivo' AND conrelid='public."FiadoCargoHistorico"'::regclass) THEN
  ALTER TABLE public."FiadoCargoHistorico" ADD CONSTRAINT chk_865_cargo_historico_inactivo CHECK(false) NOT VALID;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='chk_865_cargo_historico_valido' AND conrelid='public."FiadoCargoHistorico"'::regclass) THEN
  ALTER TABLE public."FiadoCargoHistorico" ADD CONSTRAINT chk_865_cargo_historico_valido CHECK(
    monto > 0 AND fingerprint ~ '^[a-f0-9]{64}$' AND "previewVersion" ~ '^[a-f0-9]{64}$'
    AND length(btrim("autorizacionRef")) BETWEEN 1 AND 512
    AND length(btrim("requestKey")) BETWEEN 1 AND 256 AND length(btrim(motivo)) BETWEEN 5 AND 4000);
 END IF;
END $$;
-- Evento sólo sobre el receptor original probado, sin inferir responsabilidad
-- por rol o entrega. D10: los conflictos de interés quedan bloqueados hasta
-- que exista la segunda aprobación acreditada, no una cadena arbitraria.
CREATE OR REPLACE FUNCTION public.fiado_865_validar_cargo_historico() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM public."FiadoConciliacion" c
   JOIN public."ResponsibilityCase" r ON r.id=c."casoId"
   JOIN public."Pago" p ON p.id=c."pagoR1Id"
   JOIN public."Factura" f ON f.id=c."facturaDestinoId"
   JOIN public."DeudaTrabajador" d ON d.id=NEW."deudaId"
   JOIN public."Trabajador" w ON w.id=d."trabajadorId"
   JOIN public."User" a ON a.id=NEW."actorId" AND a.activo AND a.rol::text='ADMIN'
   JOIN public."User" u ON u.id=NEW."autorizadoPorId" AND u.activo AND u.rol::text='ADMIN'
   WHERE c.id=NEW."conciliacionId" AND r.id=NEW."casoId" AND c.monto=NEW.monto
     AND r.tipo='FALTANTE_CAJA' AND r.estado::text='ABIERTA' AND r."montoEstimado"=c.monto
     AND r."hechoEconomicoId" IS NULL AND r."hechoEconomicoTipo" IS NULL
     AND r."resueltoAt" IS NULL AND r."resueltoPorId" IS NULL AND r."autorizadoPorId" IS NULL
     AND r."trabajadorId"=NEW."trabajadorId" AND p."recibidoPorId"=NEW."trabajadorId" AND r."pedidoId"=p."pedidoId"
     AND d."trabajadorId"=NEW."trabajadorId" AND d."pedidoId"=r."pedidoId" AND d.tipo='FIADO_NO_COBRADO'
     AND d."montoOriginal"=c.monto AND d."montoPendiente"=c.monto AND d."createdById"=a.id
     AND d."plazoNominas" IS NULL AND d."plazoDias" IS NULL AND d."porcentajePorNomina" IS NULL
     AND upper(w.rol) NOT IN ('ADMIN','ASISTENTE','CONTADOR','ADMINISTRADOR','ADMINISTRATIVO')
     AND w."userId" IS DISTINCT FROM a.id AND w."userId" IS DISTINCT FROM u.id
     AND NEW."autorizacionRef"<>c."autorizacionRef"
     AND (SELECT count(*) FROM public."FiadoConciliacionSoporte" s WHERE s."conciliacionId"=c.id)=3
     AND EXISTS (SELECT 1 FROM public."FiadoConciliacionSoporte" r1
       JOIN public."FiadoConciliacionSoporte" caja ON caja."conciliacionId"=r1."conciliacionId" AND caja.tipo='CAJA_R1'
       JOIN public."FiadoConciliacionSoporte" r2 ON r2."conciliacionId"=r1."conciliacionId" AND r2.tipo='INTENCION_R2'
       WHERE r1."conciliacionId"=c.id AND r1.tipo='RECIBO_R1'
        AND c."evidenciaR1Ref"='sha256:'||r1.sha256||';caja:'||caja.sha256 AND c."evidenciaIntencionR2Ref"='sha256:'||r2.sha256
        AND r1.sha256<>caja.sha256 AND caja.sha256<>r2.sha256 AND r1.sha256<>r2.sha256
        AND r1.sha256=encode(sha256(r1.contenido),'hex') AND caja.sha256=encode(sha256(caja.contenido),'hex')
        AND r2.sha256=encode(sha256(r2.contenido),'hex'))
     AND EXISTS (SELECT 1 FROM public."Historial" h WHERE h.id='conciliacion-fiado865:'||c."requestKey"
       AND h.entidad='Pedido' AND h."registroId"=p."pedidoId" AND h.accion='UPDATE' AND h."usuarioId"=c."actorId"
       AND h.datos::jsonb->>'operacion'='CONCILIACION_FIADO_865' AND h.datos::jsonb->>'conciliacionId'=c.id
       AND h.datos::jsonb->>'casoId'=r.id AND h.datos::jsonb->>'pagoR1Id'=c."pagoR1Id"
       AND h.datos::jsonb->>'pagoR2Id'=c."pagoR2Id" AND h.datos::jsonb->>'autorizadoPorId'=c."autorizadoPorId"
       AND h.datos::jsonb->>'autorizacionRef'=c."autorizacionRef" AND h.datos::jsonb->>'version'=c."previewVersion"
       AND h.datos::jsonb->'ingresoNuevoCentavos'='0'::jsonb)
     AND (SELECT count(*) FROM public."ReceivableEntry" e WHERE e."offlineId"='conciliacion865:'||c."requestKey")=3
     AND (SELECT count(*) FROM public."ReceivableEntry" e WHERE e."offlineId"='conciliacion865:'||c."requestKey"
       AND e.monto=c.monto AND e.tipo='PAGO' AND e."pedidoId"=p."pedidoId" AND e."facturaId"=c."facturaOrigenId")=1
     AND (SELECT count(*) FROM public."ReceivableEntry" e WHERE e."offlineId"='conciliacion865:'||c."requestKey"
       AND e.monto=c.monto AND e.tipo='REAPLICACION_SALIDA' AND e."pedidoId"=p."pedidoId" AND e."facturaId"=c."facturaOrigenId")=1
     AND (SELECT count(*) FROM public."ReceivableEntry" e WHERE e."offlineId"='conciliacion865:'||c."requestKey"
       AND e.monto=c.monto AND e.tipo='REAPLICACION_ENTRADA' AND e."pedidoId"=f."pedidoId" AND e."facturaId"=c."facturaDestinoId")=1
     AND NOT EXISTS(SELECT 1 FROM public."DeudaTrabajador" x WHERE x."pedidoId"=r."pedidoId" AND x.tipo='FIADO_NO_COBRADO' AND x.id<>d.id)
     AND NOT EXISTS(SELECT 1 FROM public."FiadoTraslado" t WHERE t."pedidoId"=r."pedidoId" OR t."debtId"=d.id)
     AND NOT EXISTS(SELECT 1 FROM public."FiadoReasignacion" m WHERE m."destinoId"=d.id OR m."origenId"=d.id)
     AND NOT EXISTS(SELECT 1 FROM public."AbonoDeuda" b WHERE b."deudaId"=d.id)
     AND NOT EXISTS(SELECT 1 FROM public."DeduccionDeuda" x WHERE x."deudaId"=d.id)
 ) THEN RAISE EXCEPTION 'CARGO_HISTORICO_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_validar_cargo_historico() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_validar_cargo_historico ON public."FiadoCargoHistorico";
CREATE TRIGGER trg_865_validar_cargo_historico BEFORE INSERT ON public."FiadoCargoHistorico"
FOR EACH ROW EXECUTE FUNCTION public.fiado_865_validar_cargo_historico();

-- Mantener íntegra la guarda B3. Única transición nueva: evento válido de
-- este mismo caso exacto, sin modificar el principal ni cambiar de trabajador.
CREATE OR REPLACE FUNCTION public.fiado_865_proteger_caso_historico() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public."FiadoConciliacion" c WHERE c."casoId"=OLD.id) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: caso histórico pendiente de resolución dedicada' USING ERRCODE='P0001'; END IF;
  IF NEW.tipo IS DISTINCT FROM OLD.tipo OR NEW."montoEstimado" IS DISTINCT FROM OLD."montoEstimado"
    OR NEW."trabajadorId" IS DISTINCT FROM OLD."trabajadorId" OR NEW."pedidoId" IS DISTINCT FROM OLD."pedidoId"
    OR NEW."embarqueId" IS DISTINCT FROM OLD."embarqueId"
  THEN RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: identidad histórica' USING ERRCODE='P0001'; END IF;
  IF NEW.estado IS DISTINCT FROM OLD.estado OR NEW."autorizadoPorId" IS DISTINCT FROM OLD."autorizadoPorId"
    OR NEW."resueltoPorId" IS DISTINCT FROM OLD."resueltoPorId" OR NEW."resueltoAt" IS DISTINCT FROM OLD."resueltoAt"
    OR NEW."hechoEconomicoId" IS DISTINCT FROM OLD."hechoEconomicoId" OR NEW."hechoEconomicoTipo" IS DISTINCT FROM OLD."hechoEconomicoTipo"
  THEN
   IF NOT COALESCE((OLD.estado::text='ABIERTA' AND NEW.estado::text='RESUELTA_CON_CARGO'
    AND NEW."hechoEconomicoTipo"='DEUDA' AND EXISTS (
      SELECT 1 FROM public."FiadoCargoHistorico" e WHERE e."casoId"=OLD.id AND e."deudaId"=NEW."hechoEconomicoId"
        AND e."actorId"=NEW."resueltoPorId" AND e."autorizadoPorId"=NEW."autorizadoPorId" AND e."createdAt"=NEW."resueltoAt"
    )),false) THEN RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: caso histórico pendiente de resolución dedicada' USING ERRCODE='P0001'; END IF;
  END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_caso_historico() FROM PUBLIC;
-- El evento y el cierre del caso son indisociables al commit.
CREATE OR REPLACE FUNCTION public.fiado_865_cargo_historico_completo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public."ResponsibilityCase" r WHERE r.id=NEW."casoId"
   AND r.estado::text='RESUELTA_CON_CARGO' AND r."hechoEconomicoId"=NEW."deudaId" AND r."hechoEconomicoTipo"='DEUDA'
   AND r."resueltoPorId"=NEW."actorId" AND r."autorizadoPorId"=NEW."autorizadoPorId" AND r."resueltoAt"=NEW."createdAt")
 THEN RAISE EXCEPTION 'CARGO_HISTORICO_865_INCOMPLETO' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_cargo_historico_completo() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_cargo_historico_completo ON public."FiadoCargoHistorico";
CREATE CONSTRAINT TRIGGER trg_865_cargo_historico_completo AFTER INSERT ON public."FiadoCargoHistorico"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fiado_865_cargo_historico_completo();

CREATE OR REPLACE FUNCTION public.fiado_865_cargo_historico_inmutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN RAISE EXCEPTION 'CARGO_HISTORICO_865_INMUTABLE' USING ERRCODE='P0001'; END $$;
DROP TRIGGER IF EXISTS trg_865_cargo_historico_inmutable ON public."FiadoCargoHistorico";
CREATE TRIGGER trg_865_cargo_historico_inmutable BEFORE UPDATE OR DELETE ON public."FiadoCargoHistorico"
FOR EACH ROW EXECUTE FUNCTION public.fiado_865_cargo_historico_inmutable();
-- El cargo permanece congelado hasta C2; las rutas genéricas no pueden
-- fabricar recuperación ni descuento, tampoco mediante escrituras directas.
CREATE OR REPLACE FUNCTION public.fiado_865_proteger_deuda_historica() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ancla text;
BEGIN
 IF TG_TABLE_NAME='DeudaTrabajador' THEN ancla:=OLD.id;
 ELSIF TG_OP='INSERT' THEN ancla:=NEW."deudaId";
 ELSE ancla:=OLD."deudaId"; END IF;
 IF EXISTS(SELECT 1 FROM public."FiadoCargoHistorico" e WHERE e."deudaId"=ancla)
 THEN RAISE EXCEPTION 'CARGO_HISTORICO_865_RECUPERACION_BLOQUEADA' USING ERRCODE='P0001'; END IF;
 IF TG_TABLE_NAME<>'DeudaTrabajador' AND TG_OP='UPDATE' THEN
  IF EXISTS(SELECT 1 FROM public."FiadoCargoHistorico" e WHERE e."deudaId"=NEW."deudaId")
  THEN RAISE EXCEPTION 'CARGO_HISTORICO_865_RECUPERACION_BLOQUEADA' USING ERRCODE='P0001'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_deuda_historica() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_proteger_deuda_historica ON public."DeudaTrabajador";
CREATE TRIGGER trg_865_proteger_deuda_historica BEFORE UPDATE OR DELETE ON public."DeudaTrabajador" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_deuda_historica();
DROP TRIGGER IF EXISTS trg_865_proteger_deuda_historica ON public."AbonoDeuda";
CREATE TRIGGER trg_865_proteger_deuda_historica BEFORE INSERT OR UPDATE OR DELETE ON public."AbonoDeuda" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_deuda_historica();
DROP TRIGGER IF EXISTS trg_865_proteger_deuda_historica ON public."DeduccionDeuda";
CREATE TRIGGER trg_865_proteger_deuda_historica BEFORE INSERT OR UPDATE OR DELETE ON public."DeduccionDeuda" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_deuda_historica();

-- Una segunda raíz por el mismo pedido no se permite. Ambos escritores
-- de nueva deuda FIADO se serializan con PEDIDO; la reasignación legítima
-- posterior necesita C3 para una excepción por evento acreditado.
CREATE OR REPLACE FUNCTION public.fiado_865_evitar_deuda_historica_duplicada() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW."pedidoId" IS NULL THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='DeudaTrabajador' THEN
  IF NEW.tipo<>'FIADO_NO_COBRADO' THEN RETURN NEW; END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('PEDIDO:'||NEW."pedidoId",0));
 IF EXISTS(SELECT 1 FROM public."FiadoCargoHistorico" e JOIN public."DeudaTrabajador" d ON d.id=e."deudaId"
   WHERE d."pedidoId"=NEW."pedidoId")
 THEN RAISE EXCEPTION 'CARGO_HISTORICO_865_DEUDA_DUPLICADA' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_evitar_deuda_historica_duplicada() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_evitar_deuda_historica_duplicada ON public."DeudaTrabajador";
CREATE TRIGGER trg_865_evitar_deuda_historica_duplicada BEFORE INSERT ON public."DeudaTrabajador" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_evitar_deuda_historica_duplicada();
DROP TRIGGER IF EXISTS trg_865_evitar_deuda_historica_duplicada ON public."FiadoTraslado";
CREATE TRIGGER trg_865_evitar_deuda_historica_duplicada BEFORE INSERT ON public."FiadoTraslado" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_evitar_deuda_historica_duplicada();

ALTER TABLE public."FiadoCargoHistorico" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."FiadoCargoHistorico" FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','app_read','app_write'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON TABLE public."FiadoCargoHistorico" FROM %I',r); END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_write') THEN
  GRANT SELECT,INSERT ON TABLE public."FiadoCargoHistorico" TO app_write;
  DROP POLICY IF EXISTS cargo_865_backend_select ON public."FiadoCargoHistorico";
  CREATE POLICY cargo_865_backend_select ON public."FiadoCargoHistorico" FOR SELECT TO app_write USING(true);
  DROP POLICY IF EXISTS cargo_865_backend_insert ON public."FiadoCargoHistorico";
  CREATE POLICY cargo_865_backend_insert ON public."FiadoCargoHistorico" FOR INSERT TO app_write WITH CHECK(true);
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_read') THEN
  GRANT SELECT ON TABLE public."FiadoCargoHistorico" TO app_read;
  DROP POLICY IF EXISTS cargo_865_lectura ON public."FiadoCargoHistorico";
  CREATE POLICY cargo_865_lectura ON public."FiadoCargoHistorico" FOR SELECT TO app_read USING(true);
 END IF;
END $$;
COMMIT;
