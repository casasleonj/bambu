-- #865 B3. La conciliación es un hecho neutro y append-only: no se puede
-- corregir, mover ni reconocer otra vez un recibo ya consumido por R1/R2.
-- Se habilita antes del endpoint; no toca datos históricos ni casos sin evento.
BEGIN;

CREATE OR REPLACE FUNCTION public.fiado_865_pago_consumido(pago_id text)
RETURNS boolean LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT 1 FROM public."FiadoConciliacion" c
    WHERE c."pagoR1Id" = pago_id OR c."pagoR2Id" = pago_id)
$$;

CREATE OR REPLACE FUNCTION public.fiado_865_factura_consumida(factura_id text)
RETURNS boolean LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT 1 FROM public."FiadoConciliacion" c
    WHERE c."facturaOrigenId" = factura_id OR c."facturaDestinoId" = factura_id)
$$;

CREATE OR REPLACE FUNCTION public.fiado_865_pedido_consumido(pedido_id text)
RETURNS boolean LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT 1 FROM public."Factura" f WHERE f."pedidoId" = pedido_id
    AND public.fiado_865_factura_consumida(f.id))
$$;

CREATE OR REPLACE FUNCTION public.fiado_865_proteger_pago() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF (
       NEW."pedidoId" IS DISTINCT FROM OLD."pedidoId"
    OR NEW.monto IS DISTINCT FROM OLD.monto
    OR NEW.metodo IS DISTINCT FROM OLD.metodo
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
    OR NEW."ocurridoAt" IS DISTINCT FROM OLD."ocurridoAt"
    OR NEW."regularizacionId" IS DISTINCT FROM OLD."regularizacionId"
    OR NEW."recibidoPorId" IS DISTINCT FROM OLD."recibidoPorId"
    OR NEW.confirmacion IS DISTINCT FROM OLD.confirmacion
    OR NEW."confirmadoPorId" IS DISTINCT FROM OLD."confirmadoPorId"
    OR NEW."confirmadoAt" IS DISTINCT FROM OLD."confirmadoAt"
    OR NEW."offlineId" IS DISTINCT FROM OLD."offlineId"
    OR NEW."embarqueId" IS DISTINCT FROM OLD."embarqueId"
  ) AND public.fiado_865_pago_consumido(OLD.id) THEN
    RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: recibo ya reconocido o reaplicado' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_fiado_865_proteger_pago ON public."Pago";
CREATE TRIGGER trg_fiado_865_proteger_pago BEFORE UPDATE ON public."Pago"
FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_pago();

CREATE OR REPLACE FUNCTION public.fiado_865_proteger_correccion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE pago_ancla text;
BEGIN
  pago_ancla := NEW."pagoId";
  IF TG_TABLE_NAME = 'CorreccionAbono' AND pago_ancla IS NULL THEN
    SELECT a."pagoOrigenId" INTO pago_ancla FROM public."Abono" a WHERE a.id=NEW."abonoId";
  END IF;
  IF public.fiado_865_pago_consumido(pago_ancla) THEN
    RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: corregir el recibo por una reversión ordinaria duplicaría los efectos' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_fiado_865_proteger_correccion ON public."CorreccionAbono";
CREATE TRIGGER trg_fiado_865_proteger_correccion BEFORE INSERT ON public."CorreccionAbono"
FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_correccion();
DROP TRIGGER IF EXISTS trg_fiado_865_proteger_fecha ON public."PagoFechaCorreccion";
CREATE TRIGGER trg_fiado_865_proteger_fecha BEFORE INSERT ON public."PagoFechaCorreccion"
FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_correccion();

CREATE OR REPLACE FUNCTION public.fiado_865_proteger_espejo() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF public.fiado_865_pago_consumido(NEW."pagoOrigenId") THEN
      RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: no crear un espejo nuevo de un recibo consumido' USING ERRCODE='P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF public.fiado_865_pago_consumido(OLD."pagoOrigenId") THEN
      RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: no borrar el espejo histórico' USING ERRCODE='P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF (
       NEW."pagoOrigenId" IS DISTINCT FROM OLD."pagoOrigenId"
    OR NEW."facturaId" IS DISTINCT FROM OLD."facturaId"
    OR NEW."pedidoId" IS DISTINCT FROM OLD."pedidoId"
    OR NEW.monto IS DISTINCT FROM OLD.monto
    OR NEW."metodoPago" IS DISTINCT FROM OLD."metodoPago"
    OR NEW.fecha IS DISTINCT FROM OLD.fecha
    OR NEW."origenCobro" IS DISTINCT FROM OLD."origenCobro"
  ) AND (public.fiado_865_pago_consumido(OLD."pagoOrigenId") OR public.fiado_865_pago_consumido(NEW."pagoOrigenId")) THEN
    RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: espejo histórico consumido' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_fiado_865_proteger_espejo ON public."Abono";
CREATE TRIGGER trg_fiado_865_proteger_espejo BEFORE INSERT OR UPDATE OR DELETE ON public."Abono"
FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_espejo();

-- No congelar todo el agregado: el escritor R1/R2 y cobros/correcciones
-- legítimos de OTROS recibos pueden cambiar saldo y pagado.
-- Solo se bloquea invalidar o transformar el pedido/factura conciliada
-- por un flujo que no conoce la reasignación neutra.
CREATE OR REPLACE FUNCTION public.fiado_865_proteger_pedido() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF (
       NEW.total IS DISTINCT FROM OLD.total
    OR NEW."totalTrasladado" IS DISTINCT FROM OLD."totalTrasladado"
    OR (NEW.estado::text IN ('ANULADO','CANCELADO') AND NEW.estado IS DISTINCT FROM OLD.estado)
    OR NEW."estadoEntrega" IS DISTINCT FROM OLD."estadoEntrega"
    OR NEW."negocioId" IS DISTINCT FROM OLD."negocioId"
  ) AND public.fiado_865_pedido_consumido(OLD.id) THEN
    RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: el pedido requiere tratamiento explícito de su conciliación' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_fiado_865_proteger_pedido ON public."Pedido";
CREATE TRIGGER trg_fiado_865_proteger_pedido BEFORE UPDATE ON public."Pedido"
FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_pedido();

CREATE OR REPLACE FUNCTION public.fiado_865_proteger_factura() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF (
       NEW.total IS DISTINCT FROM OLD.total
    OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
    OR NEW."pedidoId" IS DISTINCT FROM OLD."pedidoId"
    OR NEW."negocioId" IS DISTINCT FROM OLD."negocioId"
    OR (NEW.estado::text='ANULADA' AND NEW.estado IS DISTINCT FROM OLD.estado)
  ) AND public.fiado_865_factura_consumida(OLD.id) THEN
    RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: la factura requiere tratamiento explícito de su conciliación' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_fiado_865_proteger_factura ON public."Factura";
CREATE TRIGGER trg_fiado_865_proteger_factura BEFORE UPDATE ON public."Factura"
FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_factura();
CREATE OR REPLACE FUNCTION public.fiado_865_proteger_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF public.fiado_865_pedido_consumido(NEW."pedidoId") THEN
      RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: no añadir productos a un pedido conciliado' USING ERRCODE='P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' THEN
    IF public.fiado_865_pedido_consumido(OLD."pedidoId") THEN
      RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: no borrar productos de un pedido conciliado' USING ERRCODE='P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF (
       NEW."pedidoId" IS DISTINCT FROM OLD."pedidoId"
    OR NEW.producto IS DISTINCT FROM OLD.producto
    OR NEW."cantPedido" IS DISTINCT FROM OLD."cantPedido"
    OR NEW."cantEntrega" IS DISTINCT FROM OLD."cantEntrega"
    OR NEW."cantRegaloPedido" IS DISTINCT FROM OLD."cantRegaloPedido"
    OR NEW."cantRegaloEntrega" IS DISTINCT FROM OLD."cantRegaloEntrega"
    OR NEW.precio IS DISTINCT FROM OLD.precio
    OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
  ) AND (public.fiado_865_pedido_consumido(OLD."pedidoId") OR public.fiado_865_pedido_consumido(NEW."pedidoId")) THEN
    RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: no corregir cantidades o precios de forma ordinaria' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_fiado_865_proteger_item ON public."PedidoItem";
CREATE TRIGGER trg_fiado_865_proteger_item BEFORE INSERT OR UPDATE OR DELETE ON public."PedidoItem"
FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_item();

-- El reconocimiento histórico nunca se vuelve a entregar como efectivo.
-- R2 conserva su constancia original de ingreso por la guarda #1222 ya
-- vigente en ítem y encabezado (UPDATE/DELETE). Los casos históricos no
-- pueden resolverse por otra vía hasta la fase dedicada de responsabilidad.
-- Funciones de trigger con autoridad del propietario controlado de la
-- migración, sin privilegio de ejecución pública y búsqueda fija.
CREATE OR REPLACE FUNCTION public.fiado_865_proteger_entrega_encargado_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ancla text;
BEGIN
  SELECT COALESCE(NEW."pagoId", a."pagoOrigenId") INTO ancla
    FROM (SELECT 1) t LEFT JOIN public."Abono" a ON a.id=NEW."abonoId";
  IF public.fiado_865_pago_consumido(ancla) OR EXISTS (
    SELECT 1 FROM public."Pago" g JOIN public."Regularizacion" r ON r.id=g."regularizacionId"
      WHERE g.id=ancla AND r.lote LIKE 'conciliacion865:%'
  ) THEN
    RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: no registrar otra entrega del recibo conciliado' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_entrega_encargado_item() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_fiado_865_proteger_entrega_encargado_item ON public."EntregaEncargadoItem";
CREATE TRIGGER trg_fiado_865_proteger_entrega_encargado_item BEFORE INSERT ON public."EntregaEncargadoItem"
FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_entrega_encargado_item();

CREATE OR REPLACE FUNCTION public.fiado_865_proteger_caso_historico() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public."FiadoConciliacion" c WHERE c."casoId"=OLD.id) THEN
    IF TG_OP='DELETE' THEN
      RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: caso histórico pendiente de resolución dedicada' USING ERRCODE='P0001';
    END IF;
    IF NEW.estado IS DISTINCT FROM OLD.estado
      OR NEW.tipo IS DISTINCT FROM OLD.tipo
      OR NEW."montoEstimado" IS DISTINCT FROM OLD."montoEstimado"
      OR NEW."trabajadorId" IS DISTINCT FROM OLD."trabajadorId"
      OR NEW."pedidoId" IS DISTINCT FROM OLD."pedidoId"
      OR NEW."embarqueId" IS DISTINCT FROM OLD."embarqueId"
      OR NEW."autorizadoPorId" IS DISTINCT FROM OLD."autorizadoPorId"
      OR NEW."resueltoPorId" IS DISTINCT FROM OLD."resueltoPorId"
      OR NEW."resueltoAt" IS DISTINCT FROM OLD."resueltoAt"
      OR NEW."hechoEconomicoId" IS DISTINCT FROM OLD."hechoEconomicoId"
      OR NEW."hechoEconomicoTipo" IS DISTINCT FROM OLD."hechoEconomicoTipo"
    THEN
      RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: caso histórico pendiente de resolución dedicada' USING ERRCODE='P0001';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_caso_historico() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_fiado_865_proteger_caso_historico ON public."ResponsibilityCase";
CREATE TRIGGER trg_fiado_865_proteger_caso_historico BEFORE UPDATE OR DELETE ON public."ResponsibilityCase"
FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_caso_historico();

REVOKE ALL ON FUNCTION public.fiado_865_pago_consumido(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fiado_865_factura_consumida(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fiado_865_pedido_consumido(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_pago() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_correccion() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_espejo() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_pedido() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_factura() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_item() FROM PUBLIC;

-- #759 registra ClienteUnificacion DESPUÉS de mover todas las referencias,
-- dentro de la misma transacción. Una restricción inmediata rompería ese
-- flujo legítimo. Comprobar al commit el vínculo aprobado y las identidades
-- finales sin tocar el hecho histórico ni impedir la unificación ya existente.
CREATE OR REPLACE FUNCTION public.fiado_865_proteger_titular() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE consumido boolean := false; consistente boolean := false;
BEGIN
  IF TG_TABLE_NAME='Pedido' THEN
    consumido := public.fiado_865_pedido_consumido(OLD.id);
    SELECT EXISTS (SELECT 1 FROM public."Pedido" p JOIN public."Factura" f ON f."pedidoId"=p.id
      WHERE p.id=OLD.id AND p."clienteId"=f."clienteId" AND p."negocioId" IS NOT DISTINCT FROM f."negocioId") INTO consistente;
  ELSIF TG_TABLE_NAME='Factura' THEN
    consumido := public.fiado_865_factura_consumida(OLD.id);
    SELECT EXISTS (SELECT 1 FROM public."Factura" f JOIN public."Pedido" p ON p.id=f."pedidoId"
      WHERE f.id=OLD.id AND p."clienteId"=f."clienteId" AND p."negocioId" IS NOT DISTINCT FROM f."negocioId") INTO consistente;
  ELSIF TG_TABLE_NAME='ResponsibilityCase' THEN
    SELECT EXISTS(SELECT 1 FROM public."FiadoConciliacion" e WHERE e."casoId"=OLD.id) INTO consumido;
    SELECT EXISTS(SELECT 1 FROM public."ResponsibilityCase" r JOIN public."Pedido" p ON p.id=r."pedidoId"
      WHERE r.id=OLD.id AND p."clienteId"=r."clienteId") INTO consistente;
  ELSIF TG_TABLE_NAME='Abono' THEN
    consumido := COALESCE(public.fiado_865_pago_consumido(OLD."pagoOrigenId"),false);
    SELECT EXISTS(SELECT 1 FROM public."Abono" a JOIN public."Factura" f ON f.id=a."facturaId"
      WHERE a.id=OLD.id AND f."clienteId"=a."clienteId") INTO consistente;
  END IF;
  IF consumido AND (NOT consistente OR NOT EXISTS (SELECT 1 FROM public."ClienteUnificacion" u
    JOIN public."Cliente" o ON o.id=u."origenId" AND NOT o.activo
    JOIN public."Cliente" d ON d.id=u."destinoId" AND d.activo
    WHERE u."origenId"=OLD."clienteId" AND u."destinoId"=NEW."clienteId")) THEN
    RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: cambio de titular sin unificación acreditada' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.fiado_865_proteger_titular() FROM PUBLIC;
DO $$ DECLARE tabla text;
BEGIN
  FOREACH tabla IN ARRAY ARRAY['Pedido','Factura','ResponsibilityCase','Abono'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_fiado_865_proteger_titular ON public.%I',tabla);
    EXECUTE format('CREATE CONSTRAINT TRIGGER trg_fiado_865_proteger_titular AFTER UPDATE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD."clienteId" IS DISTINCT FROM NEW."clienteId") EXECUTE FUNCTION public.fiado_865_proteger_titular()',tabla);
  END LOOP;
END $$;
COMMIT;
