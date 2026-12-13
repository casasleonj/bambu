-- #715: CHECK de dinero que producción tiene y una base creada con `prisma db push` no.
--
-- Por qué un archivo aparte y no las migraciones originales en la lista:
-- - 20260610_add_check_constraints hace ADD CONSTRAINT sin guarda: aplicada dos veces falla
--   (la base local se vuelve a migrar sin reset). No se edita: producción guarda su checksum
--   en _prisma_migrations y el preflight de migrate-deploy lo compara con el archivo.
-- - 20261101_pedido_saldo_favor_movimiento crea su CHECK dentro de CREATE TABLE IF NOT EXISTS;
--   `db push` ya creó la tabla, así que el CHECK nunca se agrega.
--
-- Misma definición y mismo nombre que esas migraciones (y que producción). Idempotente.
-- El test src/lib/__tests__/migraciones-sql-crudas.test.ts exige que cada CHECK de esas dos
-- migraciones esté aquí, y la prueba de integración checks-dinero-715 compara con producción.

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('Pedido',  'chk_pedido_saldo_nonneg',           'saldo >= 0'),
      ('Pedido',  'chk_pedido_montopagado_le_total',   '"totalPagado" <= total'),
      ('Pedido',  'chk_pedido_saldo_calc',             'saldo = total - "totalPagado"'),
      ('Pedido',  'chk_pedido_total_nonneg',           'total >= 0'),
      ('Pago',    'chk_pago_monto_pos',                'monto > 0'),
      ('Factura', 'chk_factura_saldo_nonneg',          'saldo >= 0'),
      ('Factura', 'chk_factura_montopagado_le_total',  '"montoPagado" <= total'),
      ('Factura', 'chk_factura_total_nonneg',          'total >= 0'),
      ('Abono',   'chk_abono_monto_pos',               'monto > 0'),
      ('PedidoSaldoFavorMovimiento', 'chk_saldo_favor_mov_monto_pos', '"monto" > 0')
    ) AS t(tabla, nombre, expr)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = r.nombre AND conrelid = format('%I', r.tabla)::regclass
    ) THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', r.tabla, r.nombre, r.expr);
    END IF;
  END LOOP;
END $$;
