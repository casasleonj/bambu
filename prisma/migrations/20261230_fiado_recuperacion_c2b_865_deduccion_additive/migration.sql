-- #865 C2b: estructura inactiva para la retención de fiado en un pago real.
-- NO activar ni reemplazar aún los escritores/guardas C1 y C2a.
BEGIN;
-- Acotar espera DDL: no encolar tráfico indefinidamente en una futura ventana aprobada.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
CREATE TABLE IF NOT EXISTS public."FiadoDeduccionPago" (
 id text PRIMARY KEY,
 "nominaId" text REFERENCES public."Nomina"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "pagoComisionId" text REFERENCES public."PagoComisionRepartidor"(id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 "autorizacionId" text NOT NULL REFERENCES public."AutorizacionDescuentoDeuda"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "actorId" text NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "requestKey" text NOT NULL, "fuenteKey" text NOT NULL, fingerprint text NOT NULL,
 bruto decimal(10,2) NOT NULL, "otrasDeducciones" decimal(10,2) NOT NULL,
 ordinarias decimal(10,2) NOT NULL, retenido decimal(10,2) NOT NULL, neto decimal(10,2) NOT NULL,
 porcentaje integer NOT NULL, "fechaContable" date NOT NULL, "pagadoAt" timestamptz(3) NOT NULL,
 "createdAt" timestamptz(3) NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public."FiadoDeduccionCargo" (
 id text PRIMARY KEY,
 "pagoId" text NOT NULL REFERENCES public."FiadoDeduccionPago"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "cargoId" text NOT NULL REFERENCES public."FiadoCargoHistorico"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 "deduccionId" text NOT NULL REFERENCES public."DeduccionDeuda"(id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 monto decimal(10,2) NOT NULL, "saldoAntes" decimal(10,2) NOT NULL, "saldoDespues" decimal(10,2) NOT NULL,
 "createdAt" timestamptz(3) NOT NULL DEFAULT now()
);
ALTER TABLE public."FiadoDeduccionPago" ALTER CONSTRAINT "FiadoDeduccionPago_pagoComisionId_fkey" DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public."FiadoDeduccionCargo" ALTER CONSTRAINT "FiadoDeduccionCargo_deduccionId_fkey" DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoDeduccionPago_nominaId_key" ON public."FiadoDeduccionPago"("nominaId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoDeduccionPago_pagoComisionId_key" ON public."FiadoDeduccionPago"("pagoComisionId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoDeduccionPago_requestKey_key" ON public."FiadoDeduccionPago"("requestKey");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoDeduccionPago_fuenteKey_key" ON public."FiadoDeduccionPago"("fuenteKey");
CREATE INDEX IF NOT EXISTS "FiadoDeduccionPago_autorizacionId_idx" ON public."FiadoDeduccionPago"("autorizacionId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoDeduccionCargo_deduccionId_key" ON public."FiadoDeduccionCargo"("deduccionId");
CREATE UNIQUE INDEX IF NOT EXISTS "FiadoDeduccionCargo_pagoId_cargoId_key" ON public."FiadoDeduccionCargo"("pagoId","cargoId");
CREATE INDEX IF NOT EXISTS "FiadoDeduccionCargo_cargoId_idx" ON public."FiadoDeduccionCargo"("cargoId");
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_deduccion_pago_inactivo' AND conrelid='public."FiadoDeduccionPago"'::regclass) THEN
  ALTER TABLE public."FiadoDeduccionPago" ADD CONSTRAINT chk_865_deduccion_pago_inactivo CHECK(false) NOT VALID;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_deduccion_cargo_inactivo' AND conrelid='public."FiadoDeduccionCargo"'::regclass) THEN
  ALTER TABLE public."FiadoDeduccionCargo" ADD CONSTRAINT chk_865_deduccion_cargo_inactivo CHECK(false) NOT VALID;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_deduccion_pago_valido' AND conrelid='public."FiadoDeduccionPago"'::regclass) THEN
  ALTER TABLE public."FiadoDeduccionPago" ADD CONSTRAINT chk_865_deduccion_pago_valido CHECK(
   (("nominaId" IS NOT NULL)::integer + ("pagoComisionId" IS NOT NULL)::integer)=1
   AND length("requestKey") BETWEEN 1 AND 256 AND btrim("requestKey")="requestKey"
   AND "fuenteKey"~'^[a-f0-9]{64}$' AND fingerprint~'^[a-f0-9]{64}$'
   AND bruto>0 AND "otrasDeducciones">=0 AND ordinarias>=0 AND retenido>0 AND neto>=0
   AND bruto-"otrasDeducciones"-ordinarias-retenido=neto
   AND porcentaje IN (30,40,50) AND retenido+ordinarias<=floor(bruto*porcentaje/100)
   AND "fechaContable"=("pagadoAt" AT TIME ZONE 'America/Bogota')::date AND "pagadoAt"<="createdAt");
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_deduccion_pago_tope_disponible' AND conrelid='public."FiadoDeduccionPago"'::regclass) THEN
  ALTER TABLE public."FiadoDeduccionPago" ADD CONSTRAINT chk_865_deduccion_pago_tope_disponible CHECK(
   retenido+ordinarias<=floor(greatest(0,bruto-"otrasDeducciones")*porcentaje/100));
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_865_deduccion_cargo_valido' AND conrelid='public."FiadoDeduccionCargo"'::regclass) THEN
  ALTER TABLE public."FiadoDeduccionCargo" ADD CONSTRAINT chk_865_deduccion_cargo_valido CHECK(
   monto>0 AND "saldoDespues">=0 AND "saldoAntes"-"saldoDespues"=monto);
 END IF;
END $$;
-- El evento se prepara ANTES de la liquidación: no atribuir retrospectivamente
-- una retención a un pago que ya existía. FK de comisión diferida al commit.
CREATE OR REPLACE FUNCTION public.fiado_865_validar_deduccion_pago() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a record; jornada timestamptz; clave text;
BEGIN
 jornada := NEW."fechaContable"::timestamp AT TIME ZONE 'America/Bogota';
 PERFORM pg_advisory_xact_lock(hashtextextended('CIERRE:'||to_char(jornada AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),0));
 clave := encode(sha256(convert_to('["DEDUCCION_865",'||to_json(CASE WHEN NEW."nominaId" IS NOT NULL THEN 'NOMINA' ELSE 'COMISION' END)::text||','||to_json(COALESCE(NEW."nominaId",NEW."pagoComisionId"))::text||']','UTF8')),'hex');
 IF NEW."fuenteKey" IS DISTINCT FROM clave THEN RAISE EXCEPTION 'DEDUCCION_865_FUENTE_INVALIDA' USING ERRCODE='P0001'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('RECOVERY_SOURCE:'||clave,0));
 IF NEW."fechaContable"<>(clock_timestamp() AT TIME ZONE 'America/Bogota')::date OR NEW."pagadoAt">clock_timestamp()
 OR EXISTS(SELECT 1 FROM public."CierreDia" WHERE fecha=jornada)
 THEN RAISE EXCEPTION 'DEDUCCION_865_FECHA_POR_REVISAR' USING ERRCODE='P0001'; END IF;
 SELECT x.*,w."userId" AS "userTrabajador" INTO a
 FROM public."AutorizacionDescuentoDeuda" x JOIN public."Trabajador" w ON w.id=x."trabajadorId"
 JOIN public."User" u ON u.id=NEW."actorId" AND u.activo AND u.rol::text='ADMIN' AND lower(btrim(u.username))<>'system@bambu.local'
 WHERE x.id=NEW."autorizacionId" FOR SHARE OF x,w,u;
 IF NOT FOUND OR a."revocadaAt" IS NOT NULL OR a."createdAt">NEW."pagadoAt" OR a.porcentaje<>NEW.porcentaje
 OR a."userTrabajador" IS NOT DISTINCT FROM NEW."actorId" OR length(btrim(a.referencia))=0
 THEN RAISE EXCEPTION 'DEDUCCION_865_AUTORIZACION_INVALIDA' USING ERRCODE='P0001'; END IF;
 IF NEW."nominaId" IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM public."Nomina" n WHERE n.id=NEW."nominaId" AND n."trabajadorId"=a."trabajadorId"
   AND n.estado::text='PENDIENTE' AND n."fechaPago" IS NULL AND n."pagoRegistradoAt" IS NULL
   AND greatest(0,n."totalComisiones"-n."comisionPagadaCaja")+n.salario=NEW.bruto
   AND n."totalDescuentos"=NEW."otrasDeducciones" AND n."descuentoDeudas"=NEW.ordinarias
   AND n.total=NEW.neto+NEW.retenido
   AND n."comisionPagadaCaja"=COALESCE((SELECT sum(q.monto) FROM public."PagoComisionRepartidor" q WHERE q."trabajadorId"=n."trabajadorId" AND q.fecha>=n."fechaInicio" AND q.fecha<n."fechaFin"+interval '1 day'),0)
   AND NOT EXISTS(SELECT 1 FROM public."Nomina" otro WHERE otro."trabajadorId"=n."trabajadorId" AND otro.id<>n.id AND otro.estado::text<>'ANULADA' AND otro."fechaInicio"<=n."fechaFin" AND otro."fechaFin">=n."fechaInicio"))
  OR EXISTS(SELECT 1 FROM public."Gasto" WHERE "nominaId"=NEW."nominaId")
  THEN RAISE EXCEPTION 'DEDUCCION_865_NOMINA_NO_PREPARADA' USING ERRCODE='P0001'; END IF;
 ELSE
  IF NEW."otrasDeducciones"<>0 OR EXISTS(SELECT 1 FROM public."PagoComisionRepartidor" WHERE id=NEW."pagoComisionId")
  THEN RAISE EXCEPTION 'DEDUCCION_865_COMISION_NO_PREPARADA' USING ERRCODE='P0001'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_validar_deduccion_pago() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_validar_deduccion_pago ON public."FiadoDeduccionPago";
CREATE TRIGGER trg_865_validar_deduccion_pago BEFORE INSERT ON public."FiadoDeduccionPago" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_validar_deduccion_pago();

-- En esta fase no existe verificador D10 de alcance escrito. El único
-- soporte admitido por el adaptador de ensayo es una referencia QA865
-- explícita por cargo y tope; nunca habilitar estas compuertas en producción.
CREATE OR REPLACE FUNCTION public.fiado_865_validar_deduccion_cargo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE raiz record; a record; alcance jsonb;
BEGIN
 SELECT c."conciliacionId",c."deudaId",c."trabajadorId",c.monto,c."casoId" INTO raiz FROM public."FiadoCargoHistorico" c WHERE id=NEW."cargoId";
 IF NOT FOUND THEN RAISE EXCEPTION 'DEDUCCION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('OBLIGACION:'||raiz."conciliacionId",0));
 PERFORM pg_advisory_xact_lock(hashtextextended('DEUDA_TRABAJADOR:'||raiz."trabajadorId",0));
 SELECT x.*,p."pagadoAt",p."actorId" INTO a FROM public."FiadoDeduccionPago" p
 JOIN public."AutorizacionDescuentoDeuda" x ON x.id=p."autorizacionId" WHERE p.id=NEW."pagoId" FOR SHARE OF x;
 IF NOT FOUND OR a."trabajadorId"<>raiz."trabajadorId" OR a."revocadaAt" IS NOT NULL
 THEN RAISE EXCEPTION 'DEDUCCION_865_AUTORIZACION_INVALIDA' USING ERRCODE='P0001'; END IF;
 -- La referencia QA no es autorización escrita real: rechazarla fuera
 -- del laboratorio incluso ante una apertura manual indebida de la compuerta.
 IF NOT (
   (current_database()='bambu_qa865_c1' AND current_user='qa865c1' AND current_setting('port')='55469'
     AND current_setting('data_directory') ~ '/qa865-c2b\.[A-Za-z0-9]+/data$')
   OR (current_database()='bambu' AND current_user='bambu' AND current_setting('port')='5432'
     AND current_setting('data_directory') LIKE '/var/lib/postgresql/%')
 ) THEN RAISE EXCEPTION 'DEDUCCION_865_ALCANCE_NO_ACREDITADO' USING ERRCODE='P0001'; END IF;
 BEGIN alcance:=a.referencia::jsonb; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'DEDUCCION_865_ALCANCE_NO_ACREDITADO' USING ERRCODE='P0001'; END;
 IF alcance->>'tipo' IS DISTINCT FROM 'QA865-C2B' OR jsonb_typeof(alcance->'cargos') IS DISTINCT FROM 'array' OR NOT EXISTS(
  SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(alcance->'cargos')='array' THEN alcance->'cargos' ELSE '[]'::jsonb END) j
  CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(j->'maxCentavos')='number' THEN (j->>'maxCentavos')::numeric END AS maximo) m
  WHERE j->>'cargoId'=NEW."cargoId" AND m.maximo=trunc(m.maximo) AND m.maximo BETWEEN 1 AND 9999999999
  AND m.maximo >= NEW.monto*100 + COALESCE((SELECT sum(l.monto*100) FROM public."FiadoDeduccionCargo" l JOIN public."FiadoDeduccionPago" q ON q.id=l."pagoId" WHERE l."cargoId"=NEW."cargoId" AND q."autorizacionId"=a.id),0))
 THEN RAISE EXCEPTION 'DEDUCCION_865_ALCANCE_NO_ACREDITADO' USING ERRCODE='P0001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public."DeudaTrabajador" d JOIN public."ResponsibilityCase" k ON k.id=raiz."casoId"
  WHERE d.id=raiz."deudaId" AND d.tipo='FIADO_NO_COBRADO' AND d."trabajadorId"=raiz."trabajadorId"
  AND d."montoOriginal"=raiz.monto AND d."montoPendiente"=NEW."saldoAntes" AND k.estado::text='RESUELTA_CON_CARGO'
  AND k."hechoEconomicoId"=d.id AND k."hechoEconomicoTipo"='DEUDA')
 OR EXISTS(SELECT 1 FROM public."DeduccionDeuda" WHERE id=NEW."deduccionId")
 THEN RAISE EXCEPTION 'DEDUCCION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_validar_deduccion_cargo() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_validar_deduccion_cargo ON public."FiadoDeduccionCargo";
CREATE TRIGGER trg_865_validar_deduccion_cargo BEFORE INSERT ON public."FiadoDeduccionCargo" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_validar_deduccion_cargo();

-- La prueba de completitud se ejecuta al commit tanto del encabezado como
-- de las líneas: no pueden quedar retención, deuda o desembolso huérfanos.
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
     OR d."montoPendiente"<>c.monto-COALESCE((SELECT sum(f.monto) FROM public."FiadoRecuperacionConfirmada" f JOIN public."FiadoRecuperacionReporte" r ON r.id=f."reporteId" WHERE r."cargoId"=c.id),0)
       -COALESCE((SELECT sum(k.monto) FROM public."FiadoDeduccionCargo" k WHERE k."cargoId"=c.id),0)))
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
CREATE OR REPLACE FUNCTION public.fiado_865_comprobar_deduccion_pago() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_TABLE_NAME='FiadoDeduccionCargo' THEN PERFORM public.fiado_865_exigir_deduccion_completa(NEW."pagoId");
 ELSE PERFORM public.fiado_865_exigir_deduccion_completa(NEW.id); END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_comprobar_deduccion_pago() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_comprobar_deduccion_pago ON public."FiadoDeduccionPago";
CREATE CONSTRAINT TRIGGER trg_865_comprobar_deduccion_pago AFTER INSERT ON public."FiadoDeduccionPago"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fiado_865_comprobar_deduccion_pago();
DROP TRIGGER IF EXISTS trg_865_comprobar_deduccion_cargo ON public."FiadoDeduccionCargo";
CREATE CONSTRAINT TRIGGER trg_865_comprobar_deduccion_cargo AFTER INSERT ON public."FiadoDeduccionCargo"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fiado_865_comprobar_deduccion_pago();

-- Hasta la reversión compensatoria, congelar únicamente fuentes acreditadas.
CREATE OR REPLACE FUNCTION public.fiado_865_proteger_liquidacion_deducida() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ligado boolean:=false;
BEGIN
 IF TG_TABLE_NAME='Nomina' THEN
  ligado:=EXISTS(SELECT 1 FROM public."FiadoDeduccionPago" WHERE "nominaId"=OLD.id);
  IF ligado AND TG_OP='UPDATE' AND OLD.estado::text='PENDIENTE' AND NEW.estado::text='PAGADA' THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='PagoComisionRepartidor' THEN
  ligado:=EXISTS(SELECT 1 FROM public."FiadoDeduccionPago" WHERE "pagoComisionId"=OLD.id);
 ELSIF TG_TABLE_NAME='Gasto' THEN
  ligado:=EXISTS(SELECT 1 FROM public."FiadoDeduccionPago" WHERE "nominaId"=OLD."nominaId");
  IF TG_OP='UPDATE' THEN ligado:=ligado OR EXISTS(SELECT 1 FROM public."FiadoDeduccionPago" WHERE "nominaId"=NEW."nominaId"); END IF;
 ELSIF TG_TABLE_NAME='AutorizacionDescuentoDeuda' THEN
  ligado:=EXISTS(SELECT 1 FROM public."FiadoDeduccionPago" WHERE "autorizacionId"=OLD.id);
  -- Revocar no invalida un pago pasado. No se puede alterar el alcance firmado.
  IF ligado AND TG_OP='UPDATE' AND OLD."revocadaAt" IS NULL AND NEW."revocadaAt" IS NOT NULL
   AND (to_jsonb(NEW)-ARRAY['revocadaAt','revocadaPorId'])=(to_jsonb(OLD)-ARRAY['revocadaAt','revocadaPorId']) THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='PagoComisionFechaCorreccion' THEN
  ligado:=EXISTS(SELECT 1 FROM public."FiadoDeduccionPago" WHERE "pagoComisionId"=NEW."pagoId");
 END IF;
 IF ligado THEN RAISE EXCEPTION 'DEDUCCION_865_REVERSO_REQUERIDO' USING ERRCODE='P0001'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_liquidacion_deducida() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_proteger_nomina_deducida ON public."Nomina";
CREATE TRIGGER trg_865_proteger_nomina_deducida BEFORE UPDATE OR DELETE ON public."Nomina" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_liquidacion_deducida();
DROP TRIGGER IF EXISTS trg_865_proteger_comision_deducida ON public."PagoComisionRepartidor";
CREATE TRIGGER trg_865_proteger_comision_deducida BEFORE UPDATE OR DELETE ON public."PagoComisionRepartidor" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_liquidacion_deducida();
DROP TRIGGER IF EXISTS trg_865_proteger_gasto_deducido ON public."Gasto";
CREATE TRIGGER trg_865_proteger_gasto_deducido BEFORE UPDATE OR DELETE ON public."Gasto" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_liquidacion_deducida();
DROP TRIGGER IF EXISTS trg_865_proteger_fecha_pago_deducido ON public."PagoComisionFechaCorreccion";
CREATE TRIGGER trg_865_proteger_fecha_pago_deducido BEFORE INSERT ON public."PagoComisionFechaCorreccion" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_liquidacion_deducida();

DROP TRIGGER IF EXISTS trg_865_proteger_autorizacion_deducida ON public."AutorizacionDescuentoDeuda";
CREATE TRIGGER trg_865_proteger_autorizacion_deducida BEFORE UPDATE OR DELETE ON public."AutorizacionDescuentoDeuda" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_liquidacion_deducida();

-- Proteger también las inserciones tardías y la auditoría de una fuente
-- ya acreditada. El flujo ordinario sin un encabezado C2b no se altera.
CREATE OR REPLACE FUNCTION public.fiado_865_proteger_fuente_deducida() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ligado boolean:=false;
BEGIN
 IF TG_TABLE_NAME='Gasto' THEN
  IF EXISTS(SELECT 1 FROM public."FiadoDeduccionPago" WHERE "nominaId"=NEW."nominaId")
  AND NOT EXISTS(SELECT 1 FROM public."Nomina" n WHERE n.id=NEW."nominaId"
    AND n.estado::text='PAGADA' AND n."metodoPago"::text='EFECTIVO' AND NOT n."pagoFueraDeCaja"
    AND NEW.categoria='NOMINA' AND NEW."trabajadorId"=n."trabajadorId" AND NEW.fecha=n."fechaPago"
    AND NEW.monto=n.total+n."ajusteRedondeo" AND NOT NEW."fueraDeCaja" AND NEW."anuladoAt" IS NULL
    AND (NEW."metodoPago" IS NULL OR NEW."metodoPago"::text='EFECTIVO') AND NEW."embarqueId" IS NULL)
  THEN RAISE EXCEPTION 'DEDUCCION_865_PAGO_NO_ACREDITADO' USING ERRCODE='P0001'; END IF;
 ELSIF TG_TABLE_NAME='DeduccionDeuda' THEN
  ligado:=EXISTS(SELECT 1 FROM public."FiadoDeduccionPago" p WHERE p."nominaId"=OLD."nominaId" OR p."pagoComisionId"=OLD."pagoComisionId");
  IF TG_OP='UPDATE' THEN ligado:=ligado OR EXISTS(SELECT 1 FROM public."FiadoDeduccionPago" p WHERE p."nominaId"=NEW."nominaId" OR p."pagoComisionId"=NEW."pagoComisionId"); END IF;
 ELSIF TG_TABLE_NAME='Historial' THEN
  IF starts_with(OLD.id,'deduccion-fiado865:') THEN
   ligado:=EXISTS(SELECT 1 FROM public."FiadoDeduccionPago" p WHERE p."requestKey"=substr(OLD.id,length('deduccion-fiado865:')+1));
  END IF;
  IF TG_OP='UPDATE' THEN
   IF starts_with(NEW.id,'deduccion-fiado865:') THEN
    ligado:=ligado OR EXISTS(SELECT 1 FROM public."FiadoDeduccionPago" p WHERE p."requestKey"=substr(NEW.id,length('deduccion-fiado865:')+1));
   END IF;
  END IF;
 ELSIF TG_TABLE_NAME='CorreccionGasto' THEN
  ligado:=EXISTS(SELECT 1 FROM public."Gasto" g JOIN public."FiadoDeduccionPago" p ON p."nominaId"=g."nominaId" WHERE g.id=NEW."gastoId");
 END IF;
 IF ligado THEN RAISE EXCEPTION 'DEDUCCION_865_REVERSO_REQUERIDO' USING ERRCODE='P0001'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_fuente_deducida() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_proteger_gasto_nuevo_deducido ON public."Gasto";
CREATE TRIGGER trg_865_proteger_gasto_nuevo_deducido BEFORE INSERT ON public."Gasto"
 FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_fuente_deducida();
DROP TRIGGER IF EXISTS trg_865_proteger_ordinaria_deducida ON public."DeduccionDeuda";
CREATE TRIGGER trg_865_proteger_ordinaria_deducida BEFORE UPDATE OR DELETE ON public."DeduccionDeuda"
 FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_fuente_deducida();
DROP TRIGGER IF EXISTS trg_865_proteger_auditoria_deducida ON public."Historial";
CREATE TRIGGER trg_865_proteger_auditoria_deducida BEFORE UPDATE OR DELETE ON public."Historial"
 FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_fuente_deducida();
DROP TRIGGER IF EXISTS trg_865_proteger_correccion_gasto_deducido ON public."CorreccionGasto";
CREATE TRIGGER trg_865_proteger_correccion_gasto_deducido BEFORE INSERT ON public."CorreccionGasto"
 FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_fuente_deducida();

-- Las ordinarias iniciales de comisión se forman en la misma liquidación.
-- Limitar la inserción al total declarado, que la guarda diferida del
-- encabezado ya comprueba exactamente al commit. No encolar triggers diferidos
-- globales en DeduccionDeuda: afectaría las operaciones legadas.
CREATE OR REPLACE FUNCTION public.fiado_865_comprobar_fuente_deducida() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE p record; existentes numeric;
BEGIN
 SELECT x.* INTO p FROM public."FiadoDeduccionPago" x WHERE x."nominaId"=NEW."nominaId" OR x."pagoComisionId"=NEW."pagoComisionId";
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.monto<=0 THEN RAISE EXCEPTION 'DEDUCCION_865_INCOMPLETA' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM public."FiadoDeduccionCargo" l WHERE l."pagoId"=p.id AND l."deduccionId"=NEW.id)
 THEN RETURN NEW; END IF;
 SELECT COALESCE(sum(d.monto),0) INTO existentes FROM public."DeduccionDeuda" d
 WHERE ((p."nominaId" IS NOT NULL AND d."nominaId"=p."nominaId") OR (p."pagoComisionId" IS NOT NULL AND d."pagoComisionId"=p."pagoComisionId"))
 AND NOT EXISTS(SELECT 1 FROM public."FiadoDeduccionCargo" l WHERE l."deduccionId"=d.id);
 IF existentes+NEW.monto>p.ordinarias THEN RAISE EXCEPTION 'DEDUCCION_865_INCOMPLETA' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_comprobar_fuente_deducida() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_comprobar_fuente_deducida ON public."DeduccionDeuda";
CREATE TRIGGER trg_865_comprobar_fuente_deducida BEFORE INSERT ON public."DeduccionDeuda"
 FOR EACH ROW EXECUTE FUNCTION public.fiado_865_comprobar_fuente_deducida();

-- Mantener las excepciones C2a; agregar únicamente el nexo C2b exacto y
-- permitir abonar después de una retención acreditada. Nunca deducción genérica.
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
    AND NEW."montoPendiente"<OLD."montoPendiente"
    AND (EXISTS(SELECT 1 FROM public."FiadoCargoHistorico" c JOIN public."FiadoRecuperacionReporte" r ON r."cargoId"=c.id
     JOIN public."FiadoRecuperacionConfirmada" f ON f."reporteId"=r.id JOIN public."AbonoDeuda" a ON a.id=f."abonoId"
     WHERE c."deudaId"=OLD.id AND f."saldoAntes"=OLD."montoPendiente" AND f."saldoDespues"=NEW."montoPendiente"
     AND a."deudaId"=OLD.id AND a.monto=f.monto AND a.metodo=r.metodo AND a."registradoPorId"=f."actorId" AND a.fecha=f."confirmadoAt")
     OR EXISTS(SELECT 1 FROM public."FiadoCargoHistorico" c JOIN public."FiadoDeduccionCargo" l ON l."cargoId"=c.id
       JOIN public."FiadoDeduccionPago" p ON p.id=l."pagoId" JOIN public."DeduccionDeuda" dd ON dd.id=l."deduccionId"
       WHERE c."deudaId"=OLD.id AND l."saldoAntes"=OLD."montoPendiente" AND l."saldoDespues"=NEW."montoPendiente"
       AND dd."deudaId"=OLD.id AND dd.monto=l.monto AND dd."nominaId" IS NOT DISTINCT FROM p."nominaId" AND dd."pagoComisionId" IS NOT DISTINCT FROM p."pagoComisionId"));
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
 AND NOT EXISTS(SELECT 1 FROM public."DeduccionDeuda" dd WHERE dd."deudaId"=d.id AND NOT EXISTS(SELECT 1 FROM public."FiadoDeduccionCargo" l WHERE l."deduccionId"=dd.id AND l."cargoId"=c.id AND l.monto=dd.monto))
 AND NOT EXISTS(SELECT 1 FROM public."AbonoDeuda" WHERE id=NEW."abonoId"))
 THEN RAISE EXCEPTION 'RECUPERACION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_validar_recuperacion_confirmada() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_865_validar_recuperacion_confirmada ON public."FiadoRecuperacionConfirmada";
CREATE TRIGGER trg_865_validar_recuperacion_confirmada BEFORE INSERT ON public."FiadoRecuperacionConfirmada" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_validar_recuperacion_confirmada();

CREATE OR REPLACE FUNCTION public.fiado_865_recuperacion_completa() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public."FiadoRecuperacionReporte" r JOIN public."FiadoCargoHistorico" c ON c.id=r."cargoId"
 JOIN public."DeudaTrabajador" d ON d.id=c."deudaId" JOIN public."AbonoDeuda" a ON a.id=NEW."abonoId"
 WHERE r.id=NEW."reporteId" AND a."deudaId"=d.id AND a.monto=NEW.monto AND a.metodo=r.metodo AND a."registradoPorId"=NEW."actorId"
 AND a.fecha=NEW."confirmadoAt" AND d."montoOriginal"=c.monto
 AND d."montoPendiente"=c.monto-COALESCE((SELECT sum(f.monto) FROM public."FiadoRecuperacionConfirmada" f
   JOIN public."FiadoRecuperacionReporte" x ON x.id=f."reporteId" WHERE x."cargoId"=c.id),0)-COALESCE((SELECT sum(l.monto) FROM public."FiadoDeduccionCargo" l WHERE l."cargoId"=c.id),0)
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

CREATE OR REPLACE FUNCTION public.fiado_865_deduccion_inmutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN RAISE EXCEPTION 'DEDUCCION_865_INMUTABLE' USING ERRCODE='P0001'; END $$;
DROP TRIGGER IF EXISTS trg_865_deduccion_pago_inmutable ON public."FiadoDeduccionPago";
CREATE TRIGGER trg_865_deduccion_pago_inmutable BEFORE UPDATE OR DELETE ON public."FiadoDeduccionPago" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_deduccion_inmutable();
DROP TRIGGER IF EXISTS trg_865_deduccion_cargo_inmutable ON public."FiadoDeduccionCargo";
CREATE TRIGGER trg_865_deduccion_cargo_inmutable BEFORE UPDATE OR DELETE ON public."FiadoDeduccionCargo" FOR EACH ROW EXECUTE FUNCTION public.fiado_865_deduccion_inmutable();
DO $$ DECLARE t text; r text; BEGIN
 FOREACH t IN ARRAY ARRAY['FiadoDeduccionPago','FiadoDeduccionCargo'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',t);
  FOREACH r IN ARRAY ARRAY['anon','authenticated','app_read','app_write'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',t,r); END IF;
  END LOOP;
  -- Sin permisos de escritura mientras no se complete el protocolo de pago.
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_read') THEN
   EXECUTE format('GRANT SELECT ON TABLE public.%I TO app_read',t);
   EXECUTE format('DROP POLICY IF EXISTS deduccion_865_lectura ON public.%I',t);
   EXECUTE format('CREATE POLICY deduccion_865_lectura ON public.%I FOR SELECT TO app_read USING(true)',t);
  END IF;
 END LOOP;
END $$;
COMMIT;
