-- #1029 HU-03-B: inventario calculado al cerrar. Aditiva e idempotente: una columna nula y una tabla nueva,
-- sin backfill. Producciones anteriores quedan con "conteoFinalAt" NULL y se leen con su createdAt.
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  ALTER TABLE public."ProduccionItem" ADD COLUMN IF NOT EXISTS "conteoFinalAt" TIMESTAMPTZ;

  CREATE TABLE IF NOT EXISTS public."AjusteInventario" (
    "id" TEXT NOT NULL,
    "dia" TIMESTAMPTZ NOT NULL,
    "producto" VARCHAR(20) NOT NULL,
    "cantidad" INTEGER NOT NULL,
    "motivo" VARCHAR(500) NOT NULL,
    "casoId" TEXT NOT NULL,
    "corrigeAId" TEXT,
    "creadoPorId" TEXT,
    "offlineId" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AjusteInventario_pkey" PRIMARY KEY ("id")
  );
  CREATE UNIQUE INDEX IF NOT EXISTS "AjusteInventario_offlineId_key" ON public."AjusteInventario"("offlineId");
  CREATE INDEX IF NOT EXISTS "AjusteInventario_dia_idx" ON public."AjusteInventario"("dia");
  CREATE INDEX IF NOT EXISTS "AjusteInventario_casoId_idx" ON public."AjusteInventario"("casoId");
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."AjusteInventario"'::regclass AND conname = 'AjusteInventario_casoId_fkey') THEN
    ALTER TABLE public."AjusteInventario" ADD CONSTRAINT "AjusteInventario_casoId_fkey"
      FOREIGN KEY ("casoId") REFERENCES public."ResponsibilityCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."AjusteInventario"'::regclass AND conname = 'AjusteInventario_corrigeAId_fkey') THEN
    ALTER TABLE public."AjusteInventario" ADD CONSTRAINT "AjusteInventario_corrigeAId_fkey"
      FOREIGN KEY ("corrigeAId") REFERENCES public."AjusteInventario"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  -- Los casos de inventario cubren agua, hielo y botellones. Una base de QA con la primera versión de esta migración
  -- (sin BOTELLON) recibe la restricción corregida; donde ya está, no se toca.
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."AjusteInventario"'::regclass AND conname = 'AjusteInventario_valores_check'
             AND pg_get_constraintdef(oid) NOT LIKE '%BOTELLON%') THEN
    ALTER TABLE public."AjusteInventario" DROP CONSTRAINT "AjusteInventario_valores_check";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."AjusteInventario"'::regclass AND conname = 'AjusteInventario_valores_check') THEN
    ALTER TABLE public."AjusteInventario" ADD CONSTRAINT "AjusteInventario_valores_check"
      CHECK ("cantidad" <> 0 AND "producto" IN ('PACA_AGUA', 'PACA_HIELO', 'BOTELLON') AND length(btrim("motivo")) > 0);
  END IF;
END
$migration$;

-- Misma frontera de acceso que #759/#865: RLS activa, sin acceso para la API pública ni roles de lectura.
-- Los ajustes nunca se editan ni se borran: app_write solo lee e inserta.
ALTER TABLE public."AjusteInventario" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."AjusteInventario" FROM PUBLIC;
DO $roles$
DECLARE rol text;
BEGIN
  FOR rol IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'app_read') LOOP
    EXECUTE format('REVOKE ALL ON TABLE public."AjusteInventario" FROM %I', rol);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_write') THEN
    REVOKE ALL ON TABLE public."AjusteInventario" FROM app_write;
    GRANT SELECT, INSERT ON TABLE public."AjusteInventario" TO app_write;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'AjusteInventario' AND policyname = 'AjusteInventario_servidor') THEN
      CREATE POLICY "AjusteInventario_servidor" ON public."AjusteInventario" FOR ALL TO app_write USING (true) WITH CHECK (true);
    END IF;
  END IF;
END
$roles$;
