-- #865: Historial.datos es texto y admite auditorías históricas no JSON.
-- Un plan de PostgreSQL puede evaluar un cast antes del filtro por id.
-- No se reescribe evidencia antigua ni se relaja el nexo: NULL nunca
-- satisface ninguno de los predicados positivos de auditoría.
-- El único efecto adicional es interpretar JSONB, sin lectura/escritura de tablas.
CREATE OR REPLACE FUNCTION public.fiado_865_datos_auditoria_json(text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  RETURN $1::jsonb;
EXCEPTION WHEN data_exception OR program_limit_exceeded THEN
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_datos_auditoria_json(text) FROM PUBLIC;

-- Las funciones SECURITY DEFINER conservan sus propietarios al reemplazarse.
-- Antes de instalarlas, impedir que un rol migrador distinto deje el helper
-- inaccesible al propietario efectivo. No ampliar privilegios automáticamente.
DO $gate$
DECLARE n integer; n_acceso integer;
BEGIN
 SELECT count(*),count(*) FILTER (WHERE pg_catalog.has_function_privilege(
   p.proowner,'public.fiado_865_datos_auditoria_json(text)'::regprocedure,'EXECUTE'))
 INTO n,n_acceso
 FROM pg_catalog.pg_proc p
 JOIN pg_catalog.pg_namespace ns ON ns.oid=p.pronamespace
 WHERE ns.nspname='public' AND p.prosecdef AND p.proname IN (
   'fiado_865_validar_cargo_historico','fiado_865_proteger_deuda_historica',
   'fiado_865_reporte_recuperacion_completo','fiado_865_validar_recuperacion_confirmada',
   'fiado_865_recuperacion_completa','fiado_865_exigir_deduccion_completa',
   'fiado_865_reversion_reporte_completo','fiado_865_reversion_fuentes_qa',
   'fiado_865_reversion_confirmada_completa'
 );
 IF n<>9 OR n_acceso<>9 THEN
   RAISE EXCEPTION 'FIADO_865_HELPER_OWNER_INCOMPATIBLE' USING ERRCODE='P0001';
 END IF;
END $gate$;

-- Misma definición vigente de 20261229_fiado_cargo_historico_865_additive; sólo reemplaza casts de auditoría.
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
       AND public.fiado_865_datos_auditoria_json(h.datos)->>'operacion'='CONCILIACION_FIADO_865' AND public.fiado_865_datos_auditoria_json(h.datos)->>'conciliacionId'=c.id
       AND public.fiado_865_datos_auditoria_json(h.datos)->>'casoId'=r.id AND public.fiado_865_datos_auditoria_json(h.datos)->>'pagoR1Id'=c."pagoR1Id"
       AND public.fiado_865_datos_auditoria_json(h.datos)->>'pagoR2Id'=c."pagoR2Id" AND public.fiado_865_datos_auditoria_json(h.datos)->>'autorizadoPorId'=c."autorizadoPorId"
       AND public.fiado_865_datos_auditoria_json(h.datos)->>'autorizacionRef'=c."autorizacionRef" AND public.fiado_865_datos_auditoria_json(h.datos)->>'version'=c."previewVersion"
       AND public.fiado_865_datos_auditoria_json(h.datos)->'ingresoNuevoCentavos'='0'::jsonb)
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

-- Misma definición vigente de 20261230_fiado_recuperacion_c2b_865_reversion_additive; sólo reemplaza casts de auditoría.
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
          AND public.fiado_865_datos_auditoria_json(h.datos)->>'operacion'='CONFIRMACION_REVERSION_FIADO_865' AND public.fiado_865_datos_auditoria_json(h.datos)->>'fuenteContableKey'=f."fuenteContableKey"))));
  END IF;
  IF NOT COALESCE(permitido,false) THEN RAISE EXCEPTION 'CARGO_HISTORICO_865_RECUPERACION_BLOQUEADA' USING ERRCODE='P0001'; END IF;
 END IF;
 IF TG_TABLE_NAME<>'DeudaTrabajador' AND TG_OP='UPDATE' THEN
  IF EXISTS(SELECT 1 FROM public."FiadoCargoHistorico" e WHERE e."deudaId"=NEW."deudaId")
  THEN RAISE EXCEPTION 'CARGO_HISTORICO_865_RECUPERACION_BLOQUEADA' USING ERRCODE='P0001'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;

-- Misma definición vigente de 20261230_fiado_recuperacion_c2a_865_additive; sólo reemplaza casts de auditoría.
CREATE OR REPLACE FUNCTION public.fiado_865_reporte_recuperacion_completo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id='reporte-recuperacion865:'||NEW."requestKey"
   AND h.entidad='FiadoRecuperacionReporte' AND h."registroId"=NEW.id AND h."usuarioId"=NEW."actorId" AND h.accion='CREATE'
   AND public.fiado_865_datos_auditoria_json(h.datos)->>'operacion'='REPORTE_RECUPERACION_FIADO_865' AND public.fiado_865_datos_auditoria_json(h.datos)->>'fuenteKey'=NEW."fuenteKey")
 THEN RAISE EXCEPTION 'RECUPERACION_865_REPORTE_INCOMPLETO' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;

-- Misma definición vigente de 20261230_fiado_recuperacion_c2b_865_deduccion_additive; sólo reemplaza casts de auditoría.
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
   AND h.entidad='FiadoRecuperacionReporte' AND h.accion='CREATE' AND public.fiado_865_datos_auditoria_json(h.datos)->>'operacion'='REPORTE_RECUPERACION_FIADO_865' AND public.fiado_865_datos_auditoria_json(h.datos)->>'fuenteKey'=r."fuenteKey")
 AND NOT EXISTS(SELECT 1 FROM public."DeduccionDeuda" dd WHERE dd."deudaId"=d.id AND NOT EXISTS(SELECT 1 FROM public."FiadoDeduccionCargo" l WHERE l."deduccionId"=dd.id AND l."cargoId"=c.id AND l.monto=dd.monto))
 AND NOT EXISTS(SELECT 1 FROM public."AbonoDeuda" WHERE id=NEW."abonoId"))
 THEN RAISE EXCEPTION 'RECUPERACION_865_NEXO_INVALIDO' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;

-- Misma definición vigente de 20261230_fiado_recuperacion_c2b_865_reversion_additive; sólo reemplaza casts de auditoría.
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
   AND public.fiado_865_datos_auditoria_json(h.datos)->>'operacion'='RECUPERACION_FIADO_865' AND public.fiado_865_datos_auditoria_json(h.datos)->>'confirmacionId'=NEW.id))
 THEN RAISE EXCEPTION 'RECUPERACION_865_INCOMPLETA' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;

-- Misma definición vigente de 20261230_fiado_recuperacion_c2b_865_reversion_additive; sólo reemplaza casts de auditoría.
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
   AND public.fiado_865_datos_auditoria_json(h.datos)->>'operacion'='DEDUCCION_FIADO_865' AND public.fiado_865_datos_auditoria_json(h.datos)->>'fuenteKey'=p."fuenteKey")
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

-- Misma definición vigente de 20261230_fiado_recuperacion_c2b_865_reversion_additive; sólo reemplaza casts de auditoría.
CREATE OR REPLACE FUNCTION public.fiado_865_reversion_reporte_completo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id='reporte-reversion865:'||NEW."requestKey"
 AND h.entidad='FiadoReversionReporte' AND h."registroId"=NEW.id AND h."usuarioId"=NEW."actorId" AND h.accion='CREATE'
 AND public.fiado_865_datos_auditoria_json(h.datos)->>'operacion'='REPORTE_REVERSION_FIADO_865' AND public.fiado_865_datos_auditoria_json(h.datos)->>'fuenteKey'=NEW."fuenteKey")
 THEN RAISE EXCEPTION 'REVERSION_865_REPORTE_INCOMPLETO' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;

-- Misma definición vigente de 20261230_fiado_recuperacion_c2b_865_reversion_additive; sólo reemplaza casts de auditoría.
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
  AND public.fiado_865_datos_auditoria_json(h.datos) @> jsonb_build_object('operacion','QA865_REVERSION_AUTORIZADA','reporteId',r.id,'cargoId',r."cargoId",
    'montoCentavos',f.monto*100,'tipoCorreccion',r."tipoCorreccion",'fuenteContableId',f."fuenteContableId"))
 AND EXISTS(SELECT 1 FROM public."Historial" h WHERE h.id=f."fuenteContableId" AND h.entidad='FiadoReversionFuenteContableQA'
  AND h."registroId"=r.id AND h."usuarioId"=f."autorizadoPorId" AND h.accion='CREATE' AND h.fecha<=f."confirmadoAt"
  AND public.fiado_865_datos_auditoria_json(h.datos) @> jsonb_build_object('operacion','QA865_REVERSION_CONTABLE','reporteId',r.id,'cargoId',r."cargoId",
   'montoCentavos',f.monto*100,'tipoCorreccion',r."tipoCorreccion",'soporteSha256',f."soporteContableSha256",
   'autorizacionRef',f."autorizacionRef",'fuenteContableKey',f."fuenteContableKey",'fechaContable',to_char(f."fechaContable",'YYYY-MM-DD')));
EXCEPTION WHEN invalid_text_representation THEN RETURN false;
END $$;

-- Misma definición vigente de 20261230_fiado_recuperacion_c2b_865_reversion_additive; sólo reemplaza casts de auditoría.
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
   AND public.fiado_865_datos_auditoria_json(h.datos) @> jsonb_build_object('operacion','CONFIRMACION_REVERSION_FIADO_865','fuenteContableKey',NEW."fuenteContableKey",
    'montoCentavos',NEW.monto*100,'reporteId',r.id,'autorizacionRef',NEW."autorizacionRef"))
 THEN RAISE EXCEPTION 'REVERSION_865_CONFIRMACION_INCOMPLETA' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
