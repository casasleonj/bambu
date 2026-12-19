-- #1264: observaciones opcionales por pago (comisión y nómina) y del cierre, más la referencia explícita y nullable
-- del gasto de nómina pagado en efectivo dentro de la caja.
-- Aditiva e idempotente: columnas nullables, sin backfill. Filas históricas quedan sin nota y sin referencia.
-- No se usa `Gasto.altaId` (contrato UUID e idempotencia de altas manuales de gastos); se añade `Gasto.nominaId`.
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  ALTER TABLE public."PagoComisionRepartidor" ADD COLUMN IF NOT EXISTS "observacion" TEXT;
  ALTER TABLE public."Nomina" ADD COLUMN IF NOT EXISTS "observacion" TEXT;
  ALTER TABLE public."CierreDia" ADD COLUMN IF NOT EXISTS "observacion" TEXT;

  ALTER TABLE public."Gasto" ADD COLUMN IF NOT EXISTS "nominaId" TEXT;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."Gasto"'::regclass AND conname = 'Gasto_nominaId_key') THEN
    ALTER TABLE public."Gasto" ADD CONSTRAINT "Gasto_nominaId_key" UNIQUE ("nominaId");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."Gasto"'::regclass AND conname = 'Gasto_nominaId_fkey') THEN
    ALTER TABLE public."Gasto" ADD CONSTRAINT "Gasto_nominaId_fkey"
      FOREIGN KEY ("nominaId") REFERENCES public."Nomina"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END
$migration$;
