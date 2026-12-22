-- Cambio de tarifa o rol que rige desde HOY (decisión del PO del 2026-12-19).
-- Solo reemplaza la función del trigger del historial de tarifas (#1010). Sin la marca de transacción
-- `bambu.tarifa_vigencia = 'HOY'` el comportamiento es idéntico al anterior (un CAMBIO rige mañana); así cualquier
-- otra escritura (scripts, SQL directo, clientes anteriores) conserva la regla de siempre.
-- Con la marca, el CAMBIO rige hoy. Si ese mismo día ya había otro cambio que regía mañana, se registra además la misma
-- versión para mañana (id mayor) para que mañana también rija el último cambio y no uno anterior.
-- Idempotente: CREATE OR REPLACE conserva dueño, permisos y el trigger existente. Aplicar dos veces es seguro.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE OR REPLACE FUNCTION public.capturar_tarifa_trabajador_1010() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $sql$
DECLARE instante timestamptz; fecha date; datos jsonb; origen text;
BEGIN
  datos := public.datos_tarifa_trabajador_1010(NEW);
  IF TG_OP='UPDATE' THEN
    IF datos=public.datos_tarifa_trabajador_1010(OLD) THEN RETURN NEW; END IF;
    origen:='CAMBIO';
  ELSE origen:='ALTA'; END IF;
  instante:=clock_timestamp();
  fecha:=(instante AT TIME ZONE 'America/Bogota')::date;
  IF origen='CAMBIO' THEN
    IF current_setting('bambu.tarifa_vigencia', true) IS DISTINCT FROM 'HOY' THEN
      fecha:=fecha+1;
    ELSIF EXISTS (SELECT 1 FROM public."ComisionTarifaVersion" v
                  WHERE v."ambito"='TRABAJADOR' AND v."trabajadorId"=NEW.id AND v."fechaVigencia">fecha) THEN
      INSERT INTO public."ComisionTarifaVersion" ("ambito","trabajadorId","fechaVigencia","registradoAt","origen","rolDb","datos")
      VALUES ('TRABAJADOR',NEW.id,fecha,instante,origen,current_user,datos);
      fecha:=fecha+1;
    END IF;
  END IF;
  INSERT INTO public."ComisionTarifaVersion" ("ambito","trabajadorId","fechaVigencia","registradoAt","origen","rolDb","datos")
  VALUES ('TRABAJADOR',NEW.id,fecha,instante,origen,current_user,datos);
  RETURN NEW;
END $sql$;
COMMIT;
