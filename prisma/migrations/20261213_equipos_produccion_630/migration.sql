-- #630 F4B-2: equipos de producción y reparto de la comisión del sellador.
-- Aditiva e idempotente: una columna NULL en "Produccion" (NULL = registro anterior = el sellador cobra todo) y tres tablas
-- nuevas. No reescribe ningún dato existente y el código anterior sigue funcionando (no lee las tablas nuevas).
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  ALTER TABLE public."Produccion" ADD COLUMN IF NOT EXISTS "formaPago" TEXT;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."Produccion"'::regclass AND conname = 'Produccion_formaPago_check') THEN
    ALTER TABLE public."Produccion" ADD CONSTRAINT "Produccion_formaPago_check"
      CHECK ("formaPago" IS NULL OR "formaPago" IN ('SELLADOR', 'OFICINA')) NOT VALID;
  END IF;

  CREATE TABLE IF NOT EXISTS public."ProduccionParticipante" (
    "id" TEXT NOT NULL,
    "produccionId" TEXT NOT NULL,
    "trabajadorId" TEXT NOT NULL,
    "empaco" BOOLEAN NOT NULL DEFAULT false,
    "entubo" BOOLEAN NOT NULL DEFAULT false,
    "montoPacaAgua" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "montoPacaHielo" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "extraPacaAgua" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "extraPacaHielo" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "comision" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "ProduccionParticipante_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProduccionParticipante_produccionId_fkey" FOREIGN KEY ("produccionId")
      REFERENCES public."Produccion"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProduccionParticipante_trabajadorId_fkey" FOREIGN KEY ("trabajadorId")
      REFERENCES public."Trabajador"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ProduccionParticipante_montos_check" CHECK (
      "montoPacaAgua" >= 0 AND "montoPacaHielo" >= 0 AND "extraPacaAgua" >= 0 AND "extraPacaHielo" >= 0 AND "comision" >= 0
    ),
    CONSTRAINT "ProduccionParticipante_tarea_check" CHECK ("empaco" OR "entubo")
  );
  CREATE UNIQUE INDEX IF NOT EXISTS "ProduccionParticipante_produccionId_trabajadorId_key"
    ON public."ProduccionParticipante" ("produccionId", "trabajadorId");
  CREATE INDEX IF NOT EXISTS "ProduccionParticipante_trabajadorId_idx" ON public."ProduccionParticipante" ("trabajadorId");

  CREATE TABLE IF NOT EXISTS public."EquipoProduccion" (
    "id" TEXT NOT NULL,
    "selladorId" TEXT NOT NULL,
    "formaPago" TEXT NOT NULL DEFAULT 'SELLADOR',
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "EquipoProduccion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EquipoProduccion_selladorId_fkey" FOREIGN KEY ("selladorId")
      REFERENCES public."Trabajador"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "EquipoProduccion_formaPago_check" CHECK ("formaPago" IN ('SELLADOR', 'OFICINA'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS "EquipoProduccion_selladorId_key" ON public."EquipoProduccion" ("selladorId");

  CREATE TABLE IF NOT EXISTS public."EquipoProduccionMiembro" (
    "id" TEXT NOT NULL,
    "equipoId" TEXT NOT NULL,
    "trabajadorId" TEXT NOT NULL,
    "empaco" BOOLEAN NOT NULL DEFAULT true,
    "entubo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EquipoProduccionMiembro_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EquipoProduccionMiembro_equipoId_fkey" FOREIGN KEY ("equipoId")
      REFERENCES public."EquipoProduccion"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "EquipoProduccionMiembro_trabajadorId_fkey" FOREIGN KEY ("trabajadorId")
      REFERENCES public."Trabajador"("id") ON DELETE RESTRICT ON UPDATE CASCADE
  );
  CREATE UNIQUE INDEX IF NOT EXISTS "EquipoProduccionMiembro_equipoId_trabajadorId_key"
    ON public."EquipoProduccionMiembro" ("equipoId", "trabajadorId");
  CREATE INDEX IF NOT EXISTS "EquipoProduccionMiembro_trabajadorId_idx" ON public."EquipoProduccionMiembro" ("trabajadorId");

  -- Las tablas nuevas no se exponen por la API pública de Supabase: RLS activo y sin acceso para anon/authenticated.
  -- El backend usa el dueño de las tablas; los roles de la app (si existen) reciben acceso explícito.
  ALTER TABLE public."ProduccionParticipante" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public."EquipoProduccion" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public."EquipoProduccionMiembro" ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE public."ProduccionParticipante", public."EquipoProduccion", public."EquipoProduccionMiembro" FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public."ProduccionParticipante", public."EquipoProduccion", public."EquipoProduccionMiembro" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public."ProduccionParticipante", public."EquipoProduccion", public."EquipoProduccionMiembro" FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_write') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public."ProduccionParticipante", public."EquipoProduccion", public."EquipoProduccionMiembro" TO app_write;
    DROP POLICY IF EXISTS participante_backend ON public."ProduccionParticipante";
    CREATE POLICY participante_backend ON public."ProduccionParticipante" FOR ALL TO app_write USING (true) WITH CHECK (true);
    DROP POLICY IF EXISTS equipo_backend ON public."EquipoProduccion";
    CREATE POLICY equipo_backend ON public."EquipoProduccion" FOR ALL TO app_write USING (true) WITH CHECK (true);
    DROP POLICY IF EXISTS equipo_miembro_backend ON public."EquipoProduccionMiembro";
    CREATE POLICY equipo_miembro_backend ON public."EquipoProduccionMiembro" FOR ALL TO app_write USING (true) WITH CHECK (true);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_read') THEN
    GRANT SELECT ON public."ProduccionParticipante", public."EquipoProduccion", public."EquipoProduccionMiembro" TO app_read;
    DROP POLICY IF EXISTS participante_lectura ON public."ProduccionParticipante";
    CREATE POLICY participante_lectura ON public."ProduccionParticipante" FOR SELECT TO app_read USING (true);
    DROP POLICY IF EXISTS equipo_lectura ON public."EquipoProduccion";
    CREATE POLICY equipo_lectura ON public."EquipoProduccion" FOR SELECT TO app_read USING (true);
    DROP POLICY IF EXISTS equipo_miembro_lectura ON public."EquipoProduccionMiembro";
    CREATE POLICY equipo_miembro_lectura ON public."EquipoProduccionMiembro" FOR SELECT TO app_read USING (true);
  END IF;
END
$migration$;
