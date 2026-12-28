-- #1347: datos nuevos, sin reconstruir numeraciones históricas.
-- Repetible tras db push: CI también debe instalar el CHECK no expresable en Prisma.
ALTER TABLE "Embarque"
  ADD COLUMN IF NOT EXISTS "despachadoAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "jornadaDespacho" DATE,
  ADD COLUMN IF NOT EXISTS "numeroViajeDia" INTEGER;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid = '"Embarque"'::regclass
      AND conname = 'embarque_despacho_jornada_coherente') THEN
    ALTER TABLE "Embarque" ADD CONSTRAINT "embarque_despacho_jornada_coherente" CHECK (
      ("despachadoAt" IS NULL AND "jornadaDespacho" IS NULL AND "numeroViajeDia" IS NULL)
      OR ("despachadoAt" IS NOT NULL AND "jornadaDespacho" IS NOT NULL
        AND "numeroViajeDia" IS NOT NULL AND "numeroViajeDia" > 0
        AND "jornadaDespacho" = ("despachadoAt" AT TIME ZONE 'America/Bogota')::date)
    );
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "embarque_repartidor_jornada_viaje_unique"
  ON "Embarque" ("trabajadorId", "jornadaDespacho", "numeroViajeDia");
CREATE INDEX IF NOT EXISTS "Embarque_jornadaDespacho_idx" ON "Embarque" ("jornadaDespacho");
