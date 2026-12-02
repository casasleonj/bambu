-- #865 F2c: guarda en la base para pedidos ya trasladados a un trabajador. Aditiva e idempotente.
-- Un pedido con "totalTrasladado" > 0 ya no es deuda del cliente: su dinero (total, pagado, saldo,
-- trasladado) y su anulación quedan congelados. Cualquier escritura posterior (pagar-fiado, abonos,
-- correcciones, anulación) falla con un error reconocible en lugar de romper la contabilidad.
-- Hoy el traslado está bloqueado (chk_*_inactivo_865), así que la guarda no cambia ningún caso real.
BEGIN;

CREATE OR REPLACE FUNCTION public.fn_pedido_trasladado_inmutable_865() RETURNS trigger AS $$
BEGIN
  IF OLD."totalTrasladado" > 0 AND (
       NEW.total IS DISTINCT FROM OLD.total
    OR NEW."totalPagado" IS DISTINCT FROM OLD."totalPagado"
    OR NEW.saldo IS DISTINCT FROM OLD.saldo
    OR NEW."totalTrasladado" IS DISTINCT FROM OLD."totalTrasladado"
    OR (NEW.estado::text IN ('ANULADO', 'CANCELADO') AND OLD.estado::text NOT IN ('ANULADO', 'CANCELADO'))
  ) THEN
    RAISE EXCEPTION 'PEDIDO_TRASLADADO: el pedido % ya fue trasladado a un trabajador y no admite cambios de dinero ni anulación', OLD.id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_pedido_trasladado_inmutable_865 ON public."Pedido";
CREATE TRIGGER trg_pedido_trasladado_inmutable_865
  BEFORE UPDATE ON public."Pedido"
  FOR EACH ROW EXECUTE FUNCTION public.fn_pedido_trasladado_inmutable_865();

COMMIT;
