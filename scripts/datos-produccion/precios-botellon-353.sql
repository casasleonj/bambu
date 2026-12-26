-- #353 · Precios del botellón en producción: en punto 7.500, domicilio desde la planta 8.500 y
-- domicilio con recogida 10.000 (decisión del PO, 22 dic 2026).
--
-- NO se aplica solo: no está en scripts/migraciones-sql-crudas.txt ni en CI. Se corre a mano una vez,
-- DESPUÉS de la migración 20261222_botellon_recogida_353_additive y SOLO con el sí del PO en ese momento.
--
-- Estado esperado antes (leído el 22 dic 2026): BOTELLON con un único rango activo AMBOS, desde 1, sin
-- máximo, a 7.500 (precio mínimo 7.500). Si el estado es otro, el script se detiene sin cambiar nada.
-- Es idempotente: correrlo dos veces deja lo mismo. Cada cambio de rango queda en PrecioVolumenVersion
-- (trigger de #1056). Los pedidos ya creados conservan su precio.
--
-- REVERSIÓN (a mano, también con el sí del PO): desactivar los rangos PUNTO y DOMICILIO de cantidad 1
-- (activo=false; no se borran), reactivar el rango AMBOS de 7.500 y dejar "precioRecogidaDomicilio" en NULL.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $sql$
DECLARE
  pid text;
  rangos int;
  ambos int;
  punto int;
  domicilio int;
BEGIN
  SELECT id INTO pid FROM public."Producto" WHERE codigo = 'BOTELLON';
  IF pid IS NULL THEN RAISE EXCEPTION '#353: no existe el producto BOTELLON'; END IF;

  SELECT count(*) INTO rangos FROM public."PrecioVolumen" WHERE "productoId" = pid AND activo;
  SELECT count(*) INTO ambos FROM public."PrecioVolumen"
    WHERE "productoId" = pid AND activo AND canal = 'AMBOS' AND "cantMin" = 1 AND "cantMax" IS NULL AND precio = 7500;
  SELECT count(*) INTO punto FROM public."PrecioVolumen"
    WHERE "productoId" = pid AND activo AND canal = 'PUNTO' AND "cantMin" = 1 AND "cantMax" IS NULL AND precio = 7500;
  SELECT count(*) INTO domicilio FROM public."PrecioVolumen"
    WHERE "productoId" = pid AND activo AND canal = 'DOMICILIO' AND "cantMin" = 1 AND "cantMax" IS NULL AND precio = 8500;

  IF rangos = 1 AND ambos = 1 THEN
    -- Estado de hoy: el rango único de ambos canales se desactiva (no se borra) y quedan dos rangos propios.
    -- Si ya existe una fila inactiva del mismo producto, canal y cantidad, se reactiva con el precio nuevo.
    UPDATE public."PrecioVolumen" SET activo = false, "updatedAt" = now()
      WHERE "productoId" = pid AND activo AND canal = 'AMBOS' AND "cantMin" = 1 AND "cantMax" IS NULL AND precio = 7500;
    -- «En punto».
    INSERT INTO public."PrecioVolumen" (id, "productoId", canal, "cantMin", "cantMax", precio, "precioMinimo", activo, "createdAt", "updatedAt")
      VALUES ('pv353_botellon_punto', pid, 'PUNTO', 1, NULL, 7500, 7500, true, now(), now())
      ON CONFLICT ("productoId", canal, "cantMin") DO UPDATE
        SET "cantMax" = NULL, precio = 7500, "precioMinimo" = 7500, activo = true, "updatedAt" = now();
    -- «Domicilio desde la planta».
    INSERT INTO public."PrecioVolumen" (id, "productoId", canal, "cantMin", "cantMax", precio, "precioMinimo", activo, "createdAt", "updatedAt")
      VALUES ('pv353_botellon_domicilio', pid, 'DOMICILIO', 1, NULL, 8500, 8500, true, now(), now())
      ON CONFLICT ("productoId", canal, "cantMin") DO UPDATE
        SET "cantMax" = NULL, precio = 8500, "precioMinimo" = 8500, activo = true, "updatedAt" = now();
  ELSIF rangos = 2 AND punto = 1 AND domicilio = 1 THEN
    RAISE NOTICE '#353: los rangos ya estaban aplicados; no se cambian';
  ELSE
    RAISE EXCEPTION '#353: el botellón tiene % rangos activos distintos de lo esperado; no se cambió nada', rangos;
  END IF;

  -- «Domicilio con recogida».
  UPDATE public."Producto" SET "precioRecogidaDomicilio" = 10000, "updatedAt" = now()
    WHERE id = pid AND "precioRecogidaDomicilio" IS DISTINCT FROM 10000;
END $sql$;

-- Verificación: debe mostrar PUNTO 7.500, DOMICILIO 8.500 y recogida 10.000.
SELECT v.canal, v."cantMin", v."cantMax", v.precio, v."precioMinimo", p."precioRecogidaDomicilio"
FROM public."PrecioVolumen" v JOIN public."Producto" p ON p.id = v."productoId"
WHERE p.codigo = 'BOTELLON' AND v.activo
ORDER BY v.canal;

COMMIT;
