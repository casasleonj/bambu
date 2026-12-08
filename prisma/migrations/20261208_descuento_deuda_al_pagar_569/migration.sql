-- #569: descuento de deudas del trabajador al pagar la comisión diaria. Aditiva e idempotente:
-- no cambia importes ni saldos existentes (descuentoDeuda = 0, plazoDias = NULL en todo lo previo).
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  ALTER TABLE public."DeudaTrabajador" ADD COLUMN IF NOT EXISTS "plazoDias" INTEGER;
  ALTER TABLE public."PagoComisionRepartidor" ADD COLUMN IF NOT EXISTS "descuentoDeuda" DECIMAL(10,2) NOT NULL DEFAULT 0;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DeudaTrabajador_plazoDias_check') THEN
    ALTER TABLE public."DeudaTrabajador" ADD CONSTRAINT "DeudaTrabajador_plazoDias_check" CHECK ("plazoDias" IS NULL OR "plazoDias" >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PagoComisionRepartidor_descuentoDeuda_check') THEN
    ALTER TABLE public."PagoComisionRepartidor" ADD CONSTRAINT "PagoComisionRepartidor_descuentoDeuda_check" CHECK ("descuentoDeuda" >= 0 AND "descuentoDeuda" <= "monto");
  END IF;

  -- Una deducción nace de una nómina O de un pago de comisión, nunca de ambos.
  ALTER TABLE public."DeduccionDeuda" ALTER COLUMN "nominaId" DROP NOT NULL;
  ALTER TABLE public."DeduccionDeuda" ADD COLUMN IF NOT EXISTS "pagoComisionId" TEXT;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DeduccionDeuda_pagoComisionId_fkey') THEN
    ALTER TABLE public."DeduccionDeuda" ADD CONSTRAINT "DeduccionDeuda_pagoComisionId_fkey"
      FOREIGN KEY ("pagoComisionId") REFERENCES public."PagoComisionRepartidor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DeduccionDeuda_origen_check') THEN
    ALTER TABLE public."DeduccionDeuda" ADD CONSTRAINT "DeduccionDeuda_origen_check" CHECK (num_nonnulls("nominaId", "pagoComisionId") = 1);
  END IF;
  CREATE UNIQUE INDEX IF NOT EXISTS "DeduccionDeuda_pagoComisionId_deudaId_key" ON public."DeduccionDeuda"("pagoComisionId", "deudaId");
  CREATE INDEX IF NOT EXISTS "DeduccionDeuda_pagoComisionId_idx" ON public."DeduccionDeuda"("pagoComisionId");

  CREATE TABLE IF NOT EXISTS public."AutorizacionDescuentoDeuda" (
    "id" TEXT NOT NULL,
    "trabajadorId" TEXT NOT NULL,
    "porcentaje" INTEGER NOT NULL,
    "referencia" TEXT NOT NULL,
    "registradaPorId" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revocadaAt" TIMESTAMPTZ,
    "revocadaPorId" TEXT,
    CONSTRAINT "AutorizacionDescuentoDeuda_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AutorizacionDescuentoDeuda_porcentaje_check" CHECK ("porcentaje" IN (30, 40, 50)),
    CONSTRAINT "AutorizacionDescuentoDeuda_referencia_check" CHECK (length(btrim("referencia")) >= 5),
    CONSTRAINT "AutorizacionDescuentoDeuda_trabajadorId_fkey" FOREIGN KEY ("trabajadorId") REFERENCES public."Trabajador"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "AutorizacionDescuentoDeuda_registradaPorId_fkey" FOREIGN KEY ("registradaPorId") REFERENCES public."User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "AutorizacionDescuentoDeuda_revocadaPorId_fkey" FOREIGN KEY ("revocadaPorId") REFERENCES public."User"("id") ON DELETE SET NULL ON UPDATE CASCADE
  );
  CREATE INDEX IF NOT EXISTS "AutorizacionDescuentoDeuda_trabajadorId_revocadaAt_idx" ON public."AutorizacionDescuentoDeuda"("trabajadorId", "revocadaAt");
END
$migration$;
