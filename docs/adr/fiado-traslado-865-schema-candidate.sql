-- Candidate only: deliberately outside prisma/migrations.
-- Do not execute until all readers/writers and payroll gates are compatible.
BEGIN;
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
COMMIT;
