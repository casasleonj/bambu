-- #865 F2b: migración aditiva e idempotente del traslado de fiado por pedido. SIN ACTIVACIÓN.
-- Bloqueo explícito en la propia base, independiente de los CHECK antiguos de Pedido (que el CI no
-- instala): chk_*_inactivo_865 impiden cualquier traslado no nulo. Una migración de activación
-- posterior, separada y revisada, deberá retirarlos tras inventariar los CHECK reales de producción.
BEGIN;

ALTER TABLE public."Pedido" ADD COLUMN IF NOT EXISTS "totalTrasladado" DECIMAL(10,2) NOT NULL DEFAULT 0;

-- La invariante total = pagado + saldo + trasladado NO se instala aquí: la define la migración de
-- activación, junto con el reemplazo de los CHECK antiguos (#715). Hoy rige chk_pedido_traslado_inactivo_865.

CREATE TABLE IF NOT EXISTS public."FiadoTraslado" (
  id TEXT PRIMARY KEY,
  "pedidoId" TEXT NOT NULL UNIQUE REFERENCES public."Pedido"(id) ON DELETE RESTRICT,
  "caseId" TEXT NOT NULL UNIQUE REFERENCES public."ResponsibilityCase"(id) ON DELETE RESTRICT,
  "debtId" TEXT NOT NULL UNIQUE REFERENCES public."DeudaTrabajador"(id) ON DELETE RESTRICT,
  "workerId" TEXT NOT NULL REFERENCES public."Trabajador"(id) ON DELETE RESTRICT,
  "actorId" TEXT NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  "authorizerId" TEXT NOT NULL REFERENCES public."User"(id) ON DELETE RESTRICT,
  "requestKey" TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL,
  motivo TEXT NOT NULL CHECK (length(btrim(motivo)) > 0),
  monto DECIMAL(10,2) NOT NULL CHECK (monto > 0),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Integridad entre entidades: caso, deuda, pedido y trabajador deben coincidir.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_865_case_identity') THEN
    ALTER TABLE public."ResponsibilityCase"
      ADD CONSTRAINT uq_865_case_identity UNIQUE (id, "pedidoId", "trabajadorId");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_865_debt_identity') THEN
    ALTER TABLE public."DeudaTrabajador"
      ADD CONSTRAINT uq_865_debt_identity UNIQUE (id, "pedidoId", "trabajadorId");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_865_case_identity') THEN
    ALTER TABLE public."FiadoTraslado" ADD CONSTRAINT fk_865_case_identity
      FOREIGN KEY ("caseId", "pedidoId", "workerId")
      REFERENCES public."ResponsibilityCase"(id, "pedidoId", "trabajadorId") ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_865_debt_identity') THEN
    ALTER TABLE public."FiadoTraslado" ADD CONSTRAINT fk_865_debt_identity
      FOREIGN KEY ("debtId", "pedidoId", "workerId")
      REFERENCES public."DeudaTrabajador"(id, "pedidoId", "trabajadorId") ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_865_request_key') THEN
    ALTER TABLE public."FiadoTraslado" ADD CONSTRAINT chk_865_request_key
      CHECK (length(btrim("requestKey")) BETWEEN 1 AND 256);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_865_fingerprint') THEN
    ALTER TABLE public."FiadoTraslado" ADD CONSTRAINT chk_865_fingerprint
      CHECK (length(btrim(fingerprint)) > 0);
  END IF;
END $$;

-- Bloqueo explícito de activación (#865): ninguna fila de traslado ni monto trasladado hasta la activación.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pedido_traslado_inactivo_865') THEN
    ALTER TABLE public."Pedido" ADD CONSTRAINT chk_pedido_traslado_inactivo_865
      CHECK ("totalTrasladado" = 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_fiado_traslado_inactivo_865') THEN
    ALTER TABLE public."FiadoTraslado" ADD CONSTRAINT chk_fiado_traslado_inactivo_865
      CHECK (false) NOT VALID;
  END IF;
END $$;
ALTER TABLE public."Pedido" VALIDATE CONSTRAINT chk_pedido_traslado_inactivo_865;

COMMIT;
