-- #865 C2b-B: expand inactivo. No se permite confirmar ni mover saldo hasta
-- acreditar autorización, fuente contable y nexo exacto con recuperación.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
CREATE TABLE IF NOT EXISTS public."FiadoReversionReporte" (
 id text PRIMARY KEY,
 "cargoId" text NOT NULL REFERENCES public."FiadoCargoHistorico"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "recuperacionId" text REFERENCES public."FiadoRecuperacionConfirmada"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "deduccionCargoId" text REFERENCES public."FiadoDeduccionCargo"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "actorId" text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "requestKey" text NOT NULL, fingerprint text NOT NULL, "fuenteId" text NOT NULL, "fuenteKey" text NOT NULL,
 motivo text NOT NULL, "tipoCorreccion" text NOT NULL, monto decimal(10,2) NOT NULL,
 "evidenciaSha256" text NOT NULL, evidencia bytea NOT NULL,
 "ocurridoAt" timestamptz(3) NOT NULL, "createdAt" timestamptz(3) NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public."FiadoReversionConfirmada" (
 id text PRIMARY KEY,
 "reporteId" text NOT NULL REFERENCES public."FiadoReversionReporte"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "actorId" text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "autorizadoPorId" text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "autorizacionRef" text NOT NULL, "fuenteContableId" text NOT NULL, "fuenteContableKey" text NOT NULL,
 "requestKey" text NOT NULL, fingerprint text NOT NULL, "previewVersion" text NOT NULL,
 "evidenciaSha256" text NOT NULL, evidencia bytea NOT NULL, "soporteContableSha256" text NOT NULL, "soporteContable" bytea NOT NULL,
 monto decimal(10,2) NOT NULL, "saldoAntes" decimal(10,2) NOT NULL, "saldoDespues" decimal(10,2) NOT NULL,
 "confirmadoAt" timestamptz(3) NOT NULL, "fechaContable" date NOT NULL, "createdAt" timestamptz(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoReversionReporte_requestKey_key" ON public."FiadoReversionReporte"("requestKey");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoReversionReporte_fuenteKey_key" ON public."FiadoReversionReporte"("fuenteKey");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoReversionReporte_evidenciaSha256_key" ON public."FiadoReversionReporte"("evidenciaSha256");
CREATE INDEX IF NOT EXISTS "FiadoReversionReporte_cargoId_idx" ON public."FiadoReversionReporte"("cargoId");
CREATE INDEX IF NOT EXISTS "FiadoReversionReporte_recuperacionId_idx" ON public."FiadoReversionReporte"("recuperacionId");
CREATE INDEX IF NOT EXISTS "FiadoReversionReporte_deduccionCargoId_idx" ON public."FiadoReversionReporte"("deduccionCargoId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoReversionConfirmada_reporteId_key" ON public."FiadoReversionConfirmada"("reporteId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoReversionConfirmada_autorizacionRef_key" ON public."FiadoReversionConfirmada"("autorizacionRef");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoReversionConfirmada_fuenteContableKey_key" ON public."FiadoReversionConfirmada"("fuenteContableKey");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoReversionConfirmada_requestKey_key" ON public."FiadoReversionConfirmada"("requestKey");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoReversionConfirmada_evidenciaSha256_key" ON public."FiadoReversionConfirmada"("evidenciaSha256");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoReversionConfirmada_soporteContableSha256_key" ON public."FiadoReversionConfirmada"("soporteContableSha256");
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_reversion_reporte_inactivo' AND conrelid='public."FiadoReversionReporte"'::regclass) THEN
  ALTER TABLE public."FiadoReversionReporte" ADD CONSTRAINT chk_865_reversion_reporte_inactivo CHECK(false) NOT VALID;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_reversion_confirmada_inactiva' AND conrelid='public."FiadoReversionConfirmada"'::regclass) THEN
  ALTER TABLE public."FiadoReversionConfirmada" ADD CONSTRAINT chk_865_reversion_confirmada_inactiva CHECK(false) NOT VALID;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_reversion_reporte_valido' AND conrelid='public."FiadoReversionReporte"'::regclass) THEN
  ALTER TABLE public."FiadoReversionReporte" ADD CONSTRAINT chk_865_reversion_reporte_valido CHECK(
   (("recuperacionId" IS NOT NULL)::integer+("deduccionCargoId" IS NOT NULL)::integer)=1
   AND monto>0 AND "tipoCorreccion" IN ('RECTIFICACION_SIN_MOVIMIENTO','RESTITUCION_EFECTIVA')
   AND length(btrim(motivo)) BETWEEN 4 AND 500 AND length("requestKey") BETWEEN 1 AND 256 AND btrim("requestKey")="requestKey"
   AND "fuenteId" ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,159}$'
   AND "fuenteKey"=encode(sha256(convert_to('["REVERSION_865_FUENTE",'||to_json(upper("fuenteId"))::text||']','UTF8')),'hex')
   AND fingerprint~'^[a-f0-9]{64}$' AND "evidenciaSha256"=encode(sha256(evidencia),'hex')
   AND octet_length(evidencia) BETWEEN 1 AND 921600 AND "ocurridoAt"<="createdAt");
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_reversion_confirmada_valida' AND conrelid='public."FiadoReversionConfirmada"'::regclass) THEN
  ALTER TABLE public."FiadoReversionConfirmada" ADD CONSTRAINT chk_865_reversion_confirmada_valida CHECK(
   monto>0 AND "saldoAntes">=0 AND "saldoDespues"-"saldoAntes"=monto
   AND length("requestKey") BETWEEN 1 AND 256 AND btrim("requestKey")="requestKey"
   AND length(btrim("autorizacionRef")) BETWEEN 3 AND 240 AND "autorizacionRef"=upper(btrim("autorizacionRef"))
   AND "fuenteContableId" ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,159}$'
   AND "fuenteContableKey"=encode(sha256(convert_to('["REVERSION_865_CONTABLE",'||to_json(upper("fuenteContableId"))::text||']','UTF8')),'hex')
   AND fingerprint~'^[a-f0-9]{64}$' AND "previewVersion"~'^[a-f0-9]{64}$'
   AND "evidenciaSha256"=encode(sha256(evidencia),'hex') AND "soporteContableSha256"=encode(sha256("soporteContable"),'hex')
   AND "evidenciaSha256"<>"soporteContableSha256" AND octet_length(evidencia) BETWEEN 1 AND 921600 AND octet_length("soporteContable") BETWEEN 1 AND 921600
   AND "fechaContable"=("confirmadoAt" AT TIME ZONE 'America/Bogota')::date AND "confirmadoAt"<="createdAt");
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.fiado_865_reversion_inmutable() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN RAISE EXCEPTION 'REVERSION_865_INMUTABLE' USING ERRCODE='P0001'; END $$;
REVOKE ALL ON FUNCTION public.fiado_865_reversion_inmutable() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_reversion_reporte_inmutable ON public."FiadoReversionReporte";
CREATE TRIGGER trg_865_reversion_reporte_inmutable BEFORE UPDATE OR DELETE ON public."FiadoReversionReporte"
 FOR EACH ROW EXECUTE FUNCTION public.fiado_865_reversion_inmutable();
DROP TRIGGER IF EXISTS trg_865_reversion_confirmada_inmutable ON public."FiadoReversionConfirmada";
CREATE TRIGGER trg_865_reversion_confirmada_inmutable BEFORE UPDATE OR DELETE ON public."FiadoReversionConfirmada"
 FOR EACH ROW EXECUTE FUNCTION public.fiado_865_reversion_inmutable();
DO $$ DECLARE t text; r text; BEGIN
 FOREACH t IN ARRAY ARRAY['FiadoReversionReporte','FiadoReversionConfirmada'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  REVOKE ALL ON TABLE public."FiadoReversionReporte",public."FiadoReversionConfirmada" FROM PUBLIC;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','app_read','app_write'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',t,r); END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_read') THEN
   EXECUTE format('GRANT SELECT ON TABLE public.%I TO app_read',t);
   EXECUTE format('DROP POLICY IF EXISTS reversion_865_lectura ON public.%I',t);
   EXECUTE format('CREATE POLICY reversion_865_lectura ON public.%I FOR SELECT TO app_read USING(true)',t);
  END IF;
 END LOOP;
END $$;

-- El apoyo de C2a y el de una reversión no pueden reutilizarse. El mismo
-- lock por hash serializa ambas rutas. B3 sigue requiriendo el protocolo
-- bidireccional de origen antes de activar estas operaciones.
CREATE OR REPLACE FUNCTION public.fiado_865_recuperacion_evidencia_nueva(sha text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('RECOVERY_SOURCE:evidencia865:'||sha,0));
 IF EXISTS(SELECT 1 FROM public."FiadoRecuperacionReporte" WHERE "evidenciaSha256"=sha)
 OR EXISTS(SELECT 1 FROM public."FiadoRecuperacionConfirmada" WHERE "evidenciaSha256"=sha)
 OR EXISTS(SELECT 1 FROM public."FiadoConciliacionSoporte" WHERE sha256=sha)
 OR EXISTS(SELECT 1 FROM public."FiadoReversionReporte" WHERE "evidenciaSha256"=sha)
 OR EXISTS(SELECT 1 FROM public."FiadoReversionConfirmada" WHERE "evidenciaSha256"=sha OR "soporteContableSha256"=sha) THEN
  RAISE EXCEPTION 'RECUPERACION_865_EVIDENCIA_REUTILIZADA' USING ERRCODE='P0001';
 END IF;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_recuperacion_evidencia_nueva(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.fiado_865_validar_reversion_reporte() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE raiz record; original_monto numeric; original_fecha timestamptz; ya_revertido numeric:=0;
BEGIN
 -- Usar la misma clave de C2a para la identidad externa normalizada.
 -- No se inventa una segunda identidad para el mismo soporte.
 PERFORM pg_advisory_xact_lock(hashtextextended('RECOVERY_SOURCE:'||encode(sha256(convert_to('["RECUPERACION_865_FUENTE",'||to_json(upper(NEW."fuenteId"))::text||']','UTF8')),'hex'),0));
 PERFORM public.fiado_865_recuperacion_evidencia_nueva(NEW."evidenciaSha256");
 IF EXISTS(SELECT 1 FROM public."FiadoRecuperacionReporte" WHERE upper("fuenteId")=upper(NEW."fuenteId"))
 OR EXISTS(SELECT 1 FROM public."FiadoReversionConfirmada" WHERE upper("fuenteContableId")=upper(NEW."fuenteId"))
 THEN RAISE EXCEPTION 'REVERSION_865_FUENTE_REUTILIZADA' USING ERRCODE='P0001'; END IF;
 SELECT c."conciliacionId",c."deudaId",c."trabajadorId",c."casoId",c.monto INTO raiz FROM public."FiadoCargoHistorico" c WHERE id=NEW."cargoId";
 IF NOT FOUND THEN RAISE EXCEPTION 'REVERSION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('OBLIGACION:'||raiz."conciliacionId",0));
 PERFORM pg_advisory_xact_lock(hashtextextended('DEUDA_TRABAJADOR:'||raiz."trabajadorId",0));
 IF NOT EXISTS(SELECT 1 FROM public."DeudaTrabajador" d JOIN public."ResponsibilityCase" k ON k.id=raiz."casoId"
  JOIN public."Trabajador" w ON w.id=d."trabajadorId"
  JOIN public."User" a ON a.id=NEW."actorId" AND a.activo AND a.rol::text IN ('ADMIN','ASISTENTE') AND lower(btrim(a.username))<>'system@bambu.local'
  WHERE d.id=raiz."deudaId" AND d.tipo='FIADO_NO_COBRADO' AND d."trabajadorId"=raiz."trabajadorId"
  AND d."montoOriginal"=raiz.monto AND k.estado::text='RESUELTA_CON_CARGO' AND k."hechoEconomicoId"=d.id
  AND k."hechoEconomicoTipo"='DEUDA' AND w."userId" IS DISTINCT FROM a.id)
 THEN RAISE EXCEPTION 'REVERSION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 IF NEW."recuperacionId" IS NOT NULL AND NEW."deduccionCargoId" IS NULL THEN
  SELECT f.monto,f."confirmadoAt" INTO original_monto,original_fecha
  FROM public."FiadoRecuperacionConfirmada" f JOIN public."FiadoRecuperacionReporte" r ON r.id=f."reporteId"
  JOIN public."AbonoDeuda" a ON a.id=f."abonoId"
  WHERE f.id=NEW."recuperacionId" AND r."cargoId"=NEW."cargoId" AND a."deudaId"=raiz."deudaId"
   AND a.monto=f.monto AND a.metodo=r.metodo AND a."registradoPorId"=f."actorId" AND a.fecha=f."confirmadoAt";
 ELSIF NEW."deduccionCargoId" IS NOT NULL AND NEW."recuperacionId" IS NULL THEN
  SELECT l.monto,p."pagadoAt" INTO original_monto,original_fecha
  FROM public."FiadoDeduccionCargo" l JOIN public."FiadoDeduccionPago" p ON p.id=l."pagoId"
  JOIN public."DeduccionDeuda" d ON d.id=l."deduccionId"
  WHERE l.id=NEW."deduccionCargoId" AND l."cargoId"=NEW."cargoId" AND d."deudaId"=raiz."deudaId"
   AND d.monto=l.monto AND d."nominaId" IS NOT DISTINCT FROM p."nominaId" AND d."pagoComisionId" IS NOT DISTINCT FROM p."pagoComisionId";
 ELSE RAISE EXCEPTION 'REVERSION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 IF original_monto IS NULL OR NEW."ocurridoAt"<original_fecha THEN RAISE EXCEPTION 'REVERSION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 SELECT COALESCE(sum(f.monto),0) INTO ya_revertido FROM public."FiadoReversionConfirmada" f
 JOIN public."FiadoReversionReporte" r ON r.id=f."reporteId" WHERE r."cargoId"=NEW."cargoId"
 AND r."recuperacionId" IS NOT DISTINCT FROM NEW."recuperacionId" AND r."deduccionCargoId" IS NOT DISTINCT FROM NEW."deduccionCargoId";
 IF NEW.monto+ya_revertido>original_monto THEN RAISE EXCEPTION 'REVERSION_865_MONTO_INSUFICIENTE' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_validar_reversion_reporte() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_validar_reversion_reporte ON public."FiadoReversionReporte";
CREATE TRIGGER trg_865_validar_reversion_reporte BEFORE INSERT ON public."FiadoReversionReporte" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_validar_reversion_reporte();

CREATE OR REPLACE FUNCTION public.fiado_865_reversion_reporte_completo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id='reporte-reversion865:'||NEW."requestKey"
 AND h.entidad='FiadoReversionReporte' AND h."registroId"=NEW.id AND h."usuarioId"=NEW."actorId" AND h.accion='CREATE'
 AND h.datos::jsonb->>'operacion'='REPORTE_REVERSION_FIADO_865' AND h.datos::jsonb->>'fuenteKey'=NEW."fuenteKey")
 THEN RAISE EXCEPTION 'REVERSION_865_REPORTE_INCOMPLETO' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_reversion_reporte_completo() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_reversion_reporte_completo ON public."FiadoReversionReporte";
CREATE CONSTRAINT TRIGGER trg_865_reversion_reporte_completo AFTER INSERT ON public."FiadoReversionReporte"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fiado_865_reversion_reporte_completo();

CREATE OR REPLACE FUNCTION public.fiado_865_proteger_audit_reversion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public."FiadoReversionReporte" r WHERE starts_with(OLD.id,'reporte-reversion865:') AND r."requestKey"=substr(OLD.id,length('reporte-reversion865:')+1))
 THEN RAISE EXCEPTION 'REVERSION_865_INMUTABLE' USING ERRCODE='P0001'; END IF;
 IF TG_OP='UPDATE' THEN
  IF EXISTS(SELECT 1 FROM public."FiadoReversionReporte" r WHERE starts_with(NEW.id,'reporte-reversion865:') AND r."requestKey"=substr(NEW.id,length('reporte-reversion865:')+1))
  THEN RAISE EXCEPTION 'REVERSION_865_INMUTABLE' USING ERRCODE='P0001'; END IF;
  RETURN NEW;
 END IF; RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_audit_reversion() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_proteger_audit_reversion ON public."Historial";
CREATE TRIGGER trg_865_proteger_audit_reversion BEFORE UPDATE OR DELETE ON public."Historial" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_audit_reversion();

-- Aun si se retira CHECK(false) indebidamente, no existe una confirmación
-- acreditada hasta completar la fuente contable, el saldo neto y la auditoría.
CREATE OR REPLACE FUNCTION public.fiado_865_bloquear_confirmacion_reversion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN RAISE EXCEPTION 'REVERSION_865_ACTIVACION_BLOQUEADA' USING ERRCODE='P0001'; END $$;
REVOKE ALL ON FUNCTION public.fiado_865_bloquear_confirmacion_reversion() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_bloquear_confirmacion_reversion ON public."FiadoReversionConfirmada";
CREATE TRIGGER trg_865_bloquear_confirmacion_reversion BEFORE INSERT ON public."FiadoReversionConfirmada"
 FOR EACH ROW EXECUTE FUNCTION public.fiado_865_bloquear_confirmacion_reversion();


CREATE OR REPLACE FUNCTION public.fiado_865_proteger_fuente_reversion_c2a() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('RECOVERY_SOURCE:'||NEW."fuenteKey",0));
 IF EXISTS(SELECT 1 FROM public."FiadoReversionReporte" WHERE upper("fuenteId")=upper(NEW."fuenteId"))
 OR EXISTS(SELECT 1 FROM public."FiadoReversionConfirmada" WHERE upper("fuenteContableId")=upper(NEW."fuenteId"))
 THEN RAISE EXCEPTION 'RECUPERACION_865_FUENTE_REUTILIZADA' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_fuente_reversion_c2a() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_fuente_reversion_c2a ON public."FiadoRecuperacionReporte";
CREATE TRIGGER trg_865_fuente_reversion_c2a BEFORE INSERT ON public."FiadoRecuperacionReporte" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_fuente_reversion_c2a();


-- El saldo se deriva del neto de tres clases de evento exactas. No se
-- permite reaplicar un evento antiguo tras una reversión futura.
-- La confirmación misma permanece cerrada hasta acreditar su fuente.
CREATE OR REPLACE FUNCTION public.fiado_865_saldo_neto(cid text) RETURNS numeric
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT c.monto
  - COALESCE((SELECT sum(f.monto) FROM public."FiadoRecuperacionConfirmada" f JOIN public."FiadoRecuperacionReporte" r ON r.id=f."reporteId" WHERE r."cargoId"=c.id),0)
  - COALESCE((SELECT sum(l.monto) FROM public."FiadoDeduccionCargo" l WHERE l."cargoId"=c.id),0)
  + COALESCE((SELECT sum(f.monto) FROM public."FiadoReversionConfirmada" f JOIN public."FiadoReversionReporte" r ON r.id=f."reporteId" WHERE r."cargoId"=c.id),0)
 FROM public."FiadoCargoHistorico" c WHERE c.id=cid
$$;
REVOKE ALL ON FUNCTION public.fiado_865_saldo_neto(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.fiado_865_proteger_deuda_historica() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ancla text; permitido boolean:=false;
BEGIN
 IF TG_TABLE_NAME='DeudaTrabajador' THEN ancla:=OLD.id;
 ELSIF TG_OP='INSERT' THEN ancla:=NEW."deudaId";
 ELSE ancla:=OLD."deudaId"; END IF;
 IF EXISTS(SELECT 1 FROM public."FiadoCargoHistorico" e WHERE e."deudaId"=ancla) THEN
  IF TG_TABLE_NAME='AbonoDeuda' AND TG_OP='INSERT' THEN
   permitido := EXISTS(SELECT 1 FROM public."FiadoRecuperacionConfirmada" f JOIN public."FiadoRecuperacionReporte" r ON r.id=f."reporteId"
     JOIN public."FiadoCargoHistorico" c ON c.id=r."cargoId"
     WHERE c."deudaId"=NEW."deudaId" AND f."abonoId"=NEW.id AND NEW.monto=f.monto AND NEW.metodo=r.metodo
     AND NEW."registradoPorId"=f."actorId" AND NEW.fecha=f."confirmadoAt");
  ELSIF TG_TABLE_NAME='DeduccionDeuda' AND TG_OP='INSERT' THEN
   permitido := EXISTS(SELECT 1 FROM public."FiadoDeduccionCargo" l JOIN public."FiadoDeduccionPago" p ON p.id=l."pagoId"
    JOIN public."FiadoCargoHistorico" c ON c.id=l."cargoId" WHERE c."deudaId"=NEW."deudaId" AND l."deduccionId"=NEW.id
    AND NEW.monto=l.monto AND NEW."nominaId" IS NOT DISTINCT FROM p."nominaId" AND NEW."pagoComisionId" IS NOT DISTINCT FROM p."pagoComisionId");
  ELSIF TG_TABLE_NAME='DeudaTrabajador' AND TG_OP='UPDATE' THEN
   permitido := (to_jsonb(NEW)-ARRAY['montoPendiente','updatedAt'])=(to_jsonb(OLD)-ARRAY['montoPendiente','updatedAt'])
    AND NEW."montoPendiente" BETWEEN 0 AND OLD."montoOriginal"
    AND NEW."montoPendiente"=(SELECT public.fiado_865_saldo_neto(c.id) FROM public."FiadoCargoHistorico" c WHERE c."deudaId"=OLD.id)
    AND ((NEW."montoPendiente"<OLD."montoPendiente" AND (EXISTS(SELECT 1 FROM public."FiadoCargoHistorico" c JOIN public."FiadoRecuperacionReporte" r ON r."cargoId"=c.id
     JOIN public."FiadoRecuperacionConfirmada" f ON f."reporteId"=r.id JOIN public."AbonoDeuda" a ON a.id=f."abonoId"
     WHERE c."deudaId"=OLD.id AND f."saldoAntes"=OLD."montoPendiente" AND f."saldoDespues"=NEW."montoPendiente"
     AND a."deudaId"=OLD.id AND a.monto=f.monto AND a.metodo=r.metodo AND a."registradoPorId"=f."actorId" AND a.fecha=f."confirmadoAt")
     OR EXISTS(SELECT 1 FROM public."FiadoCargoHistorico" c JOIN public."FiadoDeduccionCargo" l ON l."cargoId"=c.id
       JOIN public."FiadoDeduccionPago" p ON p.id=l."pagoId" JOIN public."DeduccionDeuda" dd ON dd.id=l."deduccionId"
       WHERE c."deudaId"=OLD.id AND l."saldoAntes"=OLD."montoPendiente" AND l."saldoDespues"=NEW."montoPendiente"
       AND dd."deudaId"=OLD.id AND dd.monto=l.monto AND dd."nominaId" IS NOT DISTINCT FROM p."nominaId" AND dd."pagoComisionId" IS NOT DISTINCT FROM p."pagoComisionId")))
       OR (NEW."montoPendiente">OLD."montoPendiente" AND EXISTS(
         SELECT 1 FROM public."FiadoCargoHistorico" c JOIN public."FiadoReversionReporte" r ON r."cargoId"=c.id
         JOIN public."FiadoReversionConfirmada" f ON f."reporteId"=r.id
         WHERE c."deudaId"=OLD.id AND f."saldoAntes"=OLD."montoPendiente" AND f."saldoDespues"=NEW."montoPendiente"
         AND f.monto=NEW."montoPendiente"-OLD."montoPendiente"
         AND EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id='confirmacion-reversion865:'||f."requestKey"
          AND h.entidad='FiadoReversionConfirmada' AND h."registroId"=f.id AND h."usuarioId"=f."actorId" AND h.accion='CREATE'
          AND h.datos::jsonb->>'operacion'='CONFIRMACION_REVERSION_FIADO_865' AND h.datos::jsonb->>'fuenteContableKey'=f."fuenteContableKey"))));
  END IF;
  IF NOT COALESCE(permitido,false) THEN RAISE EXCEPTION 'CARGO_HISTORICO_865_RECUPERACION_BLOQUEADA' USING ERRCODE='P0001'; END IF;
 END IF;
 IF TG_TABLE_NAME<>'DeudaTrabajador' AND TG_OP='UPDATE' THEN
  IF EXISTS(SELECT 1 FROM public."FiadoCargoHistorico" e WHERE e."deudaId"=NEW."deudaId")
  THEN RAISE EXCEPTION 'CARGO_HISTORICO_865_RECUPERACION_BLOQUEADA' USING ERRCODE='P0001'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_deuda_historica() FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.fiado_865_exigir_deduccion_completa(pid text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE p record; jornada timestamptz;
BEGIN
 SELECT x.*,a."trabajadorId" INTO p FROM public."FiadoDeduccionPago" x
 JOIN public."AutorizacionDescuentoDeuda" a ON a.id=x."autorizacionId" WHERE x.id=pid AND a."revocadaAt" IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'DEDUCCION_865_INCOMPLETA' USING ERRCODE='P0001'; END IF;
 jornada:=p."fechaContable"::timestamp AT TIME ZONE 'America/Bogota';
 IF NOT EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id='deduccion-fiado865:'||p."requestKey"
   AND h.entidad='FiadoDeduccionPago' AND h."registroId"=p.id AND h."usuarioId"=p."actorId" AND h.accion='CREATE'
   AND h.datos::jsonb->>'operacion'='DEDUCCION_FIADO_865' AND h.datos::jsonb->>'fuenteKey'=p."fuenteKey")
 OR p.retenido<>COALESCE((SELECT sum(monto) FROM public."FiadoDeduccionCargo" WHERE "pagoId"=pid),0)
 OR p.ordinarias<>COALESCE((SELECT sum(d.monto) FROM public."DeduccionDeuda" d
   WHERE ((p."nominaId" IS NOT NULL AND d."nominaId"=p."nominaId") OR (p."pagoComisionId" IS NOT NULL AND d."pagoComisionId"=p."pagoComisionId"))
   AND NOT EXISTS(SELECT 1 FROM public."FiadoDeduccionCargo" l WHERE l."deduccionId"=d.id)),0)
 OR EXISTS(SELECT 1 FROM public."FiadoDeduccionCargo" l JOIN public."FiadoCargoHistorico" c ON c.id=l."cargoId"
    JOIN public."DeudaTrabajador" d ON d.id=c."deudaId" LEFT JOIN public."DeduccionDeuda" dd ON dd.id=l."deduccionId"
    WHERE l."pagoId"=pid AND (dd.id IS NULL OR dd.monto<>l.monto OR dd."deudaId"<>d.id OR c."trabajadorId"<>p."trabajadorId"
     OR dd."nominaId" IS DISTINCT FROM p."nominaId" OR dd."pagoComisionId" IS DISTINCT FROM p."pagoComisionId"
     OR d."montoPendiente"<>public.fiado_865_saldo_neto(c.id)))
 THEN RAISE EXCEPTION 'DEDUCCION_865_INCOMPLETA' USING ERRCODE='P0001'; END IF;
 IF p."nominaId" IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM public."Nomina" n WHERE n.id=p."nominaId" AND n.estado::text='PAGADA' AND n."trabajadorId"=p."trabajadorId"
    AND n."fechaPago"=jornada AND n."pagoRegistradoAt"=p."pagadoAt" AND n."metodoPago"::text IN ('EFECTIVO','NEQUI','DAVIPLATA','TRANSFERENCIA')
    AND greatest(0,n."totalComisiones"-n."comisionPagadaCaja")+n.salario=p.bruto
    AND n."totalDescuentos"=p."otrasDeducciones" AND n."descuentoDeudas"=p.ordinarias+p.retenido AND n.total=p.neto
    AND ((n."metodoPago"::text='EFECTIVO' AND NOT n."pagoFueraDeCaja" AND EXISTS(
      SELECT 1 FROM public."Gasto" g WHERE g."nominaId"=n.id AND g.categoria='NOMINA' AND g."trabajadorId"=n."trabajadorId"
      AND g.fecha=jornada AND g.monto=n.total+n."ajusteRedondeo" AND NOT g."fueraDeCaja" AND g."anuladoAt" IS NULL
      AND (g."metodoPago" IS NULL OR g."metodoPago"::text='EFECTIVO') AND g."embarqueId" IS NULL))
      OR ((n."metodoPago"::text<>'EFECTIVO' OR n."pagoFueraDeCaja") AND NOT EXISTS(SELECT 1 FROM public."Gasto" WHERE "nominaId"=n.id))))
  THEN RAISE EXCEPTION 'DEDUCCION_865_PAGO_NO_ACREDITADO' USING ERRCODE='P0001'; END IF;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM public."PagoComisionRepartidor" q JOIN public."PagoComisionEvidencia" e ON e."pagoId"=q.id
    WHERE q.id=p."pagoComisionId" AND q."trabajadorId"=p."trabajadorId" AND q."pagadoPorId"=p."actorId"
    AND q."fechaPagoReal"=jornada AND q."createdAt"=p."pagadoAt" AND q.metodo::text IN ('EFECTIVO','NEQUI','DAVIPLATA','TRANSFERENCIA')
    AND q.monto=p.bruto AND q."descuentoDeuda"=p.ordinarias+p.retenido AND q.monto-q."descuentoDeuda"=p.neto
    AND e.datos->>'version'='1' AND e.datos->>'trabajadorId'=q."trabajadorId" AND e.datos->>'desgloseCuadra'='true'
    AND e.datos->>'fechaTrabajo'=to_char(q.fecha AT TIME ZONE 'America/Bogota','YYYY-MM-DD')
    AND e.datos->>'fechaPagoRealDeclarada'=to_char(jornada AT TIME ZONE 'America/Bogota','YYYY-MM-DD')
    AND (e.datos->>'registradoAt')::timestamptz=q."createdAt" AND e.datos->'detalle'->>'tipo'=q.concepto
    AND (e.datos->>'desembolsoCentavos')::numeric=p.bruto*100
    AND (e.datos->>'totalCentavos')::numeric-(e.datos->>'pagadoAntesCentavos')::numeric=p.bruto*100
    AND (e.datos->>'pagadoAntesCentavos')::numeric=COALESCE((SELECT sum(otro.monto*100) FROM public."PagoComisionRepartidor" otro
      WHERE otro.id<>q.id AND otro."trabajadorId"=q."trabajadorId" AND otro.fecha=q.fecha AND otro.concepto=q.concepto),0)
    AND NOT EXISTS(SELECT 1 FROM public."Nomina" n WHERE n."trabajadorId"=q."trabajadorId" AND n.estado::text<>'ANULADA' AND n."fechaInicio"<=q.fecha AND n."fechaFin">=q.fecha))
  THEN RAISE EXCEPTION 'DEDUCCION_865_PAGO_NO_ACREDITADO' USING ERRCODE='P0001'; END IF;
 END IF;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_exigir_deduccion_completa(text) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.fiado_865_recuperacion_completa() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public."FiadoRecuperacionReporte" r JOIN public."FiadoCargoHistorico" c ON c.id=r."cargoId"
 JOIN public."DeudaTrabajador" d ON d.id=c."deudaId" JOIN public."AbonoDeuda" a ON a.id=NEW."abonoId"
 WHERE r.id=NEW."reporteId" AND a."deudaId"=d.id AND a.monto=NEW.monto AND a.metodo=r.metodo AND a."registradoPorId"=NEW."actorId"
 AND a.fecha=NEW."confirmadoAt" AND d."montoOriginal"=c.monto
 AND d."montoPendiente"=public.fiado_865_saldo_neto(c.id)
 AND EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id='recuperacion-fiado865:'||NEW."requestKey" AND h.entidad='AbonoDeuda'
   AND h."registroId"=a.id AND h."usuarioId"=NEW."actorId" AND h.accion='CREATE'
   AND h.datos::jsonb->>'operacion'='RECUPERACION_FIADO_865' AND h.datos::jsonb->>'confirmacionId'=NEW.id))
 THEN RAISE EXCEPTION 'RECUPERACION_865_INCOMPLETA' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_recuperacion_completa() FROM PUBLIC;

-- Protocolo de confirmación exclusivo de QA. La acreditación de una fuente
-- contable real y sus permisos D10 NO se infieren de estos registros de
-- ensayo. El escritor de producto sigue ausente y los CHECK(false) cerrados.
CREATE OR REPLACE FUNCTION public.fiado_865_reversion_fuentes_qa(f public."FiadoReversionConfirmada",r public."FiadoReversionReporte") RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT ((current_database()='bambu_qa865_c1' AND current_user='qa865c1' AND current_setting('port')='55469'
       AND current_setting('data_directory')~'/qa865-c2b\.[A-Za-z0-9]+/data$')
      OR (current_database()='bambu' AND current_user='bambu' AND current_setting('port')='5432' AND current_setting('data_directory') LIKE '/var/lib/postgresql/%'))
  OR f."requestKey" !~ '^QA865-REV:[A-Za-z0-9-]+$' OR f."fuenteContableId" !~ '^QA865:REV-CONT:[A-Z0-9-]+$'
  OR f."autorizacionRef" !~ '^QA865:REV-AUTH:[A-Z0-9-]+$' THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id=f."autorizacionRef" AND h.entidad='FiadoReversionAutorizacionQA'
  AND h."registroId"=r.id AND h."usuarioId"=f."autorizadoPorId" AND h.accion='CREATE' AND h.fecha<=f."confirmadoAt"
  AND h.datos::jsonb @> jsonb_build_object('operacion','QA865_REVERSION_AUTORIZADA','reporteId',r.id,'cargoId',r."cargoId",
    'montoCentavos',f.monto*100,'tipoCorreccion',r."tipoCorreccion",'fuenteContableId',f."fuenteContableId"))
 AND EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id=f."fuenteContableId" AND h.entidad='FiadoReversionFuenteContableQA'
  AND h."registroId"=r.id AND h."usuarioId"=f."autorizadoPorId" AND h.accion='CREATE' AND h.fecha<=f."confirmadoAt"
  AND h.datos::jsonb @> jsonb_build_object('operacion','QA865_REVERSION_CONTABLE','reporteId',r.id,'cargoId',r."cargoId",
   'montoCentavos',f.monto*100,'tipoCorreccion',r."tipoCorreccion",'soporteSha256',f."soporteContableSha256",
   'autorizacionRef',f."autorizacionRef",'fuenteContableKey',f."fuenteContableKey",'fechaContable',to_char(f."fechaContable",'YYYY-MM-DD')));
EXCEPTION WHEN invalid_text_representation THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_reversion_fuentes_qa(public."FiadoReversionConfirmada",public."FiadoReversionReporte") FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.fiado_865_bloquear_confirmacion_reversion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public."FiadoReversionReporte"%ROWTYPE; c public."FiadoCargoHistorico"%ROWTYPE;
 jornada timestamptz; previo numeric; original numeric; anterior numeric; llave text;
BEGIN
 SELECT * INTO r FROM public."FiadoReversionReporte" WHERE id=NEW."reporteId";
 IF NOT FOUND OR NOT public.fiado_865_reversion_fuentes_qa(NEW,r)
 THEN RAISE EXCEPTION 'REVERSION_865_ACTIVACION_BLOQUEADA' USING ERRCODE='P0001'; END IF;
 SELECT * INTO c FROM public."FiadoCargoHistorico" WHERE id=r."cargoId";
 IF NOT FOUND THEN RAISE EXCEPTION 'REVERSION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 jornada:=NEW."fechaContable"::timestamp AT TIME ZONE 'America/Bogota';
 PERFORM pg_advisory_xact_lock(hashtextextended('CIERRE:'||to_char(jornada AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),0));
 -- Dos fuentes normalizadas comparten namespace C2a, no el hash de su tipo.
 FOR llave IN SELECT DISTINCT u.k FROM unnest(ARRAY[
  encode(sha256(convert_to('["RECUPERACION_865_FUENTE",'||to_json(upper(r."fuenteId"))::text||']','UTF8')),'hex'),
  encode(sha256(convert_to('["RECUPERACION_865_FUENTE",'||to_json(upper(NEW."fuenteContableId"))::text||']','UTF8')),'hex')]) u(k) ORDER BY u.k
 LOOP PERFORM pg_advisory_xact_lock(hashtextextended('RECOVERY_SOURCE:'||llave,0)); END LOOP;
 FOR llave IN SELECT DISTINCT u.k FROM unnest(ARRAY[NEW."evidenciaSha256",NEW."soporteContableSha256"]) u(k) ORDER BY u.k
 LOOP PERFORM public.fiado_865_recuperacion_evidencia_nueva(llave); END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended('OBLIGACION:'||c."conciliacionId",0));
 PERFORM pg_advisory_xact_lock(hashtextextended('DEUDA_TRABAJADOR:'||c."trabajadorId",0));
 PERFORM id FROM public."User" WHERE id IN (NEW."actorId",NEW."autorizadoPorId") ORDER BY id FOR SHARE;
 -- Impide sustituir las dos acreditaciones después de verificarlas.
 PERFORM id FROM public."Historial" WHERE id IN (NEW."autorizacionRef",NEW."fuenteContableId") ORDER BY id FOR SHARE;
 IF NOT public.fiado_865_reversion_fuentes_qa(NEW,r) THEN RAISE EXCEPTION 'REVERSION_865_ACTIVACION_BLOQUEADA' USING ERRCODE='P0001'; END IF;
 IF NEW."fechaContable"<>(clock_timestamp() AT TIME ZONE 'America/Bogota')::date OR EXISTS(SELECT 1 FROM public."CierreDia" WHERE fecha=jornada)
 OR (r."ocurridoAt" AT TIME ZONE 'America/Bogota')::date<>NEW."fechaContable" OR r."ocurridoAt">NEW."confirmadoAt"
 THEN RAISE EXCEPTION 'REVERSION_865_FECHA_POR_REVISAR' USING ERRCODE='P0001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public."DeudaTrabajador" d JOIN public."ResponsibilityCase" k ON k.id=c."casoId"
  JOIN public."Trabajador" w ON w.id=d."trabajadorId" JOIN public."User" a ON a.id=NEW."actorId"
  JOIN public."User" b ON b.id=NEW."autorizadoPorId"
  WHERE d.id=c."deudaId" AND d.tipo='FIADO_NO_COBRADO' AND d."trabajadorId"=c."trabajadorId" AND d."montoOriginal"=c.monto
  AND k.estado::text='RESUELTA_CON_CARGO' AND k."hechoEconomicoId"=d.id AND k."hechoEconomicoTipo"='DEUDA'
  AND a.activo AND a.rol::text='ADMIN' AND lower(btrim(a.username))<>'system@bambu.local' AND a.id IS DISTINCT FROM w."userId"
  AND b.activo AND b.rol::text='ADMIN' AND lower(btrim(b.username))<>'system@bambu.local' AND b.id IS DISTINCT FROM w."userId"
  AND d."montoPendiente"=NEW."saldoAntes" AND NEW.monto=r.monto)
 THEN RAISE EXCEPTION 'REVERSION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM public."FiadoRecuperacionReporte" WHERE upper("fuenteId")=upper(NEW."fuenteContableId"))
 OR EXISTS(SELECT 1 FROM public."FiadoReversionReporte" WHERE upper("fuenteId")=upper(NEW."fuenteContableId"))
 OR EXISTS(SELECT 1 FROM public."FiadoReversionConfirmada" WHERE "reporteId"=r.id OR "fuenteContableKey"=NEW."fuenteContableKey" OR "autorizacionRef"=NEW."autorizacionRef")
 THEN RAISE EXCEPTION 'REVERSION_865_FUENTE_REUTILIZADA' USING ERRCODE='P0001'; END IF;
 IF r."recuperacionId" IS NOT NULL THEN
  SELECT f.monto INTO original FROM public."FiadoRecuperacionConfirmada" f
   JOIN public."FiadoRecuperacionReporte" x ON x.id=f."reporteId" JOIN public."AbonoDeuda" d ON d.id=f."abonoId"
   WHERE f.id=r."recuperacionId" AND x."cargoId"=c.id AND d."deudaId"=c."deudaId" AND d.monto=f.monto
    AND d.metodo=x.metodo AND d.fecha=f."confirmadoAt" AND d."registradoPorId"=f."actorId";
 ELSE
  SELECT l.monto INTO original FROM public."FiadoDeduccionCargo" l JOIN public."FiadoDeduccionPago" p ON p.id=l."pagoId"
   JOIN public."DeduccionDeuda" d ON d.id=l."deduccionId" WHERE l.id=r."deduccionCargoId" AND l."cargoId"=c.id AND d."deudaId"=c."deudaId"
   AND d.monto=l.monto AND d."nominaId" IS NOT DISTINCT FROM p."nominaId" AND d."pagoComisionId" IS NOT DISTINCT FROM p."pagoComisionId";
 END IF;
 SELECT COALESCE(sum(f.monto),0) INTO previo FROM public."FiadoReversionConfirmada" f JOIN public."FiadoReversionReporte" x ON x.id=f."reporteId"
 WHERE x."cargoId"=c.id AND x."recuperacionId" IS NOT DISTINCT FROM r."recuperacionId" AND x."deduccionCargoId" IS NOT DISTINCT FROM r."deduccionCargoId";
 anterior:=public.fiado_865_saldo_neto(c.id);
 IF original IS NULL OR anterior IS NULL OR original<previo+NEW.monto OR anterior<>NEW."saldoAntes" OR anterior+NEW.monto<>NEW."saldoDespues"
 OR NEW."saldoDespues">c.monto THEN RAISE EXCEPTION 'REVERSION_865_MONTO_INSUFICIENTE' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_bloquear_confirmacion_reversion() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.fiado_865_reversion_confirmada_completa() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r public."FiadoReversionReporte"%ROWTYPE;
BEGIN
 SELECT * INTO r FROM public."FiadoReversionReporte" WHERE id=NEW."reporteId";
 IF NOT FOUND OR NOT public.fiado_865_reversion_fuentes_qa(NEW,r)
 OR NOT EXISTS(SELECT 1 FROM public."FiadoCargoHistorico" c JOIN public."DeudaTrabajador" d ON d.id=c."deudaId"
   WHERE c.id=r."cargoId" AND d."montoPendiente"=public.fiado_865_saldo_neto(c.id) AND d."montoPendiente" BETWEEN 0 AND c.monto)
 OR NOT EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id='confirmacion-reversion865:'||NEW."requestKey"
   AND h.entidad='FiadoReversionConfirmada' AND h."registroId"=NEW.id AND h."usuarioId"=NEW."actorId" AND h.accion='CREATE'
   AND h.datos::jsonb @> jsonb_build_object('operacion','CONFIRMACION_REVERSION_FIADO_865','fuenteContableKey',NEW."fuenteContableKey",
    'montoCentavos',NEW.monto*100,'reporteId',r.id,'autorizacionRef',NEW."autorizacionRef"))
 THEN RAISE EXCEPTION 'REVERSION_865_CONFIRMACION_INCOMPLETA' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_reversion_confirmada_completa() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_reversion_confirmada_completa ON public."FiadoReversionConfirmada";
CREATE CONSTRAINT TRIGGER trg_865_reversion_confirmada_completa AFTER INSERT ON public."FiadoReversionConfirmada"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fiado_865_reversion_confirmada_completa();

-- Mantener las referencias de prueba, autorización y auditoría de una
-- reversión confirmada inmutables junto con su reporte.
CREATE OR REPLACE FUNCTION public.fiado_865_proteger_audit_reversion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public."FiadoReversionReporte" r WHERE starts_with(OLD.id,'reporte-reversion865:') AND r."requestKey"=substr(OLD.id,length('reporte-reversion865:')+1))
 OR EXISTS(SELECT 1 FROM public."FiadoReversionConfirmada" f WHERE OLD.id IN (f."autorizacionRef",f."fuenteContableId")
  OR (starts_with(OLD.id,'confirmacion-reversion865:') AND f."requestKey"=substr(OLD.id,length('confirmacion-reversion865:')+1)))
 THEN RAISE EXCEPTION 'REVERSION_865_INMUTABLE' USING ERRCODE='P0001'; END IF;
 IF TG_OP='UPDATE' THEN
  IF EXISTS(SELECT 1 FROM public."FiadoReversionReporte" r WHERE starts_with(NEW.id,'reporte-reversion865:') AND r."requestKey"=substr(NEW.id,length('reporte-reversion865:')+1))
  OR EXISTS(SELECT 1 FROM public."FiadoReversionConfirmada" f WHERE NEW.id IN (f."autorizacionRef",f."fuenteContableId")
   OR (starts_with(NEW.id,'confirmacion-reversion865:') AND f."requestKey"=substr(NEW.id,length('confirmacion-reversion865:')+1)))
  THEN RAISE EXCEPTION 'REVERSION_865_INMUTABLE' USING ERRCODE='P0001'; END IF;
  RETURN NEW;
 END IF; RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_audit_reversion() FROM PUBLIC;
COMMIT;
