-- #1057 (F3 de #1060) — permiso por usuario para poner o corregir un precio a mano.
--
-- Aditiva e idempotente (solo agrega una columna con valor por defecto). Nadie lo tiene al
-- migrar: el primer titular lo da el PO en la base (UPDATE "User" SET "puedeModificarPrecios"=true
-- WHERE username='<usuario>'), ANTES de desplegar el código que lo exige.
-- REVERSIÓN: revertir el código; la columna puede quedar sin uso.
ALTER TABLE public."User" ADD COLUMN IF NOT EXISTS "puedeModificarPrecios" BOOLEAN NOT NULL DEFAULT false;
