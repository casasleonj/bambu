-- #755: expansión compatible. No atribuir un medio a gastos históricos.
ALTER TABLE "Gasto" ADD COLUMN IF NOT EXISTS "metodoPago" "MetodoPago";
ALTER TABLE "Gasto" ADD COLUMN IF NOT EXISTS "altaId" TEXT;
ALTER TABLE "Gasto" ADD COLUMN IF NOT EXISTS "altaHuella" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Gasto_altaId_key" ON "Gasto"("altaId");
