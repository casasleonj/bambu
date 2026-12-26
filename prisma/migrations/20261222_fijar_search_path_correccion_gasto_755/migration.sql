-- Asesor de seguridad de Supabase (lint 0011 function_search_path_mutable), aviso nuevo tras #755.
-- Fija search_path vacío en la función del trigger "CorreccionGasto_inmutable". Su cuerpo solo
-- hace RAISE EXCEPTION, sin nombres de tablas ni funciones, así que no depende de search_path.
-- Mismo patrón que 20261212_fijar_search_path_funciones_trigger.
-- Idempotente: ALTER FUNCTION ... SET puede repetirse. No toca datos ni el esquema de tablas.
-- Reversión: ALTER FUNCTION public.correccion_gasto_inmutable_755() RESET search_path;
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  ALTER FUNCTION public.correccion_gasto_inmutable_755() SET search_path = '';
END
$migration$;
