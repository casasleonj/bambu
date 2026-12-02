-- Candidate companion to fiado-traslado-865-schema-candidate.sql.
-- No production migration or activation.
BEGIN;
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
