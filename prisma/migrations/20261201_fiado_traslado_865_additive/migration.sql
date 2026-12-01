BEGIN;
-- #865 additive migration; activation remains blocked by legacy balance CHECK.
-- No nonzero transfer is permitted by this migration.

ALTER TABLE "Pedido" ADD COLUMN "totalTrasladado" DECIMAL(10,2) NOT NULL DEFAULT 0;
ALTER TABLE "Pedido" ADD CONSTRAINT chk_pedido_traslado_balance
  CHECK ("totalTrasladado" >= 0 AND "totalPagado" >= 0
    AND saldo = total - "totalPagado" - "totalTrasladado") NOT VALID;
ALTER TABLE "Pedido" VALIDATE CONSTRAINT chk_pedido_traslado_balance;
CREATE TABLE "FiadoTraslado" (
  id TEXT PRIMARY KEY,
  "pedidoId" TEXT NOT NULL UNIQUE REFERENCES "Pedido"(id) ON DELETE RESTRICT,
  "caseId" TEXT NOT NULL UNIQUE REFERENCES "ResponsibilityCase"(id) ON DELETE RESTRICT,
  "debtId" TEXT NOT NULL UNIQUE REFERENCES "DeudaTrabajador"(id) ON DELETE RESTRICT,
  "workerId" TEXT NOT NULL REFERENCES "Trabajador"(id) ON DELETE RESTRICT,
  "actorId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "authorizerId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "requestKey" TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL,
  motivo TEXT NOT NULL CHECK (length(btrim(motivo)) > 0),
  monto DECIMAL(10,2) NOT NULL CHECK (monto > 0),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Existing CHECK intentionally remains: nonzero transfers cannot be activated.
-- A later coordinated activation migration must replace the old constraint,
-- after compatibility and actual production constraint inventory are verified.


-- Cross-entity integrity.
-- No activation.

ALTER TABLE "ResponsibilityCase" ADD CONSTRAINT uq_865_case_identity UNIQUE (id, "pedidoId", "trabajadorId");
ALTER TABLE "DeudaTrabajador" ADD CONSTRAINT uq_865_debt_identity UNIQUE (id, "pedidoId", "trabajadorId");
ALTER TABLE "FiadoTraslado"
  ADD CONSTRAINT fk_865_case_identity FOREIGN KEY ("caseId", "pedidoId", "workerId")
    REFERENCES "ResponsibilityCase"(id, "pedidoId", "trabajadorId") ON DELETE RESTRICT,
  ADD CONSTRAINT fk_865_debt_identity FOREIGN KEY ("debtId", "pedidoId", "workerId")
    REFERENCES "DeudaTrabajador"(id, "pedidoId", "trabajadorId") ON DELETE RESTRICT,
  ADD CONSTRAINT chk_865_request_key CHECK (length(btrim("requestKey")) BETWEEN 1 AND 256),
  ADD CONSTRAINT chk_865_fingerprint CHECK (length(btrim(fingerprint)) > 0);
-- These composite references also prevent reassignment of a committed case/debt.
-- The adapter must additionally verify amount, case state/type, active authorization,
-- evidence, and the exact balance under CARTERA then PEDIDO locks.


COMMIT;
