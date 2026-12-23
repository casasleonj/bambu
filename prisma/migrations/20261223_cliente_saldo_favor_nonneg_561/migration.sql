-- #561 — CHECK aditivo `chk_cliente_saldo_favor_nonneg`: `Cliente.saldoFavor >= 0`.
--
-- El código ya descuenta con condición (`saldoFavor: { gte: monto }`) en
-- `PrismaClienteRepository.aplicarSaldoFavor`, `devolver-saldo-favor.ts` y el
-- servicio de excedente (#533/#577). Este CHECK cierra la garantía también en
-- la base, frente a cualquier otro writer o escritura directa.
--
-- Aditiva e idempotente:
--  * NO modifica filas existentes ni corrige negativos históricos. Si en la
--    base hay algún `saldoFavor < 0`, `VALIDATE CONSTRAINT` falla y la
--    migración se detiene para revisar los datos (no hay auto-corrección).
--  * Mismo patrón de dos pasos del repo (`NOT VALID` + `VALIDATE`), con la
--    guarda `IF NOT EXISTS` por `pg_constraint` para poder reaplicarla.
--  * Repetir `VALIDATE CONSTRAINT` sobre una restricción ya validada es
--    no-op en PostgreSQL 17 (ALTER TABLE, VALIDATE CONSTRAINT).
--
-- Preflight de solo lectura ANTES de aplicar en una base con datos (no se
-- ejecuta desde la migración):
--   SELECT count(*) FILTER (WHERE "saldoFavor" < 0) AS negativos,
--          min("saldoFavor") AS minimo
--   FROM public."Cliente";
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public."Cliente"'::regclass
      AND conname = 'chk_cliente_saldo_favor_nonneg'
  ) THEN
    ALTER TABLE public."Cliente" ADD CONSTRAINT chk_cliente_saldo_favor_nonneg
      CHECK ("saldoFavor" >= 0) NOT VALID;
  END IF;

  -- Falla (y se detiene) si hay filas con saldo negativo; no las corrige.
  ALTER TABLE public."Cliente" VALIDATE CONSTRAINT chk_cliente_saldo_favor_nonneg;
END
$migration$;
