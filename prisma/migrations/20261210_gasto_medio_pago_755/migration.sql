-- #755: expansión compatible. No atribuir un medio a gastos históricos.
ALTER TABLE "Gasto" ADD COLUMN IF NOT EXISTS "metodoPago" "MetodoPago";
