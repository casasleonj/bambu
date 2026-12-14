-- #1029 HU-06: ajuste de redondeo de cada pago de comisión en efectivo.
-- Aditiva e idempotente: una columna con DEFAULT 0, así todo pago anterior queda «sin ajuste» y el código anterior
-- (que no la lee) sigue funcionando. El efectivo entregado pasa a ser monto - descuentoDeuda + ajusteRedondeo.
-- Positivo: se entregó de más (el trabajador lo devuelve en su próximo pago). Negativo: se entregó de menos.
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  ALTER TABLE public."PagoComisionRepartidor" ADD COLUMN IF NOT EXISTS "ajusteRedondeo" DECIMAL(10,2) NOT NULL DEFAULT 0;
  -- Un ajuste nunca supera media centena (el saldo siempre queda dentro de ±$50 antes de pagar, y el redondeo mueve a lo sumo $50 más).
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."PagoComisionRepartidor"'::regclass AND conname = 'PagoComisionRepartidor_ajusteRedondeo_check') THEN
    ALTER TABLE public."PagoComisionRepartidor" ADD CONSTRAINT "PagoComisionRepartidor_ajusteRedondeo_check"
      CHECK ("ajusteRedondeo" >= -100 AND "ajusteRedondeo" <= 100) NOT VALID;
  END IF;
END
$migration$;
