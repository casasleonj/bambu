-- #630 F4A: el stock final físico de un turno es opcional («sin dato» ≠ 0).
-- Aditiva e idempotente: NO reescribe ningún valor existente (los 0 históricos siguen siendo 0) y los
-- lectores anteriores siguen funcionando (solo se afloja NOT NULL y se quita el DEFAULT 0 de la columna).
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  ALTER TABLE public."ProduccionItem" ALTER COLUMN "stockFinFisico" DROP NOT NULL;
  ALTER TABLE public."ProduccionItem" ALTER COLUMN "stockFinFisico" DROP DEFAULT;

  -- Alcance del conteo final (TURNO | DIA). NULL en todo lo existente: no se infiere.
  ALTER TABLE public."Produccion" ADD COLUMN IF NOT EXISTS "conteoFinalAlcance" TEXT;
END
$migration$;
