BEGIN;
SET LOCAL search_path = public, pg_catalog;
-- Solo expansión: no une, borra ni modifica perfiles/operaciones del legado.
LOCK TABLE "Cliente" IN SHARE ROW EXCLUSIVE MODE;

CREATE OR REPLACE FUNCTION public.cliente_telefono_clave_759(text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog AS $f$
 WITH d AS (SELECT regexp_replace($1, '[^0-9]', '', 'g') AS n)
 SELECT CASE WHEN n='' THEN NULL WHEN n ~ '^0057[0-9]{10}$' THEN substr(n,3)
 WHEN length(n) BETWEEN 7 AND 10 AND left(n,2)<>'57' THEN '57'||n ELSE n END FROM d;
$f$;

CREATE TABLE IF NOT EXISTS "ClienteTelefonoReserva" (
 telefono text PRIMARY KEY, "clienteId" text, version bigint NOT NULL DEFAULT 0
);
INSERT INTO "ClienteTelefonoReserva"(telefono,"clienteId")
 SELECT public.cliente_telefono_clave_759(telefono), CASE WHEN count(*)=1 THEN min(id) ELSE NULL END
 FROM "Cliente" WHERE id<>'CONSUMIDOR_FINAL' AND public.cliente_telefono_clave_759(telefono) IS NOT NULL
 GROUP BY public.cliente_telefono_clave_759(telefono) ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.cliente_reservar_telefono_759()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $f$
DECLARE clave text; anterior text; titular text;
BEGIN
 IF NEW.id='CONSUMIDOR_FINAL' THEN RETURN NEW; END IF;
 clave:=public.cliente_telefono_clave_759(NEW.telefono);
 IF TG_OP='UPDATE' THEN
   anterior:=public.cliente_telefono_clave_759(OLD.telefono);
   IF clave IS NOT DISTINCT FROM anterior THEN RETURN NEW; END IF;
 END IF;
 IF clave IS NULL THEN RETURN NEW; END IF;
 INSERT INTO public."ClienteTelefonoReserva"(telefono,"clienteId") VALUES(clave,NEW.id)
 ON CONFLICT(telefono) DO UPDATE SET version="ClienteTelefonoReserva".version+1
 RETURNING "clienteId" INTO titular;
 IF titular IS DISTINCT FROM NEW.id THEN
   RAISE EXCEPTION 'CLIENTE_TELEFONO_DUPLICADO' USING ERRCODE='P0759',
    CONSTRAINT='Cliente_telefono_unico_759', TABLE='Cliente', COLUMN='telefono';
 END IF;
 RETURN NEW;
END;
$f$;

CREATE OR REPLACE FUNCTION public.cliente_liberar_telefono_759()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $f$
DECLARE clave text; cantidad bigint; titular text;
BEGIN
 IF OLD.id='CONSUMIDOR_FINAL' THEN RETURN NULL; END IF;
 clave:=public.cliente_telefono_clave_759(OLD.telefono);
 IF clave IS NULL OR (TG_OP='UPDATE' AND clave IS NOT DISTINCT FROM public.cliente_telefono_clave_759(NEW.telefono)) THEN RETURN NULL; END IF;
 -- La escritura de versión serializa también DELETE/cambio de número. Bajo
 -- REPEATABLE READ una revisión obsoleta aborta, nunca libera una reserva ajena.
 UPDATE public."ClienteTelefonoReserva" SET version=version+1 WHERE telefono=clave;
 SELECT count(*),min(id) INTO cantidad,titular FROM public."Cliente" c
 WHERE c.id<>'CONSUMIDOR_FINAL' AND public.cliente_telefono_clave_759(c.telefono)=clave;
 IF cantidad=0 THEN DELETE FROM public."ClienteTelefonoReserva" WHERE telefono=clave;
 ELSE UPDATE public."ClienteTelefonoReserva" SET "clienteId"=CASE WHEN cantidad=1 THEN titular ELSE NULL END WHERE telefono=clave;
 END IF;
 RETURN NULL;
END;
$f$;

DROP TRIGGER IF EXISTS cliente_reservar_telefono_759 ON "Cliente";
-- AFTER evita reservar el teléfono de la rama CREATE de un upsert que
-- finalmente solo edita otro campo de una ficha existente. El rechazo sigue
-- revirtiendo la escritura completa antes de que otra transacción la vea.
CREATE TRIGGER cliente_reservar_telefono_759 AFTER INSERT OR UPDATE OF telefono ON "Cliente"
 FOR EACH ROW EXECUTE FUNCTION public.cliente_reservar_telefono_759();
DROP TRIGGER IF EXISTS cliente_liberar_telefono_759 ON "Cliente";
CREATE TRIGGER cliente_liberar_telefono_759 AFTER DELETE OR UPDATE OF telefono ON "Cliente"
 FOR EACH ROW EXECUTE FUNCTION public.cliente_liberar_telefono_759();
CREATE INDEX IF NOT EXISTS "Cliente_telefono_clave_idx_759" ON "Cliente"(public.cliente_telefono_clave_759(telefono));

CREATE TABLE IF NOT EXISTS "ClienteUnificacion" (
 "origenId" text PRIMARY KEY, "destinoId" text NOT NULL,
 "offlineIdOrigen" text UNIQUE, "operacionId" text NOT NULL,
 "perfilOrigen" jsonb NOT NULL, relaciones jsonb NOT NULL, motivo varchar(450) NOT NULL,
 "autorId" text NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "ClienteUnificacion_destinoId_fkey" FOREIGN KEY("destinoId") REFERENCES "Cliente"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "ClienteUnificacion_autorId_fkey" FOREIGN KEY("autorId") REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "ClienteUnificacion_distintos" CHECK("origenId"<>"destinoId")
);
DO $check$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='ClienteUnificacion_distintos' AND conrelid='public."ClienteUnificacion"'::regclass) THEN
  ALTER TABLE "ClienteUnificacion" ADD CONSTRAINT "ClienteUnificacion_distintos" CHECK("origenId"<>"destinoId");
 END IF;
END;
$check$;
CREATE INDEX IF NOT EXISTS "ClienteUnificacion_destinoId_idx" ON "ClienteUnificacion"("destinoId");
CREATE INDEX IF NOT EXISTS "ClienteUnificacion_operacionId_idx" ON "ClienteUnificacion"("operacionId");
CREATE OR REPLACE FUNCTION public.cliente_unificacion_inmutable_759()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $f$
BEGIN RAISE EXCEPTION 'La evidencia de unificación no se modifica ni elimina'; END;
$f$;
DROP TRIGGER IF EXISTS cliente_unificacion_inmutable_759 ON "ClienteUnificacion";
CREATE TRIGGER cliente_unificacion_inmutable_759 BEFORE UPDATE OR DELETE ON "ClienteUnificacion"
 FOR EACH ROW EXECUTE FUNCTION public.cliente_unificacion_inmutable_759();

-- Un comando pendiente con un ID retirado requiere revisión; nunca cambiar
-- silenciosamente su comprador ni volver a crear el origen con otro canal.
CREATE OR REPLACE FUNCTION public.cliente_referencia_vigente_759()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $f$
BEGIN
 IF NEW."clienteId" IS NOT NULL AND EXISTS(SELECT 1 FROM public."ClienteUnificacion" u WHERE u."origenId"=NEW."clienteId") THEN
   RAISE EXCEPTION 'CLIENTE_UNIFICADO' USING ERRCODE='P1759';
 END IF;
 RETURN NEW;
END;
$f$;
DO $refs$
DECLARE r record;
BEGIN
 FOR r IN SELECT DISTINCT t.relname AS tabla FROM pg_constraint fk
 JOIN pg_class t ON t.oid=fk.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
 JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=ANY(fk.conkey)
 WHERE fk.contype='f' AND fk.confrelid='public."Cliente"'::regclass AND n.nspname='public'
 AND a.attname='clienteId'
 UNION SELECT unnest(ARRAY['PedidoSaldoFavorMovimiento','PlanParada']) LOOP
   EXECUTE format('DROP TRIGGER IF EXISTS cliente_referencia_vigente_759 ON public.%I',r.tabla);
   EXECUTE format('CREATE TRIGGER cliente_referencia_vigente_759 BEFORE INSERT OR UPDATE OF "clienteId" ON public.%I FOR EACH ROW EXECUTE FUNCTION public.cliente_referencia_vigente_759()',r.tabla);
 END LOOP;
END;
$refs$;
CREATE OR REPLACE FUNCTION public.cliente_retirado_759()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $f$
BEGIN
 IF EXISTS(SELECT 1 FROM public."ClienteUnificacion" u WHERE u."origenId"=NEW.id) THEN
   RAISE EXCEPTION 'CLIENTE_UNIFICADO' USING ERRCODE='P1759';
 END IF;
 RETURN NEW;
END;
$f$;
DROP TRIGGER IF EXISTS cliente_retirado_759 ON "Cliente";
CREATE TRIGGER cliente_retirado_759 BEFORE INSERT OR UPDATE ON "Cliente"
 FOR EACH ROW EXECUTE FUNCTION public.cliente_retirado_759();

ALTER TABLE "ClienteTelefonoReserva" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ClienteUnificacion" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "ClienteTelefonoReserva", "ClienteUnificacion" FROM PUBLIC;
DO $roles$
DECLARE rol text;
BEGIN
 FOR rol IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','app_read') LOOP
   EXECUTE format('REVOKE ALL ON TABLE "ClienteTelefonoReserva", "ClienteUnificacion" FROM %I',rol);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='app_write') THEN
   REVOKE ALL ON "ClienteTelefonoReserva", "ClienteUnificacion" FROM app_write;
   GRANT SELECT,INSERT,UPDATE,DELETE ON "ClienteTelefonoReserva" TO app_write;
   GRANT SELECT,INSERT ON "ClienteUnificacion" TO app_write;
   IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='ClienteTelefonoReserva' AND policyname='ClienteTelefonoReserva_servidor') THEN
     CREATE POLICY "ClienteTelefonoReserva_servidor" ON "ClienteTelefonoReserva" FOR ALL TO app_write USING(true) WITH CHECK(true);
   END IF;
   IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='ClienteUnificacion' AND policyname='ClienteUnificacion_servidor') THEN
     CREATE POLICY "ClienteUnificacion_servidor" ON "ClienteUnificacion" FOR ALL TO app_write USING(true) WITH CHECK(true);
   END IF;
 END IF;
END;
$roles$;
COMMIT;
