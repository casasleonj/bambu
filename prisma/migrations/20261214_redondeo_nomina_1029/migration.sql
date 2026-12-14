-- #1029 HU-06 parte 2: ajuste de redondeo al pagar una nómina (sueldo o liquidación) en efectivo, con el mismo saldo
-- por trabajador que los pagos de comisión. Aditiva e idempotente: columnas con DEFAULT 0 / NULL, así toda nómina
-- anterior queda «sin ajuste» y el código anterior (que no las lee) sigue funcionando.
-- "ajusteRedondeo" = entregado − total (positivo: se entregó de más). Solo cuenta para el saldo mientras la nómina está PAGADA.
-- "pagoRegistradoAt" = instante en que se registró el pago; ordena los ajustes del saldo junto con los pagos de comisión.
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  ALTER TABLE public."Nomina" ADD COLUMN IF NOT EXISTS "ajusteRedondeo" DECIMAL(10,2) NOT NULL DEFAULT 0;
  ALTER TABLE public."Nomina" ADD COLUMN IF NOT EXISTS "pagoRegistradoAt" TIMESTAMPTZ;
  -- Mismo tope que en PagoComisionRepartidor: el saldo queda dentro de ±$50 y el redondeo mueve a lo sumo $50 más.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."Nomina"'::regclass AND conname = 'Nomina_ajusteRedondeo_check') THEN
    ALTER TABLE public."Nomina" ADD CONSTRAINT "Nomina_ajusteRedondeo_check"
      CHECK ("ajusteRedondeo" >= -100 AND "ajusteRedondeo" <= 100) NOT VALID;
  END IF;
END
$migration$;
