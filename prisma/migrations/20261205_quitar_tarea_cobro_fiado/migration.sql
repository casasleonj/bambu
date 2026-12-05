-- #1060: se retira la tabla de tareas de cobro (decisión del PO, 5-dic-2026): no hay motor de tareas.
-- La tabla nunca recibió filas en producción; se verifica antes de borrarla.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "TareaCobroFiado" LIMIT 1) THEN
    RAISE EXCEPTION 'TareaCobroFiado tiene filas; no se borra';
  END IF;
END $$;
DROP TABLE "TareaCobroFiado";
