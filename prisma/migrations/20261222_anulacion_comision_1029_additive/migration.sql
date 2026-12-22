-- #1029 HU-05: decisión del ADMIN sobre la comisión al anular un pedido entregado y comisiones
-- ya pagadas que dejaron de corresponder, para su revisión. Aditiva e idempotente: dos tablas nuevas,
-- sin backfill; las anulaciones anteriores no se tocan y siguen sin comisión (regla previa).
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  CREATE TABLE IF NOT EXISTS public."AnulacionComision" (
    "id" TEXT NOT NULL,
    "pedidoId" TEXT NOT NULL,
    "decision" VARCHAR(20) NOT NULL,
    "motivo" VARCHAR(500) NOT NULL,
    "decididoPorId" TEXT,
    "diaCerrado" BOOLEAN NOT NULL DEFAULT false,
    "detalle" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AnulacionComision_pkey" PRIMARY KEY ("id")
  );
  CREATE UNIQUE INDEX IF NOT EXISTS "AnulacionComision_pedidoId_key" ON public."AnulacionComision"("pedidoId");
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."AnulacionComision"'::regclass AND conname = 'AnulacionComision_pedidoId_fkey') THEN
    ALTER TABLE public."AnulacionComision" ADD CONSTRAINT "AnulacionComision_pedidoId_fkey"
      FOREIGN KEY ("pedidoId") REFERENCES public."Pedido"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."AnulacionComision"'::regclass AND conname = 'AnulacionComision_decision_check') THEN
    ALTER TABLE public."AnulacionComision" ADD CONSTRAINT "AnulacionComision_decision_check"
      CHECK ("decision" IN ('CONSERVA', 'NO_CORRESPONDE'));
  END IF;

  CREATE TABLE IF NOT EXISTS public."ComisionPorRevisar" (
    "id" TEXT NOT NULL,
    "trabajadorId" TEXT NOT NULL,
    "pedidoId" TEXT NOT NULL,
    "dia" TIMESTAMPTZ NOT NULL,
    "monto" DECIMAL(10,2) NOT NULL,
    "origen" VARCHAR(10) NOT NULL,
    "motivo" VARCHAR(500) NOT NULL,
    "anuladoPorId" TEXT,
    "estado" VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE',
    "resueltoPorId" TEXT,
    "resueltoAt" TIMESTAMPTZ,
    "deudaId" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ComisionPorRevisar_pkey" PRIMARY KEY ("id")
  );
  CREATE UNIQUE INDEX IF NOT EXISTS "ComisionPorRevisar_deudaId_key" ON public."ComisionPorRevisar"("deudaId");
  CREATE UNIQUE INDEX IF NOT EXISTS "ComisionPorRevisar_pedidoId_trabajadorId_dia_key" ON public."ComisionPorRevisar"("pedidoId", "trabajadorId", "dia");
  CREATE INDEX IF NOT EXISTS "ComisionPorRevisar_estado_idx" ON public."ComisionPorRevisar"("estado");
  CREATE INDEX IF NOT EXISTS "ComisionPorRevisar_trabajadorId_idx" ON public."ComisionPorRevisar"("trabajadorId");
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."ComisionPorRevisar"'::regclass AND conname = 'ComisionPorRevisar_trabajadorId_fkey') THEN
    ALTER TABLE public."ComisionPorRevisar" ADD CONSTRAINT "ComisionPorRevisar_trabajadorId_fkey"
      FOREIGN KEY ("trabajadorId") REFERENCES public."Trabajador"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."ComisionPorRevisar"'::regclass AND conname = 'ComisionPorRevisar_pedidoId_fkey') THEN
    ALTER TABLE public."ComisionPorRevisar" ADD CONSTRAINT "ComisionPorRevisar_pedidoId_fkey"
      FOREIGN KEY ("pedidoId") REFERENCES public."Pedido"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."ComisionPorRevisar"'::regclass AND conname = 'ComisionPorRevisar_valores_check') THEN
    ALTER TABLE public."ComisionPorRevisar" ADD CONSTRAINT "ComisionPorRevisar_valores_check"
      CHECK ("monto" > 0 AND "origen" IN ('CAJA', 'NOMINA') AND "estado" IN ('PENDIENTE', 'PERDONADA', 'PASADA_A_DEUDA'));
  END IF;
END
$migration$;

-- Misma frontera de acceso que #759/#865: RLS activa, sin acceso para la API pública ni roles de lectura.
-- El servidor (dueño de las tablas) no se ve afectado; app_write, si existe, solo lo que usa la app.
ALTER TABLE public."AnulacionComision" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."ComisionPorRevisar" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."AnulacionComision", public."ComisionPorRevisar" FROM PUBLIC;
DO $roles$
DECLARE rol text;
BEGIN
  FOR rol IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'app_read') LOOP
    EXECUTE format('REVOKE ALL ON TABLE public."AnulacionComision", public."ComisionPorRevisar" FROM %I', rol);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_write') THEN
    REVOKE ALL ON TABLE public."AnulacionComision", public."ComisionPorRevisar" FROM app_write;
    -- La decisión de comisión es de solo inserción; la revisión se actualiza al perdonar o pasar a deuda.
    GRANT SELECT, INSERT ON TABLE public."AnulacionComision" TO app_write;
    GRANT SELECT, INSERT, UPDATE ON TABLE public."ComisionPorRevisar" TO app_write;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'AnulacionComision' AND policyname = 'AnulacionComision_servidor') THEN
      CREATE POLICY "AnulacionComision_servidor" ON public."AnulacionComision" FOR ALL TO app_write USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ComisionPorRevisar' AND policyname = 'ComisionPorRevisar_servidor') THEN
      CREATE POLICY "ComisionPorRevisar_servidor" ON public."ComisionPorRevisar" FOR ALL TO app_write USING (true) WITH CHECK (true);
    END IF;
  END IF;
END
$roles$;
