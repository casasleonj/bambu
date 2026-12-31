-- #1392: reserva operativa distinta de la obligación comercial.
-- No se modifica stock, cantidades, entregas ni cobros históricos.
ALTER TABLE public."Pedido" ADD COLUMN IF NOT EXISTS "reservaParcialEmbarque" jsonb;
-- Una reserva solo existe mientras se conserva la misma misión. Los
-- flujos previos que liberan/reasignan un pedido no deben arrastrar su límite.
CREATE OR REPLACE FUNCTION public.pedido_liberar_reserva_1392() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD."embarqueId" IS DISTINCT FROM NEW."embarqueId"
    AND NEW."reservaParcialEmbarque" IS NOT DISTINCT FROM OLD."reservaParcialEmbarque"
 THEN NEW."reservaParcialEmbarque":=NULL; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_pedido_liberar_reserva_1392 ON public."Pedido";
CREATE TRIGGER trg_pedido_liberar_reserva_1392 BEFORE UPDATE OF "embarqueId" ON public."Pedido"
 FOR EACH ROW EXECUTE FUNCTION public.pedido_liberar_reserva_1392();
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='chk_pedido_reserva_parcial_embarque_1392' AND conrelid='public."Pedido"'::regclass) THEN
 ALTER TABLE public."Pedido" ADD CONSTRAINT chk_pedido_reserva_parcial_embarque_1392 CHECK (
   "reservaParcialEmbarque" IS NULL OR (
    "embarqueId" IS NOT NULL AND COALESCE(jsonb_typeof("reservaParcialEmbarque")='object'
      AND "reservaParcialEmbarque"->>'version'='1'
      AND "reservaParcialEmbarque"->>'embarqueId'="embarqueId"
      AND jsonb_typeof("reservaParcialEmbarque"->'lineas')='array',false)
   )
 ) NOT VALID;
 END IF;
END $$;
