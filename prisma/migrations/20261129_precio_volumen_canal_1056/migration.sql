-- #1056 (F2 de #1060) — canal por rango de precio + diario de versiones.
--
-- Aditiva e idempotente: el código anterior sigue funcionando con la base migrada mientras
-- todos los rangos estén en canal 'AMBOS' (el valor por defecto; comportamiento idéntico).
-- Sin carga de precios: la matriz de pacas la carga el PO por la administración de precios.
-- Si la tabla ya tuviera una columna "canal" con otros valores (base histórica distinta),
-- el CHECK falla a propósito y la migración se detiene sin tocar datos.
--
-- REVERSIÓN (orden obligatorio): 1) desactivar los rangos con canal <> 'AMBOS'
-- (UPDATE "PrecioVolumen" SET activo=false WHERE canal<>'AMBOS'); 2) revertir el código.
-- La columna y la tabla de versiones pueden quedar sin uso. No se borra ninguna fila.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public."PrecioVolumen" ADD COLUMN IF NOT EXISTS "canal" TEXT NOT NULL DEFAULT 'AMBOS';

DO $sql$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."PrecioVolumen"'::regclass AND conname='PrecioVolumen_canal_check') THEN
    ALTER TABLE public."PrecioVolumen" ADD CONSTRAINT "PrecioVolumen_canal_check" CHECK ("canal" IN ('AMBOS','PUNTO','DOMICILIO'));
  END IF;
END $sql$;

-- Un mismo (producto, canal, cantMin) no se repite; antes era (producto, cantMin).
CREATE UNIQUE INDEX IF NOT EXISTS "PrecioVolumen_productoId_canal_cantMin_key" ON public."PrecioVolumen" ("productoId","canal","cantMin");
DROP INDEX IF EXISTS public."PrecioVolumen_productoId_cantMin_key";

CREATE TABLE IF NOT EXISTS public."PrecioVolumenVersion" (
  "id"              BIGSERIAL PRIMARY KEY,
  "precioVolumenId" TEXT NOT NULL,
  "productoId"      TEXT NOT NULL,
  "canal"           TEXT NOT NULL,
  "cantMin"         INTEGER NOT NULL,
  "cantMax"         INTEGER,
  "precio"          DECIMAL(10,2) NOT NULL,
  "precioMinimo"    DECIMAL(10,2),
  "activo"          BOOLEAN NOT NULL,
  "origen"          TEXT NOT NULL,
  "registradoAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
  "rolDb"           TEXT NOT NULL,
  "usuarioId"       TEXT
);
CREATE INDEX IF NOT EXISTS "PrecioVolumenVersion_rango_idx" ON public."PrecioVolumenVersion" ("precioVolumenId","registradoAt","id");
CREATE INDEX IF NOT EXISTS "PrecioVolumenVersion_consulta_idx" ON public."PrecioVolumenVersion" ("productoId","canal","registradoAt");

DO $sql$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."PrecioVolumenVersion"'::regclass AND conname='PrecioVolumenVersion_precioVolumenId_fkey') THEN
    ALTER TABLE public."PrecioVolumenVersion" ADD CONSTRAINT "PrecioVolumenVersion_precioVolumenId_fkey"
      FOREIGN KEY ("precioVolumenId") REFERENCES public."PrecioVolumen"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."PrecioVolumenVersion"'::regclass AND conname='PrecioVolumenVersion_origen_check') THEN
    ALTER TABLE public."PrecioVolumenVersion" ADD CONSTRAINT "PrecioVolumenVersion_origen_check"
      CHECK ("origen" IN ('BASELINE','ALTA','CAMBIO','DESACTIVACION','REACTIVACION'));
  END IF;
END $sql$;

-- Estado actual como línea base (una sola vez; no certifica tarifas anteriores a esta fecha).
INSERT INTO public."PrecioVolumenVersion" ("precioVolumenId","productoId","canal","cantMin","cantMax","precio","precioMinimo","activo","origen","registradoAt","rolDb")
SELECT v."id", v."productoId", v."canal", v."cantMin", v."cantMax", v."precio", v."precioMinimo", v."activo", 'BASELINE', clock_timestamp(), current_user
FROM public."PrecioVolumen" v
WHERE NOT EXISTS (SELECT 1 FROM public."PrecioVolumenVersion" x WHERE x."precioVolumenId" = v."id");

-- Cada alta o cambio relevante deja una versión en la misma transacción. `app.user_id` lo fija la
-- aplicación con set_config(..., true); si no está, queda null (cambio hecho fuera de la app).
CREATE OR REPLACE FUNCTION public.capturar_precio_volumen_1056() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $sql$
DECLARE origen text; usuario text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    origen := 'ALTA';
  ELSE
    IF NEW."canal" IS NOT DISTINCT FROM OLD."canal" AND NEW."cantMin" IS NOT DISTINCT FROM OLD."cantMin"
       AND NEW."cantMax" IS NOT DISTINCT FROM OLD."cantMax" AND NEW."precio" IS NOT DISTINCT FROM OLD."precio"
       AND NEW."precioMinimo" IS NOT DISTINCT FROM OLD."precioMinimo" AND NEW."activo" IS NOT DISTINCT FROM OLD."activo" THEN
      RETURN NEW;
    END IF;
    origen := CASE WHEN OLD."activo" AND NOT NEW."activo" THEN 'DESACTIVACION'
                   WHEN NOT OLD."activo" AND NEW."activo" THEN 'REACTIVACION'
                   ELSE 'CAMBIO' END;
  END IF;
  usuario := NULLIF(current_setting('app.user_id', true), '');
  INSERT INTO public."PrecioVolumenVersion" ("precioVolumenId","productoId","canal","cantMin","cantMax","precio","precioMinimo","activo","origen","registradoAt","rolDb","usuarioId")
  VALUES (NEW."id", NEW."productoId", NEW."canal", NEW."cantMin", NEW."cantMax", NEW."precio", NEW."precioMinimo", NEW."activo", origen, clock_timestamp(), current_user, usuario);
  RETURN NEW;
END $sql$;
DROP TRIGGER IF EXISTS trg_capturar_precio_volumen_1056 ON public."PrecioVolumen";
CREATE TRIGGER trg_capturar_precio_volumen_1056 AFTER INSERT OR UPDATE ON public."PrecioVolumen"
FOR EACH ROW EXECUTE FUNCTION public.capturar_precio_volumen_1056();

-- El diario no se edita ni se borra (TRUNCATE de pruebas no dispara este trigger).
CREATE OR REPLACE FUNCTION public.impedir_mutacion_precio_volumen_version_1056() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $sql$
BEGIN RAISE EXCEPTION 'Las versiones de tarifa se conservan; registrar un cambio nuevo'; END $sql$;
DROP TRIGGER IF EXISTS trg_precio_volumen_version_inmutable_1056 ON public."PrecioVolumenVersion";
CREATE TRIGGER trg_precio_volumen_version_inmutable_1056 BEFORE UPDATE OR DELETE ON public."PrecioVolumenVersion"
FOR EACH ROW EXECUTE FUNCTION public.impedir_mutacion_precio_volumen_version_1056();

-- Misma postura que ComisionTarifaVersion (#1010): sin acceso por la API pública de Supabase.
ALTER TABLE public."PrecioVolumenVersion" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."PrecioVolumenVersion" FROM PUBLIC;
REVOKE ALL ON SEQUENCE public."PrecioVolumenVersion_id_seq" FROM PUBLIC;
REVOKE ALL ON FUNCTION public.capturar_precio_volumen_1056(), public.impedir_mutacion_precio_volumen_version_1056() FROM PUBLIC;
DO $sql$
DECLARE rol text;
BEGIN
  FOREACH rol IN ARRAY ARRAY['anon','authenticated','service_role','app_write','app_read'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=rol) THEN
      EXECUTE format('REVOKE ALL ON TABLE public."PrecioVolumenVersion" FROM %I',rol);
      EXECUTE format('REVOKE ALL ON SEQUENCE public."PrecioVolumenVersion_id_seq" FROM %I',rol);
      EXECUTE format('REVOKE ALL ON FUNCTION public.capturar_precio_volumen_1056(), public.impedir_mutacion_precio_volumen_version_1056() FROM %I',rol);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_write') THEN
    GRANT SELECT,INSERT ON public."PrecioVolumenVersion" TO app_write;
    GRANT USAGE ON SEQUENCE public."PrecioVolumenVersion_id_seq" TO app_write;
    DROP POLICY IF EXISTS precio_version_lectura_backend ON public."PrecioVolumenVersion";
    CREATE POLICY precio_version_lectura_backend ON public."PrecioVolumenVersion" FOR SELECT TO app_write USING (true);
    DROP POLICY IF EXISTS precio_version_insercion_trigger ON public."PrecioVolumenVersion";
    CREATE POLICY precio_version_insercion_trigger ON public."PrecioVolumenVersion" FOR INSERT TO app_write WITH CHECK (pg_trigger_depth()>0);
  END IF;
END $sql$;
COMMIT;
