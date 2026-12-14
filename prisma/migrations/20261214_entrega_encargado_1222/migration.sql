-- #1222 fase 2: quién registró cada cobro (automático e inmutable) y entrega al encargado del dinero del efectivo
-- cobrado después del cierre.
-- Aditiva e idempotente:
--   * una columna NULL "registradoPorId" en "Pago", "Abono" e "IngresoSaldoFavor" (NULL = dato anterior o escritura
--     sin sesión). No se rellena hacia atrás: no se inventa quién registró lo viejo.
--   * dos tablas nuevas, "EntregaEncargado" y "EntregaEncargadoItem", append-only.
-- No reescribe ningún dato existente, no toca cierres guardados ni cajas, y el código anterior sigue funcionando
-- (no lee las columnas ni las tablas nuevas; si escribe un cobro, la base deja la columna en NULL).
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  ALTER TABLE public."Pago" ADD COLUMN IF NOT EXISTS "registradoPorId" TEXT;
  ALTER TABLE public."Abono" ADD COLUMN IF NOT EXISTS "registradoPorId" TEXT;
  ALTER TABLE public."IngresoSaldoFavor" ADD COLUMN IF NOT EXISTS "registradoPorId" TEXT;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."Pago"'::regclass AND conname = 'Pago_registradoPorId_fkey') THEN
    ALTER TABLE public."Pago" ADD CONSTRAINT "Pago_registradoPorId_fkey" FOREIGN KEY ("registradoPorId")
      REFERENCES public."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."Abono"'::regclass AND conname = 'Abono_registradoPorId_fkey') THEN
    ALTER TABLE public."Abono" ADD CONSTRAINT "Abono_registradoPorId_fkey" FOREIGN KEY ("registradoPorId")
      REFERENCES public."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."IngresoSaldoFavor"'::regclass AND conname = 'IngresoSaldoFavor_registradoPorId_fkey') THEN
    ALTER TABLE public."IngresoSaldoFavor" ADD CONSTRAINT "IngresoSaldoFavor_registradoPorId_fkey" FOREIGN KEY ("registradoPorId")
      REFERENCES public."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  CREATE TABLE IF NOT EXISTS public."EntregaEncargado" (
    "id" TEXT NOT NULL,
    "fecha" DATE NOT NULL,
    "encargadoId" TEXT NOT NULL,
    "registradaPorId" TEXT NOT NULL,
    "total" DECIMAL(12,2) NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EntregaEncargado_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EntregaEncargado_encargadoId_fkey" FOREIGN KEY ("encargadoId")
      REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "EntregaEncargado_registradaPorId_fkey" FOREIGN KEY ("registradaPorId")
      REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
  );
  CREATE INDEX IF NOT EXISTS "EntregaEncargado_fecha_idx" ON public."EntregaEncargado" ("fecha");

  CREATE TABLE IF NOT EXISTS public."EntregaEncargadoItem" (
    "id" TEXT NOT NULL,
    "entregaId" TEXT NOT NULL,
    "pagoId" TEXT,
    "abonoId" TEXT,
    "ingresoSaldoFavorId" TEXT,
    "monto" DECIMAL(10,2) NOT NULL,
    CONSTRAINT "EntregaEncargadoItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EntregaEncargadoItem_entregaId_fkey" FOREIGN KEY ("entregaId")
      REFERENCES public."EntregaEncargado"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "EntregaEncargadoItem_pagoId_fkey" FOREIGN KEY ("pagoId")
      REFERENCES public."Pago"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "EntregaEncargadoItem_abonoId_fkey" FOREIGN KEY ("abonoId")
      REFERENCES public."Abono"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "EntregaEncargadoItem_ingresoSaldoFavorId_fkey" FOREIGN KEY ("ingresoSaldoFavorId")
      REFERENCES public."IngresoSaldoFavor"("id") ON DELETE RESTRICT ON UPDATE CASCADE
  );
  -- Los CHECK van aparte (no dentro de CREATE TABLE) para que también existan donde las tablas las creó
  -- `prisma db push` (CI y desarrollo local, #714).
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."EntregaEncargado"'::regclass AND conname = 'EntregaEncargado_total_check') THEN
    ALTER TABLE public."EntregaEncargado" ADD CONSTRAINT "EntregaEncargado_total_check" CHECK ("total" > 0);
  END IF;
  -- Cada ítem es exactamente un cobro, con monto positivo.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."EntregaEncargadoItem"'::regclass AND conname = 'EntregaEncargadoItem_un_cobro_check') THEN
    ALTER TABLE public."EntregaEncargadoItem" ADD CONSTRAINT "EntregaEncargadoItem_un_cobro_check"
      CHECK (num_nonnulls("pagoId", "abonoId", "ingresoSaldoFavorId") = 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."EntregaEncargadoItem"'::regclass AND conname = 'EntregaEncargadoItem_monto_check') THEN
    ALTER TABLE public."EntregaEncargadoItem" ADD CONSTRAINT "EntregaEncargadoItem_monto_check" CHECK ("monto" > 0);
  END IF;

  -- Un cobro se entrega una sola vez (también protege del doble clic y de dos pestañas a la vez).
  CREATE UNIQUE INDEX IF NOT EXISTS "EntregaEncargadoItem_pagoId_key" ON public."EntregaEncargadoItem" ("pagoId");
  CREATE UNIQUE INDEX IF NOT EXISTS "EntregaEncargadoItem_abonoId_key" ON public."EntregaEncargadoItem" ("abonoId");
  CREATE UNIQUE INDEX IF NOT EXISTS "EntregaEncargadoItem_ingresoSaldoFavorId_key" ON public."EntregaEncargadoItem" ("ingresoSaldoFavorId");
  CREATE INDEX IF NOT EXISTS "EntregaEncargadoItem_entregaId_idx" ON public."EntregaEncargadoItem" ("entregaId");

  -- Sin acceso por la API pública de Supabase (misma postura que #630/#1056).
  ALTER TABLE public."EntregaEncargado" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public."EntregaEncargadoItem" ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE public."EntregaEncargado", public."EntregaEncargadoItem" FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public."EntregaEncargado", public."EntregaEncargadoItem" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public."EntregaEncargado", public."EntregaEncargadoItem" FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_write') THEN
    GRANT SELECT, INSERT ON public."EntregaEncargado", public."EntregaEncargadoItem" TO app_write;
    DROP POLICY IF EXISTS entrega_encargado_backend ON public."EntregaEncargado";
    CREATE POLICY entrega_encargado_backend ON public."EntregaEncargado" FOR ALL TO app_write USING (true) WITH CHECK (true);
    DROP POLICY IF EXISTS entrega_encargado_item_backend ON public."EntregaEncargadoItem";
    CREATE POLICY entrega_encargado_item_backend ON public."EntregaEncargadoItem" FOR ALL TO app_write USING (true) WITH CHECK (true);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_read') THEN
    GRANT SELECT ON public."EntregaEncargado", public."EntregaEncargadoItem" TO app_read;
    DROP POLICY IF EXISTS entrega_encargado_lectura ON public."EntregaEncargado";
    CREATE POLICY entrega_encargado_lectura ON public."EntregaEncargado" FOR SELECT TO app_read USING (true);
    DROP POLICY IF EXISTS entrega_encargado_item_lectura ON public."EntregaEncargadoItem";
    CREATE POLICY entrega_encargado_item_lectura ON public."EntregaEncargadoItem" FOR SELECT TO app_read USING (true);
  END IF;
END
$migration$;

-- Quién registró: lo pone la base con el usuario de la transacción (`app.user_id`, fijado por la app con
-- set_config(..., true), ver src/lib/precios-escritura.ts). Cualquier valor que mande la app se ignora, así que
-- ninguna ruta puede atribuir el cobro a otra persona. Si no hay sesión o el usuario no existe queda NULL: nunca
-- se bloquea un cobro por esto.
CREATE OR REPLACE FUNCTION public.fijar_registrado_por_1222() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $sql$
DECLARE usuario text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    usuario := NULLIF(current_setting('app.user_id', true), '');
    IF usuario IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public."User" u WHERE u."id" = usuario) THEN
      usuario := NULL;
    END IF;
    NEW."registradoPorId" := usuario;
    RETURN NEW;
  END IF;
  IF NEW."registradoPorId" IS DISTINCT FROM OLD."registradoPorId" THEN
    -- Única excepción: ON DELETE SET NULL cuando se borra el usuario.
    IF NEW."registradoPorId" IS NULL AND NOT EXISTS (SELECT 1 FROM public."User" u WHERE u."id" = OLD."registradoPorId") THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Quien registró el cobro no se puede cambiar (#1222)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $sql$;

DROP TRIGGER IF EXISTS trg_pago_registrado_por_ins_1222 ON public."Pago";
CREATE TRIGGER trg_pago_registrado_por_ins_1222 BEFORE INSERT ON public."Pago"
FOR EACH ROW EXECUTE FUNCTION public.fijar_registrado_por_1222();
DROP TRIGGER IF EXISTS trg_pago_registrado_por_upd_1222 ON public."Pago";
CREATE TRIGGER trg_pago_registrado_por_upd_1222 BEFORE UPDATE OF "registradoPorId" ON public."Pago"
FOR EACH ROW EXECUTE FUNCTION public.fijar_registrado_por_1222();

DROP TRIGGER IF EXISTS trg_abono_registrado_por_ins_1222 ON public."Abono";
CREATE TRIGGER trg_abono_registrado_por_ins_1222 BEFORE INSERT ON public."Abono"
FOR EACH ROW EXECUTE FUNCTION public.fijar_registrado_por_1222();
DROP TRIGGER IF EXISTS trg_abono_registrado_por_upd_1222 ON public."Abono";
CREATE TRIGGER trg_abono_registrado_por_upd_1222 BEFORE UPDATE OF "registradoPorId" ON public."Abono"
FOR EACH ROW EXECUTE FUNCTION public.fijar_registrado_por_1222();

DROP TRIGGER IF EXISTS trg_ingreso_saldo_favor_registrado_por_ins_1222 ON public."IngresoSaldoFavor";
CREATE TRIGGER trg_ingreso_saldo_favor_registrado_por_ins_1222 BEFORE INSERT ON public."IngresoSaldoFavor"
FOR EACH ROW EXECUTE FUNCTION public.fijar_registrado_por_1222();
DROP TRIGGER IF EXISTS trg_ingreso_saldo_favor_registrado_por_upd_1222 ON public."IngresoSaldoFavor";
CREATE TRIGGER trg_ingreso_saldo_favor_registrado_por_upd_1222 BEFORE UPDATE OF "registradoPorId" ON public."IngresoSaldoFavor"
FOR EACH ROW EXECUTE FUNCTION public.fijar_registrado_por_1222();

-- La entrega al encargado no se edita ni se borra (TRUNCATE de pruebas no dispara este trigger).
CREATE OR REPLACE FUNCTION public.impedir_mutacion_entrega_encargado_1222() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $sql$
BEGIN RAISE EXCEPTION 'La entrega al encargado se conserva tal como se registró (#1222)' USING ERRCODE = 'check_violation'; END $sql$;
DROP TRIGGER IF EXISTS trg_entrega_encargado_inmutable_1222 ON public."EntregaEncargado";
CREATE TRIGGER trg_entrega_encargado_inmutable_1222 BEFORE UPDATE OR DELETE ON public."EntregaEncargado"
FOR EACH ROW EXECUTE FUNCTION public.impedir_mutacion_entrega_encargado_1222();
DROP TRIGGER IF EXISTS trg_entrega_encargado_item_inmutable_1222 ON public."EntregaEncargadoItem";
CREATE TRIGGER trg_entrega_encargado_item_inmutable_1222 BEFORE UPDATE OR DELETE ON public."EntregaEncargadoItem"
FOR EACH ROW EXECUTE FUNCTION public.impedir_mutacion_entrega_encargado_1222();
