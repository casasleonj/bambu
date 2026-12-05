-- #1060: se retira la tabla de tareas de cobro (decisión del PO, 5-dic-2026): no hay motor de tareas.
-- Idempotente: si la tabla ya no existe no hace nada; si tuviera filas, aborta y no borra.
DO $$
BEGIN
  IF to_regclass('"TareaCobroFiado"') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM "TareaCobroFiado" LIMIT 1) THEN
      RAISE EXCEPTION 'TareaCobroFiado tiene filas; no se borra';
    END IF;
    DROP TABLE "TareaCobroFiado";
  END IF;
END $$;
