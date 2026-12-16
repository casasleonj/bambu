BEGIN;
SET LOCAL search_path = public, pg_catalog;
-- #755: expansión aditiva. No modifica Gasto ni CierreDia; sin backfill.
CREATE TABLE IF NOT EXISTS "CorreccionGasto" (
 "id" TEXT NOT NULL PRIMARY KEY, "gastoId" TEXT NOT NULL,
 "revision" INTEGER NOT NULL CHECK ("revision" > 0),
 "tipo" VARCHAR(20) NOT NULL CHECK ("tipo" IN ('IMPORTE','MEDIO','ANULAR')),
 "montoAnterior" DECIMAL(10,2) NOT NULL CHECK ("montoAnterior" >= 0),
 "montoNuevo" DECIMAL(10,2) NOT NULL CHECK ("montoNuevo" >= 0),
 "metodoAnterior" "MetodoPago", "metodoNuevo" "MetodoPago",
 "anuladoAnterior" BOOLEAN NOT NULL, "anuladoNuevo" BOOLEAN NOT NULL,
 "motivo" VARCHAR(450) NOT NULL, "evidencia" VARCHAR(500) NOT NULL,
 "autorizadoPorId" TEXT NOT NULL, "solicitudId" TEXT NOT NULL,
 "solicitudHuella" VARCHAR(64) NOT NULL, "versionGasto" INTEGER NOT NULL,
 "huellaOriginal" VARCHAR(64) NOT NULL,
 "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "CorreccionGasto_gastoId_fkey" FOREIGN KEY ("gastoId") REFERENCES "Gasto"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "CorreccionGasto_autorizadoPorId_fkey" FOREIGN KEY ("autorizadoPorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CONSTRAINT "CorreccionGasto_anulado_cero" CHECK (NOT "anuladoNuevo" OR "montoNuevo" = 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "CorreccionGasto_solicitudId_key" ON "CorreccionGasto"("solicitudId");
CREATE UNIQUE INDEX IF NOT EXISTS "CorreccionGasto_gastoId_revision_key" ON "CorreccionGasto"("gastoId","revision");
CREATE INDEX IF NOT EXISTS "CorreccionGasto_gastoId_createdAt_idx" ON "CorreccionGasto"("gastoId","createdAt");
CREATE INDEX IF NOT EXISTS "CorreccionGasto_createdAt_idx" ON "CorreccionGasto"("createdAt");
-- También valida una instalación de esquema de desarrollo; repetir no duplica constraints.
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"CorreccionGasto"'::regclass AND conname='CorreccionGasto_revision_check') THEN ALTER TABLE "CorreccionGasto" ADD CONSTRAINT "CorreccionGasto_revision_check" CHECK (revision>0); END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"CorreccionGasto"'::regclass AND conname='CorreccionGasto_tipo_check') THEN ALTER TABLE "CorreccionGasto" ADD CONSTRAINT "CorreccionGasto_tipo_check" CHECK (tipo IN ('IMPORTE','MEDIO','ANULAR')); END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"CorreccionGasto"'::regclass AND conname='CorreccionGasto_montoAnterior_check') THEN ALTER TABLE "CorreccionGasto" ADD CONSTRAINT "CorreccionGasto_montoAnterior_check" CHECK ("montoAnterior">=0); END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"CorreccionGasto"'::regclass AND conname='CorreccionGasto_montoNuevo_check') THEN ALTER TABLE "CorreccionGasto" ADD CONSTRAINT "CorreccionGasto_montoNuevo_check" CHECK ("montoNuevo">=0); END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"CorreccionGasto"'::regclass AND conname='CorreccionGasto_anulado_cero') THEN ALTER TABLE "CorreccionGasto" ADD CONSTRAINT "CorreccionGasto_anulado_cero" CHECK (NOT "anuladoNuevo" OR "montoNuevo"=0); END IF;
END $$;
-- Solo el servidor de aplicación: no exponer evidencia personal por PostgREST.
ALTER TABLE "CorreccionGasto" ENABLE ROW LEVEL SECURITY;
-- Revoca los privilegios por defecto del schema público; RLS no aplica a TRUNCATE.
REVOKE ALL PRIVILEGES ON TABLE "CorreccionGasto" FROM PUBLIC;
DO $revoca_roles$
DECLARE rol text;
BEGIN
 FOR rol IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
   EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE "CorreccionGasto" FROM %I', rol);
 END LOOP;
END $revoca_roles$;
CREATE OR REPLACE FUNCTION "correccion_gasto_inmutable_755"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Las correcciones de gastos son inmutables; registre una nueva revisión'; END;
$$;
DROP TRIGGER IF EXISTS "CorreccionGasto_inmutable" ON "CorreccionGasto";
CREATE TRIGGER "CorreccionGasto_inmutable" BEFORE UPDATE OR DELETE ON "CorreccionGasto"
FOR EACH ROW EXECUTE FUNCTION "correccion_gasto_inmutable_755"();

-- El rol privado de Prisma puede leer/insertar; los roles públicos no reciben políticas.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='app_write') THEN
   GRANT SELECT, INSERT ON "CorreccionGasto" TO app_write;
   IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename='CorreccionGasto' AND schemaname=current_schema() AND policyname='CorreccionGasto_servidor') THEN
     CREATE POLICY "CorreccionGasto_servidor" ON "CorreccionGasto" FOR ALL TO app_write USING (true) WITH CHECK (true);
   END IF;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"CorreccionGasto"'::regclass AND conname='CorreccionGasto_estado_importe') THEN
   ALTER TABLE "CorreccionGasto" ADD CONSTRAINT "CorreccionGasto_estado_importe" CHECK (("anuladoNuevo" AND "montoNuevo"=0) OR (NOT "anuladoNuevo" AND "montoNuevo">0));
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"CorreccionGasto"'::regclass AND conname='CorreccionGasto_medio_operativo') THEN
   ALTER TABLE "CorreccionGasto" ADD CONSTRAINT "CorreccionGasto_medio_operativo" CHECK ("metodoNuevo" IS NULL OR "metodoNuevo" IN ('EFECTIVO','NEQUI','DAVIPLATA','TRANSFERENCIA'));
 END IF;
END $$;

COMMIT;
