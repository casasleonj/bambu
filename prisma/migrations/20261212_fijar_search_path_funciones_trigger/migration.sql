-- Asesor de seguridad de Supabase (lint 0011 function_search_path_mutable).
-- Fija search_path vacío en las 4 funciones de trigger. Sus cuerpos solo usan NEW/OLD/TG_OP
-- y casts a tipos de pg_catalog (siempre visible), así que no dependen de search_path.
-- Idempotente: ALTER FUNCTION ... SET puede repetirse. No toca datos ni esquema de tablas.
-- Reversión: ALTER FUNCTION <fn>() RESET search_path;
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  ALTER FUNCTION public.pedido_proteger_colision_historica()  SET search_path = '';
  ALTER FUNCTION public.embarque_proteger_colision_historica() SET search_path = '';
  ALTER FUNCTION public.impedir_mutacion_evidencia_comision() SET search_path = '';
  ALTER FUNCTION public.fn_pedido_trasladado_inmutable_865()  SET search_path = '';
END
$migration$;
