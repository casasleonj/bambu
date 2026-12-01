-- #1060 F4a: un caso de responsabilidad puede referirse a un pedido concreto.
-- Aditiva e idempotente: columna nullable, FK ON DELETE SET NULL, índice único (tipo, pedidoId) e índice de consulta.
-- Los `null` no chocan en el índice único, así que los casos existentes (sin pedido) no cambian.
ALTER TABLE public."ResponsibilityCase" ADD COLUMN IF NOT EXISTS "pedidoId" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ResponsibilityCase_pedidoId_fkey') THEN
    ALTER TABLE public."ResponsibilityCase"
      ADD CONSTRAINT "ResponsibilityCase_pedidoId_fkey" FOREIGN KEY ("pedidoId") REFERENCES public."Pedido"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "ResponsibilityCase_tipo_pedidoId_key" ON public."ResponsibilityCase"("tipo", "pedidoId");
CREATE INDEX IF NOT EXISTS "ResponsibilityCase_pedidoId_idx" ON public."ResponsibilityCase"("pedidoId");
