-- #570: el abono de una deuda del trabajador guarda con qué se pagó y quién lo registró; el efectivo entra a la caja del día.
-- Aditiva e idempotente: los abonos anteriores quedan con metodo NULL («sin medio») y no tocan ninguna caja pasada.
DO $migration$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);

  ALTER TABLE public."AbonoDeuda" ADD COLUMN IF NOT EXISTS "metodo" "MetodoPago";
  ALTER TABLE public."AbonoDeuda" ADD COLUMN IF NOT EXISTS "registradoPorId" TEXT;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AbonoDeuda_registradoPorId_fkey') THEN
    ALTER TABLE public."AbonoDeuda" ADD CONSTRAINT "AbonoDeuda_registradoPorId_fkey"
      FOREIGN KEY ("registradoPorId") REFERENCES public."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  CREATE INDEX IF NOT EXISTS "AbonoDeuda_fecha_metodo_idx" ON public."AbonoDeuda"("fecha", "metodo");
END
$migration$;
