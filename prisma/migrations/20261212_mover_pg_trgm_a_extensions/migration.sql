-- Asesor de seguridad de Supabase (lint 0014 extension_in_public).
-- Mueve pg_trgm de public a extensions, solo donde existe el esquema extensions (Supabase).
-- En un Postgres sin ese esquema (local, CI) no mueve nada y pg_trgm sigue en public.
-- La app conecta como postgres y su DATABASE_URL no fija ?schema=, así que usa el search_path
-- del rol ("$user", public, extensions): `<%` y word_similarity sin esquema siguen resolviendo.
-- search_clientes fija su propio search_path: se le agrega extensions (inocuo si no existe).
-- Probado en producción el 12-12-2026 dentro de una transacción revertida.
-- Idempotente. Reversión:
--   ALTER EXTENSION pg_trgm SET SCHEMA public;
--   ALTER FUNCTION public.search_clientes(text, integer) SET search_path = public, pg_catalog;
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  ALTER FUNCTION public.search_clientes(text, integer) SET search_path = public, extensions, pg_catalog;
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions')
     AND EXISTS (
       SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
       WHERE e.extname = 'pg_trgm' AND n.nspname = 'public'
     ) THEN
    ALTER EXTENSION pg_trgm SET SCHEMA extensions;
  END IF;
END
$migration$;
