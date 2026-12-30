-- Aditiva, repetible luego de db push. No reclasifica históricos.
ALTER TABLE "Gasto" ADD COLUMN IF NOT EXISTS "fueraDeCaja" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "CorreccionGasto" ADD COLUMN IF NOT EXISTS "fueraDeCajaAnterior" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "fueraDeCajaNuevo" BOOLEAN NOT NULL DEFAULT FALSE;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"Gasto"'::regclass AND conname = 'gasto_fuera_caja_operativo') THEN
    ALTER TABLE "Gasto" ADD CONSTRAINT gasto_fuera_caja_operativo CHECK (
      NOT "fueraDeCaja" OR ("metodoPago" IS NULL AND "embarqueId" IS NULL AND "trabajadorId" IS NULL
      AND "nominaId" IS NULL AND NOT "esPagoPersonal" AND categoria <> 'NOMINA'
      AND descripcion NOT LIKE 'Reversión nómina anulada -%'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"CorreccionGasto"'::regclass AND conname = 'correccion_gasto_fuera_caja_medio') THEN
    ALTER TABLE "CorreccionGasto" ADD CONSTRAINT correccion_gasto_fuera_caja_medio CHECK (
      (NOT "fueraDeCajaAnterior" OR "metodoAnterior" IS NULL) AND (NOT "fueraDeCajaNuevo" OR "metodoNuevo" IS NULL));
  END IF;
END $$;
