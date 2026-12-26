-- #561 · R1 (ADD) — `chk_cliente_saldo_favor_nonneg`: `Cliente.saldoFavor >= 0`.
--
-- Fase 1 de 2. Esta migración SOLO agrega la restricción en estado
-- `NOT VALID`; NO escanea la tabla. La fase 2 (VALIDATE) vive en la
-- migración siguiente `20261223_cliente_saldo_favor_nonneg_561_r2_validate`
-- y corre en OTRA transacción.
--
-- POR QUÉ DOS MIGRACIONES Y NO UN `DO` CON AMBAS FASES
-- ---------------------------------------------------------------------------
-- En PostgreSQL, `ALTER TABLE` toma `ACCESS EXCLUSIVE` salvo que la
-- subforma indique otra cosa, y "cuando se dan múltiples subcomandos, el
-- lock tomado es el más estricto que requiera cualquiera de ellos"
-- (PostgreSQL 17, `ALTER TABLE`, descripción general).
-- `ADD CONSTRAINT ... NOT VALID` toma `ACCESS EXCLUSIVE` (breve, no escanea)
-- y `VALIDATE CONSTRAINT` toma `ShareUpdateExclusive` (escanea la tabla).
--
-- Si ambas fases van en el MISMO bloque `DO`, son una sola transacción: el
-- `ACCESS EXCLUSIVE` del `ADD` sigue retenido mientras corre el escaneo del
-- `VALIDATE`, y la tabla queda bloqueada para escrituras durante toda la
-- validación. Eso anula exactamente el beneficio del patrón de dos pasos.
-- Separarlas en dos migraciones (dos transacciones) sí libera el lock
-- fuerte antes de validar.
--
-- Aditiva e idempotente:
--  * NO modifica filas existentes ni corrige negativos históricos.
--  * Si la restricción ya existe con la MISMA definición, no hace nada.
--  * Si existe con OTRA definición, falla explícitamente (ver guard de
--    definición homónima abajo): nunca se redefine ni se relaja en silencio.
--
-- Definición canónica esperada (constante `DEFINICION_ESPERADA`):
--   ("saldoFavor" >= (0)::numeric)
-- La comparación se hace sobre `pg_get_expr(conbin, conrelid)`, que es la
-- forma canónica que PostgreSQL guarda en el catálogo: no depende de cómo se
-- escribió la expresión originalmente ni de espacios o comillas redundantes.
--
-- Preflight de solo lectura ANTES de aplicar en una base con datos (NO se
-- ejecuta desde la migración; queda como paso autorizado futuro, y no debe
-- correrse contra producción sin autorización expresa):
--   SELECT count(*) FILTER (WHERE "saldoFavor" < 0) AS negativos,
--          min("saldoFavor") AS minimo
--   FROM public."Cliente";

DO $migration$
DECLARE
  -- Expresión canónica verificada en PostgreSQL 17 con numeric(10,2).
  definicion_esperada constant text := '("saldoFavor" >= (0)::numeric)';
  definicion_actual   text;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public."Cliente"'::regclass
      AND conname = 'chk_cliente_saldo_favor_nonneg'
  ) THEN
    -- Ya existe: la definición debe ser exactamente la esperada. Si no lo es,
    -- se falla explícitamente en vez de modificarla (nunca relajar ni pisar).
    SELECT CASE WHEN contype = 'c' AND NOT connoinherit
      THEN pg_get_expr(conbin, conrelid) ELSE pg_get_constraintdef(oid) END
    INTO definicion_actual
    FROM pg_constraint
    WHERE conrelid = 'public."Cliente"'::regclass
      AND conname = 'chk_cliente_saldo_favor_nonneg';

    IF definicion_actual IS DISTINCT FROM definicion_esperada THEN
      RAISE EXCEPTION
        'chk_cliente_saldo_favor_nonneg ya existe en public."Cliente" con otra definición (%). Se esperaba %. No se modifica: revise manualmente.',
        definicion_actual, definicion_esperada
        USING ERRCODE = 'check_violation';
    END IF;

    -- Misma definición: la fase 1 ya está aplicada (no-op idempotente).
    RAISE NOTICE 'chk_cliente_saldo_favor_nonneg ya existe con la definición esperada; R1 no hace nada.';
    RETURN;
  END IF;

  -- No existe: se agrega en estado NOT VALID (no escanea la tabla).
  ALTER TABLE public."Cliente"
    ADD CONSTRAINT chk_cliente_saldo_favor_nonneg
    CHECK ("saldoFavor" >= 0) NOT VALID;

  RAISE NOTICE 'chk_cliente_saldo_favor_nonneg agregada en estado NOT VALID; falta R2 (VALIDATE).';
END
$migration$;
