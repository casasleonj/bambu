-- #865 C2a: registro y confirmación de recuperación. Ambas compuertas cerradas.
BEGIN;
CREATE TABLE IF NOT EXISTS public."FiadoRecuperacionReporte" (
 id text PRIMARY KEY,
 "cargoId" text NOT NULL REFERENCES public."FiadoCargoHistorico"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "actorId" text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "requestKey" text NOT NULL, fingerprint text NOT NULL, "fuenteId" text NOT NULL, "fuenteKey" text NOT NULL,
 "evidenciaSha256" text NOT NULL, evidencia bytea NOT NULL, monto decimal(10,2) NOT NULL, metodo public."MetodoPago" NOT NULL,
 "ocurridoAt" timestamptz(3) NOT NULL, "createdAt" timestamptz(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoRecuperacionReporte_requestKey_key" ON public."FiadoRecuperacionReporte"("requestKey");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoRecuperacionReporte_fuenteKey_key" ON public."FiadoRecuperacionReporte"("fuenteKey");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoRecuperacionReporte_evidenciaSha256_key" ON public."FiadoRecuperacionReporte"("evidenciaSha256");
CREATE INDEX IF NOT EXISTS "FiadoRecuperacionReporte_cargoId_idx" ON public."FiadoRecuperacionReporte"("cargoId");
CREATE TABLE IF NOT EXISTS public."FiadoRecuperacionConfirmada" (
 id text PRIMARY KEY,
 "reporteId" text NOT NULL REFERENCES public."FiadoRecuperacionReporte"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 -- El evento antecede al abono exacto; la FK se comprueba al commit.
 "abonoId" text NOT NULL REFERENCES public."AbonoDeuda"(id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 "actorId" text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "requestKey" text NOT NULL, fingerprint text NOT NULL, "previewVersion" text NOT NULL,
 "evidenciaSha256" text NOT NULL, evidencia bytea NOT NULL, monto decimal(10,2) NOT NULL,
 "saldoAntes" decimal(10,2) NOT NULL, "saldoDespues" decimal(10,2) NOT NULL,
 "confirmadoAt" timestamptz(3) NOT NULL, "fechaContable" date NOT NULL, "createdAt" timestamptz(3) NOT NULL DEFAULT now()
);
-- db push en CI puede haber creado primero el FK normal (no diferido).
-- Canonicalizar también esa vía, no confiar en CREATE TABLE IF NOT EXISTS.
ALTER TABLE public."FiadoRecuperacionConfirmada" ALTER CONSTRAINT "FiadoRecuperacionConfirmada_abonoId_fkey" DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoRecuperacionConfirmada_reporteId_key" ON public."FiadoRecuperacionConfirmada"("reporteId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoRecuperacionConfirmada_abonoId_key" ON public."FiadoRecuperacionConfirmada"("abonoId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoRecuperacionConfirmada_requestKey_key" ON public."FiadoRecuperacionConfirmada"("requestKey");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoRecuperacionConfirmada_evidenciaSha256_key" ON public."FiadoRecuperacionConfirmada"("evidenciaSha256");
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_recuperacion_reporte_inactivo' AND conrelid='public."FiadoRecuperacionReporte"'::regclass) THEN
  ALTER TABLE public."FiadoRecuperacionReporte" ADD CONSTRAINT chk_865_recuperacion_reporte_inactivo CHECK(false) NOT VALID;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_recuperacion_confirmada_inactiva' AND conrelid='public."FiadoRecuperacionConfirmada"'::regclass) THEN
  ALTER TABLE public."FiadoRecuperacionConfirmada" ADD CONSTRAINT chk_865_recuperacion_confirmada_inactiva CHECK(false) NOT VALID;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_recuperacion_reporte_valido' AND conrelid='public."FiadoRecuperacionReporte"'::regclass) THEN
  ALTER TABLE public."FiadoRecuperacionReporte" ADD CONSTRAINT chk_865_recuperacion_reporte_valido CHECK(
    monto>0 AND metodo::text IN ('EFECTIVO','NEQUI','DAVIPLATA','TRANSFERENCIA')
    AND length("requestKey") BETWEEN 1 AND 256 AND "requestKey"=btrim("requestKey")
    AND "fuenteId" ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,239}$'
    AND "fuenteKey"=encode(sha256(convert_to('["RECUPERACION_865_FUENTE",'||to_json(upper("fuenteId"))::text||']','UTF8')),'hex')
    AND fingerprint ~ '^[a-f0-9]{64}$' AND "evidenciaSha256"=encode(sha256(evidencia),'hex')
    AND octet_length(evidencia) BETWEEN 1 AND 921600 AND "ocurridoAt"<="createdAt");
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_recuperacion_confirmada_valida' AND conrelid='public."FiadoRecuperacionConfirmada"'::regclass) THEN
  ALTER TABLE public."FiadoRecuperacionConfirmada" ADD CONSTRAINT chk_865_recuperacion_confirmada_valida CHECK(
    monto>0 AND "saldoAntes">="saldoDespues" AND "saldoDespues">=0 AND "saldoAntes"-"saldoDespues"=monto
    AND length("requestKey") BETWEEN 1 AND 256 AND "requestKey"=btrim("requestKey")
    AND fingerprint~'^[a-f0-9]{64}$' AND "previewVersion"~'^[a-f0-9]{64}$'
    AND "evidenciaSha256"=encode(sha256(evidencia),'hex') AND octet_length(evidencia) BETWEEN 1 AND 921600
    AND "fechaContable"=("confirmadoAt" AT TIME ZONE 'America/Bogota')::date AND "confirmadoAt"<="createdAt");
 END IF;
END $$;

-- C2a rechaza soportes ya presentes en reporte, verificación o B3.
-- El escritor B3 no toma este lock: falta exclusión bidireccional antes de activar C2a.
-- La identidad global de cobros legados aún no está acreditada: CHECK falso
-- y comando productivo bloqueado permanecen. No deducir fuente del importe.
CREATE OR REPLACE FUNCTION public.fiado_865_recuperacion_evidencia_nueva(sha text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('RECOVERY_SOURCE:evidencia865:'||sha,0));
 IF EXISTS(SELECT 1 FROM public."FiadoRecuperacionReporte" WHERE "evidenciaSha256"=sha)
 OR EXISTS(SELECT 1 FROM public."FiadoRecuperacionConfirmada" WHERE "evidenciaSha256"=sha)
 OR EXISTS(SELECT 1 FROM public."FiadoConciliacionSoporte" WHERE sha256=sha) THEN
  RAISE EXCEPTION 'RECUPERACION_865_EVIDENCIA_REUTILIZADA' USING ERRCODE='P0001';
 END IF;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_recuperacion_evidencia_nueva(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.fiado_865_validar_recuperacion_reporte() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('RECOVERY_SOURCE:'||NEW."fuenteKey",0));
 PERFORM public.fiado_865_recuperacion_evidencia_nueva(NEW."evidenciaSha256");
 IF NOT EXISTS (SELECT 1 FROM public."FiadoCargoHistorico" c JOIN public."DeudaTrabajador" d ON d.id=c."deudaId"
 JOIN public."ResponsibilityCase" k ON k.id=c."casoId"
 JOIN public."Trabajador" w ON w.id=d."trabajadorId"
 JOIN public."User" a ON a.id=NEW."actorId" AND a.activo AND a.rol::text IN ('ADMIN','ASISTENTE') AND lower(btrim(a.username))<>'system@bambu.local'
 WHERE c.id=NEW."cargoId" AND d.tipo='FIADO_NO_COBRADO' AND d."trabajadorId"=c."trabajadorId"
 AND k.estado::text='RESUELTA_CON_CARGO' AND k."hechoEconomicoId"=d.id AND k."hechoEconomicoTipo"='DEUDA'
 AND w."userId" IS DISTINCT FROM a.id)
 THEN RAISE EXCEPTION 'RECUPERACION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_validar_recuperacion_reporte() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_validar_recuperacion_reporte ON public."FiadoRecuperacionReporte";
CREATE TRIGGER trg_865_validar_recuperacion_reporte BEFORE INSERT ON public."FiadoRecuperacionReporte" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_validar_recuperacion_reporte();

CREATE OR REPLACE FUNCTION public.fiado_865_reporte_recuperacion_completo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id='reporte-recuperacion865:'||NEW."requestKey"
   AND h.entidad='FiadoRecuperacionReporte' AND h."registroId"=NEW.id AND h."usuarioId"=NEW."actorId" AND h.accion='CREATE'
   AND h.datos::jsonb->>'operacion'='REPORTE_RECUPERACION_FIADO_865' AND h.datos::jsonb->>'fuenteKey'=NEW."fuenteKey")
 THEN RAISE EXCEPTION 'RECUPERACION_865_REPORTE_INCOMPLETO' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_reporte_recuperacion_completo() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_reporte_recuperacion_completo ON public."FiadoRecuperacionReporte";
CREATE CONSTRAINT TRIGGER trg_865_reporte_recuperacion_completo AFTER INSERT ON public."FiadoRecuperacionReporte"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fiado_865_reporte_recuperacion_completo();

CREATE OR REPLACE FUNCTION public.fiado_865_validar_recuperacion_confirmada() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE origen record; jornada timestamptz;
BEGIN
 SELECT r."fuenteKey", c."conciliacionId", c."trabajadorId", c."deudaId" INTO origen
 FROM public."FiadoRecuperacionReporte" r JOIN public."FiadoCargoHistorico" c ON c.id=r."cargoId" WHERE r.id=NEW."reporteId";
 IF NOT FOUND THEN RAISE EXCEPTION 'RECUPERACION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 jornada := NEW."fechaContable"::timestamp AT TIME ZONE 'America/Bogota';
 PERFORM pg_advisory_xact_lock(hashtextextended('CIERRE:'||to_char(jornada AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),0));
 PERFORM pg_advisory_xact_lock(hashtextextended('RECOVERY_SOURCE:'||origen."fuenteKey",0));
 PERFORM public.fiado_865_recuperacion_evidencia_nueva(NEW."evidenciaSha256");
 PERFORM pg_advisory_xact_lock(hashtextextended('OBLIGACION:'||origen."conciliacionId",0));
 PERFORM pg_advisory_xact_lock(hashtextextended('DEUDA_TRABAJADOR:'||origen."trabajadorId",0));
 IF NEW."fechaContable"<>(clock_timestamp() AT TIME ZONE 'America/Bogota')::date OR EXISTS(SELECT 1 FROM public."CierreDia" WHERE fecha=jornada)
 THEN RAISE EXCEPTION 'RECUPERACION_865_FECHA_POR_REVISAR' USING ERRCODE='P0001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public."FiadoRecuperacionReporte" r
 JOIN public."FiadoCargoHistorico" c ON c.id=r."cargoId"
 JOIN public."DeudaTrabajador" d ON d.id=c."deudaId"
 JOIN public."ResponsibilityCase" k ON k.id=c."casoId"
 JOIN public."Trabajador" w ON w.id=d."trabajadorId"
 JOIN public."User" u ON u.id=NEW."actorId" AND u.activo AND u.rol::text='ADMIN' AND lower(btrim(u.username))<>'system@bambu.local'
 WHERE r.id=NEW."reporteId" AND r.monto=NEW.monto AND r."ocurridoAt"<=NEW."confirmadoAt"
 AND (r."ocurridoAt" AT TIME ZONE 'America/Bogota')::date=NEW."fechaContable"
 AND d."montoPendiente"=NEW."saldoAntes" AND d."montoOriginal"=c.monto AND d."trabajadorId"=c."trabajadorId"
 AND d.tipo='FIADO_NO_COBRADO' AND k.estado::text='RESUELTA_CON_CARGO' AND k."hechoEconomicoId"=d.id
 AND w."userId" IS DISTINCT FROM u.id
 AND EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id='reporte-recuperacion865:'||r."requestKey" AND h."registroId"=r.id AND h."usuarioId"=r."actorId"
   AND h.entidad='FiadoRecuperacionReporte' AND h.accion='CREATE' AND h.datos::jsonb->>'operacion'='REPORTE_RECUPERACION_FIADO_865' AND h.datos::jsonb->>'fuenteKey'=r."fuenteKey")
 AND NOT EXISTS(SELECT 1 FROM public."DeduccionDeuda" WHERE "deudaId"=d.id)
 AND NOT EXISTS(SELECT 1 FROM public."AbonoDeuda" WHERE id=NEW."abonoId"))
 THEN RAISE EXCEPTION 'RECUPERACION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_validar_recuperacion_confirmada() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_validar_recuperacion_confirmada ON public."FiadoRecuperacionConfirmada";
CREATE TRIGGER trg_865_validar_recuperacion_confirmada BEFORE INSERT ON public."FiadoRecuperacionConfirmada" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_validar_recuperacion_confirmada();

-- Sustituye SOLO la congelación C1; no habilita la recuperación legada.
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
  ELSIF TG_TABLE_NAME='DeudaTrabajador' AND TG_OP='UPDATE' THEN
   permitido := (to_jsonb(NEW)-ARRAY['montoPendiente','updatedAt'])=(to_jsonb(OLD)-ARRAY['montoPendiente','updatedAt'])
    AND NEW."montoPendiente"<OLD."montoPendiente"
    AND EXISTS(SELECT 1 FROM public."FiadoCargoHistorico" c JOIN public."FiadoRecuperacionReporte" r ON r."cargoId"=c.id
     JOIN public."FiadoRecuperacionConfirmada" f ON f."reporteId"=r.id JOIN public."AbonoDeuda" a ON a.id=f."abonoId"
     WHERE c."deudaId"=OLD.id AND f."saldoAntes"=OLD."montoPendiente" AND f."saldoDespues"=NEW."montoPendiente"
     AND a."deudaId"=OLD.id AND a.monto=f.monto AND a.metodo=r.metodo AND a."registradoPorId"=f."actorId" AND a.fecha=f."confirmadoAt");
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

CREATE OR REPLACE FUNCTION public.fiado_865_recuperacion_completa() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public."FiadoRecuperacionReporte" r JOIN public."FiadoCargoHistorico" c ON c.id=r."cargoId"
 JOIN public."DeudaTrabajador" d ON d.id=c."deudaId" JOIN public."AbonoDeuda" a ON a.id=NEW."abonoId"
 WHERE r.id=NEW."reporteId" AND a."deudaId"=d.id AND a.monto=NEW.monto AND a.metodo=r.metodo AND a."registradoPorId"=NEW."actorId"
 AND a.fecha=NEW."confirmadoAt" AND d."montoOriginal"=c.monto
 AND d."montoPendiente"=c.monto-COALESCE((SELECT sum(f.monto) FROM public."FiadoRecuperacionConfirmada" f
   JOIN public."FiadoRecuperacionReporte" x ON x.id=f."reporteId" WHERE x."cargoId"=c.id),0)
 AND EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id='recuperacion-fiado865:'||NEW."requestKey" AND h.entidad='AbonoDeuda'
   AND h."registroId"=a.id AND h."usuarioId"=NEW."actorId" AND h.accion='CREATE'
   AND h.datos::jsonb->>'operacion'='RECUPERACION_FIADO_865' AND h.datos::jsonb->>'confirmacionId'=NEW.id))
 THEN RAISE EXCEPTION 'RECUPERACION_865_INCOMPLETA' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_recuperacion_completa() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_recuperacion_completa ON public."FiadoRecuperacionConfirmada";
CREATE CONSTRAINT TRIGGER trg_865_recuperacion_completa AFTER INSERT ON public."FiadoRecuperacionConfirmada"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fiado_865_recuperacion_completa();

CREATE OR REPLACE FUNCTION public.fiado_865_recuperacion_inmutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN RAISE EXCEPTION 'RECUPERACION_865_INMUTABLE' USING ERRCODE='P0001'; END $$;
DROP TRIGGER IF EXISTS trg_865_recuperacion_reporte_inmutable ON public."FiadoRecuperacionReporte";
CREATE TRIGGER trg_865_recuperacion_reporte_inmutable BEFORE UPDATE OR DELETE ON public."FiadoRecuperacionReporte" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_recuperacion_inmutable();
DROP TRIGGER IF EXISTS trg_865_recuperacion_confirmada_inmutable ON public."FiadoRecuperacionConfirmada";
CREATE TRIGGER trg_865_recuperacion_confirmada_inmutable BEFORE UPDATE OR DELETE ON public."FiadoRecuperacionConfirmada" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_recuperacion_inmutable();

DO $$ DECLARE t text; r text; BEGIN
 FOREACH t IN ARRAY ARRAY['FiadoRecuperacionReporte','FiadoRecuperacionConfirmada'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',t);
  FOREACH r IN ARRAY ARRAY['anon','authenticated','app_read','app_write'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',t,r); END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_write') THEN
   EXECUTE format('GRANT SELECT,INSERT ON TABLE public.%I TO app_write',t);
   EXECUTE format('DROP POLICY IF EXISTS recuperacion_865_select ON public.%I',t);
   EXECUTE format('CREATE POLICY recuperacion_865_select ON public.%I FOR SELECT TO app_write USING(true)',t);
   EXECUTE format('DROP POLICY IF EXISTS recuperacion_865_insert ON public.%I',t);
   EXECUTE format('CREATE POLICY recuperacion_865_insert ON public.%I FOR INSERT TO app_write WITH CHECK(true)',t);
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_read') THEN
   EXECUTE format('GRANT SELECT ON TABLE public.%I TO app_read',t);
   EXECUTE format('DROP POLICY IF EXISTS recuperacion_865_lectura ON public.%I',t);
   EXECUTE format('CREATE POLICY recuperacion_865_lectura ON public.%I FOR SELECT TO app_read USING(true)',t);
  END IF;
 END LOOP;
END $$;
COMMIT;
