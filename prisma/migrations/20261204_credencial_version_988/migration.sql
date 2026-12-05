-- #988 · Credencial versionada y sesiones ligadas a ella.
--
-- Problema: al resetear una contraseña se emite una temporal y se marca
-- mustChangePassword, pero las sesiones abiertas con la contraseña ANTERIOR
-- seguían siendo válidas. Un token viejo podía tomar la cuenta cambiando la
-- clave desde /cambiar-contrasena.
--
-- Solución: cada cuenta lleva una versión de credencial que se incrementa
-- cuando la contraseña cambia o se restablece. Cada sesión guarda la versión
-- con la que fue autenticada. Una sesión cuya versión no coincide con la de la
-- cuenta es rechazada por el servidor, sin depender de fechas ni del cliente.
--
-- Transición fail-closed: las sesiones ya existentes quedan con
-- credencialVersion = -1, que nunca coincide con la versión de la cuenta
-- (por defecto 0). Esas sesiones deberán volver a autenticarse.

-- AlterTable: versión vigente de la credencial de la cuenta.
ALTER TABLE "User" ADD COLUMN "credencialVersion" INTEGER NOT NULL DEFAULT 0;

-- AlterTable: versión con la que se autenticó cada sesión.
-- -1 fuerza reautenticación en las filas históricas.
ALTER TABLE "SesionActiva" ADD COLUMN "credencialVersion" INTEGER NOT NULL DEFAULT -1;
