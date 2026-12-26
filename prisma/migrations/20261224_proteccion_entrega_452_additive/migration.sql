-- #452: protección independiente de cartera, prioridad y límite por misión.
ALTER TABLE "Cliente" ADD COLUMN IF NOT EXISTS "protegerEntregaRuta" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "Negocio" ADD COLUMN IF NOT EXISTS "protegerEntregaRuta" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "Pedido" ADD COLUMN IF NOT EXISTS "recuperacionEscasezAt" TIMESTAMPTZ;
ALTER TABLE "Pedido" ADD COLUMN IF NOT EXISTS "huellaVentaRuta" TEXT;
ALTER TABLE "Embarque" ADD COLUMN IF NOT EXISTS "escasezClienteId" TEXT;
ALTER TABLE "Embarque" ADD COLUMN IF NOT EXISTS "escasezNegocioId" TEXT;

-- El cupo no se libera al recuperar el pedido, ni al recibir otra recarga.
-- La identidad queda como evidencia histórica, no una FK que se reescriba.
CREATE OR REPLACE FUNCTION public.proteger_afectado_escasez_452()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD."escasezClienteId" IS NOT NULL AND (
    NEW."escasezClienteId" IS DISTINCT FROM OLD."escasezClienteId"
    OR NEW."escasezNegocioId" IS DISTINCT FROM OLD."escasezNegocioId"
  ) THEN
    RAISE EXCEPTION 'ESCASEZ_AFECTADO_INMUTABLE_452';
  END IF;
  IF NEW."escasezClienteId" IS NULL AND NEW."escasezNegocioId" IS NOT NULL THEN
    RAISE EXCEPTION 'ESCASEZ_DESTINO_SIN_TITULAR_452';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS "trg_proteger_afectado_escasez_452" ON "Embarque";
CREATE TRIGGER "trg_proteger_afectado_escasez_452"
BEFORE UPDATE OF "escasezClienteId", "escasezNegocioId" ON "Embarque"
FOR EACH ROW EXECUTE FUNCTION public.proteger_afectado_escasez_452();
