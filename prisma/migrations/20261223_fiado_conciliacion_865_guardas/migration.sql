-- #865 B3. La conciliación es un hecho neutro y append-only: no se puede
-- corregir, mover ni reconocer otra vez un recibo ya consumido por R1/R2.
-- Se habilita antes del endpoint; no toca datos históricos ni casos sin evento.
BEGIN;

CREATE OR REPLACE FUNCTION public.fiado_865_pago_consumido(pago_id text)
RETURNS boolean LANGUAGE sql STABLE STRICT SET search_path=public,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public."FiadoConciliacion" c
    WHERE c."pagoR1Id" = pago_id OR c."pagoR2Id" = pago_id)
$$;

CREATE OR REPLACE FUNCTION public.fiado_865_factura_consumida(factura_id text)
RETURNS boolean LANGUAGE sql STABLE STRICT SET search_path=public,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public."FiadoConciliacion" c
    WHERE c."facturaOrigenId" = factura_id OR c."facturaDestinoId" = factura_id)
$$;

CREATE OR REPLACE FUNCTION public.fiado_865_pedido_consumido(pedido_id text)
RETURNS boolean LANGUAGE sql STABLE STRICT SET search_path=public,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public."Factura" f WHERE f."pedidoId" = pedido_id
    AND public.fiado_865_factura_consumida(f.id))
$$;

CREATE OR REPLACE FUNCTION public.fiado_865_proteger_pago() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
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
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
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
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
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
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF (
       NEW.total IS DISTINCT FROM OLD.total
    OR NEW."totalTrasladado" IS DISTINCT FROM OLD."totalTrasladado"
    OR (NEW.estado::text IN ('ANULADO','CANCELADO') AND NEW.estado IS DISTINCT FROM OLD.estado)
    OR (NEW."estadoEntrega"::text IN ('ANULADO','CANCELADO') AND NEW."estadoEntrega" IS DISTINCT FROM OLD."estadoEntrega")
  ) AND public.fiado_865_pedido_consumido(OLD.id) THEN
    RAISE EXCEPTION 'CONCILIACION_865_PROTEGIDA: el pedido requiere tratamiento explícito de su conciliación' USING ERRCODE='P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_fiado_865_proteger_pedido ON public."Pedido";
CREATE TRIGGER trg_fiado_865_proteger_pedido BEFORE UPDATE ON public."Pedido"
FOR EACH ROW EXECUTE FUNCTION public.fiado_865_proteger_pedido();

CREATE OR REPLACE FUNCTION public.fiado_865_proteger_factura() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF (
       NEW.total IS DISTINCT FROM OLD.total
    OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
    OR NEW."pedidoId" IS DISTINCT FROM OLD."pedidoId"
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
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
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
COMMIT;
