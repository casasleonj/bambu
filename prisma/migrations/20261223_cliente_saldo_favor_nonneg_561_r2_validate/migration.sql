-- #561 · R2 (VALIDATE) — `chk_cliente_saldo_favor_nonneg`: `Cliente.saldoFavor >= 0`.
--
-- Fase 2 de 2. Corre en OTRA transacción que R1
-- (`20261223_cliente_saldo_favor_nonneg_561_r1_add`), precisamente para que
-- el `ACCESS EXCLUSIVE` que toma `ADD CONSTRAINT` ya se haya liberado antes
-- de que empiece el escaneo de la validación.
--
-- BLOQUEOS (PostgreSQL 17)
-- ---------------------------------------------------------------------------
-- `ADD CONSTRAINT ... NOT VALID` → `ACCESS EXCLUSIVE` (breve; no escanea).
-- `VALIDATE CONSTRAINT`         → `ShareUpdateExclusive` (escanea la tabla;
--                                    no bloquea escrituras nuevas).
-- Nota de los docs: `ALTER TABLE` toma `ACCESS EXCLUSIVE` salvo que la
-- subforma indique otra cosa, y con varios subcomandos se toma el más
-- estricto. Por eso las dos fases NO pueden compartir una transacción:
-- juntas, el `ACCESS EXCLUSIVE` del `ADD` quedaría retenido durante todo el
-- `VALIDATE`.
--
-- Idempotente:
--  * `VALIDATE CONSTRAINT` sobre una restricción ya validada es no-op.
--  * Si la restricción no existe, esta migración falla (R2 depende de R1).
--  * Si existe con OTRA definición, falla explícitamente sin modificarla.
--
-- DATOS LEGADOS NEGATIVOS
-- ---------------------------------------------------------------------------
-- Si alguna fila tiene `"saldoFavor" < 0`, `VALIDATE CONSTRAINT` falla con
-- SQLSTATE 23514 (check_violation) y la migración se detiene. NO corrige
-- datos: la corrección del dato es una decisión de negocio y se trata por
-- separado (preflight agregado autorizado a futuro; no se ejecuta en
-- producción sin autorización expresa).

DO $migration$
DECLARE
  definicion_esperada constant text := '("saldoFavor" >= (0)::numeric)';
  definicion_actual   text;
  existen             boolean;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  SELECT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public."Cliente"'::regclass
      AND conname = 'chk_cliente_saldo_favor_nonneg'
  ) INTO existen;

  IF NOT existen THEN
    RAISE EXCEPTION
      'chk_cliente_saldo_favor_nonneg no existe en public."Cliente". Aplique antes la fase R1 (20261223_cliente_saldo_favor_nonneg_561_r1_add).'
      USING ERRCODE = 'undefined_object';
  END IF;

  SELECT CASE WHEN contype = 'c' AND NOT connoinherit
      THEN pg_get_expr(conbin, conrelid) ELSE pg_get_constraintdef(oid) END
    INTO definicion_actual
  FROM pg_constraint
  WHERE conrelid = 'public."Cliente"'::regclass
    AND conname = 'chk_cliente_saldo_favor_nonneg';

  IF definicion_actual IS DISTINCT FROM definicion_esperada THEN
    RAISE EXCEPTION
      'chk_cliente_saldo_favor_nonneg existe en public."Cliente" con otra definición (%). Se esperaba %. No se modifica: revise manualmente.',
      definicion_actual, definicion_esperada
      USING ERRCODE = 'check_violation';
  END IF;

  -- Falla (SQLSTATE 23514) si hay filas con saldo negativo; no las corrige.
  ALTER TABLE public."Cliente"
    VALIDATE CONSTRAINT chk_cliente_saldo_favor_nonneg;
END
$migration$;
