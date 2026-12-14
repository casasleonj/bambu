-- #1224: el sobrante de un cobro en ruta queda como saldo a favor del cliente y debe seguir contando en el cuadre del
-- repartidor. Aditiva e idempotente: dos columnas NULL en "IngresoSaldoFavor" (NULL = cobro de oficina o dato
-- anterior), sus llaves foráneas y un índice. No reescribe ningún dato y el código anterior sigue funcionando.
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  ALTER TABLE public."IngresoSaldoFavor" ADD COLUMN IF NOT EXISTS "embarqueId" TEXT;
  ALTER TABLE public."IngresoSaldoFavor" ADD COLUMN IF NOT EXISTS "recibidoPorId" TEXT;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."IngresoSaldoFavor"'::regclass AND conname = 'IngresoSaldoFavor_embarqueId_fkey') THEN
    ALTER TABLE public."IngresoSaldoFavor" ADD CONSTRAINT "IngresoSaldoFavor_embarqueId_fkey" FOREIGN KEY ("embarqueId")
      REFERENCES public."Embarque"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."IngresoSaldoFavor"'::regclass AND conname = 'IngresoSaldoFavor_recibidoPorId_fkey') THEN
    ALTER TABLE public."IngresoSaldoFavor" ADD CONSTRAINT "IngresoSaldoFavor_recibidoPorId_fkey" FOREIGN KEY ("recibidoPorId")
      REFERENCES public."Trabajador"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  CREATE INDEX IF NOT EXISTS "IngresoSaldoFavor_embarqueId_idx" ON public."IngresoSaldoFavor" ("embarqueId");
END
$migration$;
