-- #353: precio «Domicilio con recogida» del botellón y marca de recogida en el pedido.
-- Aditiva e idempotente: solo agrega columnas; no cambia datos existentes.
ALTER TABLE "Producto" ADD COLUMN IF NOT EXISTS "precioRecogidaDomicilio" DECIMAL(10,2);
ALTER TABLE "Pedido" ADD COLUMN IF NOT EXISTS "recogerBotellon" BOOLEAN NOT NULL DEFAULT false;
