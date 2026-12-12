-- #1203: corrige cobros que la oficina registró al entregar y que pagaron el pedido del día aunque el cliente
-- debía pedidos más antiguos. El dinero se reparte como lo haría el arreglo de #1203 (primero lo más antiguo).
--
-- Cómo se usa: en UNA sola sesión y UNA sola transacción, antes de este archivo se crean y llenan
--   plan_1203(caso, pago_id, cliente_id, pedido_dia_id, monto_pago, orden, pedido_viejo_id, saldo_viejo, monto)
--   param_1203(autorizado_por, motivo)
-- (ver plan-produccion.sql). Si cualquier dato cambió desde la simulación, se detiene con un error y no escribe nada.
--
-- Qué escribe, por cada cobro (append-only, mismo mecanismo que ADR-CORRECCION-MONETARIA-002):
--   1. Una corrección (CorreccionAbono, tipo FACTURA) anclada al pago original por lo que debió ir a deudas viejas.
--      El pago original NO se edita ni se borra. Recalcula pedido y factura del día y deja la REVERSION.
--   2. Por cada deuda vieja, un Pago con la MISMA hora de registro, medio, quién recibió y confirmación que el
--      original, su Abono espejo, la proyección PAGO y el recálculo de pedido y factura (lo que escribe «Cobrar fiado»).
--   3. Una fila de Historial con los valores antes y después.
-- La caja de cada día no cambia: la corrección resta en el día del pago y los pagos nuevos suman ese mismo día.

DO $$
DECLARE
  c RECORD; v RECORD; g RECORD; d RECORD; o RECORD; f RECORD; p RECORD;
  x NUMERIC; nuevo_pago TEXT; num_cor INT; num_abono BIGINT; marca TEXT;
  antes JSONB; despues JSONB; creados JSONB;
BEGIN
  SELECT * INTO p FROM param_1203;
  IF p.autorizado_por IS NULL OR NOT EXISTS (SELECT 1 FROM "User" WHERE id = p.autorizado_por) THEN
    RAISE EXCEPTION '1203: falta quien autoriza';
  END IF;

  FOR c IN SELECT DISTINCT caso, pago_id, cliente_id, pedido_dia_id, monto_pago FROM plan_1203 ORDER BY caso LOOP
    marca := 'correccion-1203:' || c.pago_id;

    -- Mismo orden de candados que el cobro: CARTERA del cliente, luego PEDIDO del día, luego las deudas por id.
    PERFORM pg_advisory_xact_lock(hashtextextended('CARTERA:' || c.cliente_id, 0));
    PERFORM pg_advisory_xact_lock(hashtextextended('PEDIDO:' || c.pedido_dia_id, 0));
    FOR v IN SELECT pedido_viejo_id FROM plan_1203 WHERE pago_id = c.pago_id ORDER BY pedido_viejo_id LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('PEDIDO:' || v.pedido_viejo_id, 0));
    END LOOP;
    PERFORM pg_advisory_xact_lock(hashtextextended('SECUENCIA:correccionAbono', 0));

    -- Guardas: todo debe estar exactamente como en la simulación.
    IF EXISTS (SELECT 1 FROM "CorreccionAbono" WHERE "correccionOfflineId" = marca) THEN
      RAISE EXCEPTION '1203 caso %: ya fue corregido', c.caso;
    END IF;
    SELECT * INTO g FROM "Pago" WHERE id = c.pago_id FOR UPDATE;
    IF NOT FOUND OR g."pedidoId" <> c.pedido_dia_id OR g.monto <> c.monto_pago OR g."regularizacionId" IS NOT NULL THEN
      RAISE EXCEPTION '1203 caso %: el pago cambió', c.caso;
    END IF;
    IF EXISTS (SELECT 1 FROM "Abono" WHERE "pagoOrigenId" = g.id) OR EXISTS (SELECT 1 FROM "CorreccionAbono" WHERE "pagoId" = g.id) THEN
      RAISE EXCEPTION '1203 caso %: el pago ya tiene abono o corrección', c.caso;
    END IF;
    SELECT * INTO d FROM "Pedido" WHERE id = c.pedido_dia_id FOR UPDATE;
    IF d."clienteId" <> c.cliente_id OR d."estadoEntrega" <> 'ENTREGADO' OR d.saldo <> 0 OR d."totalPagado" <> c.monto_pago
       OR (SELECT COALESCE(SUM(monto), 0) FROM "Pago" WHERE "pedidoId" = d.id) <> c.monto_pago THEN
      RAISE EXCEPTION '1203 caso %: el pedido del día cambió', c.caso;
    END IF;
    FOR v IN SELECT * FROM plan_1203 WHERE pago_id = c.pago_id ORDER BY orden LOOP
      SELECT * INTO o FROM "Pedido" WHERE id = v.pedido_viejo_id FOR UPDATE;
      IF NOT FOUND OR o."clienteId" <> c.cliente_id OR o."estadoEntrega" <> 'ENTREGADO' OR o.saldo <> v.saldo_viejo
         OR v.monto <= 0 OR v.monto > o.saldo OR (o.fecha, o.numero) >= (d.fecha, d.numero)
         OR EXISTS (SELECT 1 FROM "Pago" WHERE "pedidoId" = o.id AND "createdAt" > g."createdAt") THEN
        RAISE EXCEPTION '1203 caso %: la deuda #% cambió', c.caso, o.numero;
      END IF;
    END LOOP;
    -- Lo que queda en el pedido del día debe ser el resto del dinero (orden: lo más antiguo primero).
    SELECT SUM(monto) INTO x FROM plan_1203 WHERE pago_id = c.pago_id;
    IF x <= 0 OR x > c.monto_pago THEN RAISE EXCEPTION '1203 caso %: reparto inválido', c.caso; END IF;

    antes := jsonb_build_object('pedidoDia', jsonb_build_object('numero', d.numero, 'totalPagado', d."totalPagado", 'saldo', d.saldo, 'estadoPago', d."estadoPago"));
    creados := '[]'::jsonb;

    -- 1. Corrección anclada al pago original (no se toca el pago).
    SELECT COALESCE(MAX((regexp_match(numero, '(\d+)'))[1]::INT), 0) + 1 INTO num_cor FROM "CorreccionAbono";
    INSERT INTO "CorreccionAbono" (id, numero, "pagoId", tipo, "montoRevertido", motivo, "autorizadoPorId", "correccionOfflineId")
    VALUES (gen_random_uuid()::text, 'COR-' || lpad(num_cor::text, 5, '0'), g.id, 'FACTURA', x, p.motivo, p.autorizado_por, marca);
    UPDATE "Pedido" SET "totalPagado" = "totalPagado" - x, saldo = saldo + x,
      "estadoPago" = (CASE WHEN "totalPagado" - x >= total THEN 'PAGADO' WHEN "totalPagado" - x > 0 THEN 'PARCIAL' ELSE 'PENDIENTE' END)::"EstadoPago",
      "updatedAt" = now()
    WHERE id = d.id RETURNING * INTO d;
    INSERT INTO "ReceivableEntry" (id, "pedidoId", "facturaId", "clienteId", tipo, monto, "saldoResultante", "totalPagadoResultante", "offlineId")
    VALUES (gen_random_uuid()::text, d.id, (SELECT id FROM "Factura" WHERE "pedidoId" = d.id), c.cliente_id, 'REVERSION', x, d.saldo, d."totalPagado", marca);
    UPDATE "Factura" SET "montoPagado" = GREATEST(0, "montoPagado" - x), saldo = GREATEST(0, total - GREATEST(0, "montoPagado" - x)),
      estado = (CASE WHEN total - GREATEST(0, "montoPagado" - x) <= 0 THEN 'PAGADA' WHEN "montoPagado" - x > 0 THEN 'PARCIAL' ELSE 'EMITIDA' END)::"EstadoFactura",
      "updatedAt" = now()
    WHERE "pedidoId" = d.id;

    -- 2. El mismo dinero, en la misma hora de registro, a las deudas más antiguas.
    FOR v IN SELECT * FROM plan_1203 WHERE pago_id = c.pago_id ORDER BY orden LOOP
      nuevo_pago := gen_random_uuid()::text;
      INSERT INTO "Pago" (id, "pedidoId", metodo, monto, "offlineId", "createdAt", "ocurridoAt", "recibidoPorId", confirmacion, "confirmadoPorId", "confirmadoAt")
      VALUES (nuevo_pago, v.pedido_viejo_id, g.metodo, v.monto, marca, g."createdAt", g."ocurridoAt", g."recibidoPorId", g.confirmacion, g."confirmadoPorId", g."confirmadoAt");
      UPDATE "Pedido" SET "totalPagado" = "totalPagado" + v.monto, saldo = saldo - v.monto,
        "estadoPago" = (CASE WHEN "totalPagado" + v.monto >= total THEN 'PAGADO' WHEN "totalPagado" + v.monto > 0 THEN 'PARCIAL' ELSE 'PENDIENTE' END)::"EstadoPago",
        "updatedAt" = now()
      WHERE id = v.pedido_viejo_id RETURNING * INTO o;
      SELECT * INTO f FROM "Factura" WHERE "pedidoId" = o.id;
      INSERT INTO "ReceivableEntry" (id, "pedidoId", "facturaId", "clienteId", tipo, monto, "saldoResultante", "totalPagadoResultante", "offlineId")
      VALUES (gen_random_uuid()::text, o.id, f.id, c.cliente_id, 'PAGO', v.monto, o.saldo, o."totalPagado", marca);
      IF f.id IS NOT NULL THEN
        UPDATE "Factura" SET saldo = saldo - v.monto, "montoPagado" = "montoPagado" + v.monto,
          estado = (CASE WHEN saldo - v.monto <= 0 THEN 'PAGADA' WHEN "montoPagado" + v.monto > 0 THEN 'PARCIAL' ELSE 'EMITIDA' END)::"EstadoFactura",
          "updatedAt" = now()
        WHERE id = f.id;
        num_abono := nextval('abono_numero_seq');
        INSERT INTO "Abono" (id, numero, "facturaId", "clienteId", "pedidoId", monto, "metodoPago", fecha, "createdAt", "origenCobro", "pagoOrigenId")
        VALUES (gen_random_uuid()::text, 'ABO-' || lpad(num_abono::text, 5, '0'), f.id, c.cliente_id, o.id, v.monto, g.metodo::text,
                g."createdAt", g."createdAt", 'ESPEJO_PAGO', nuevo_pago);
      END IF;
      creados := creados || jsonb_build_object('pagoId', nuevo_pago, 'pedido', o.numero, 'monto', v.monto,
        'saldoAntes', v.saldo_viejo, 'saldoDespues', o.saldo, 'estadoPago', o."estadoPago");
    END LOOP;

    -- 3. Rastro con antes y después.
    despues := jsonb_build_object('pedidoDia', jsonb_build_object('numero', d.numero, 'totalPagado', d."totalPagado", 'saldo', d.saldo, 'estadoPago', d."estadoPago"));
    INSERT INTO "Historial" (id, entidad, "registroId", accion, datos, "usuarioId")
    VALUES ('correccion-1203:' || g.id, 'Pago', g.id, 'UPDATE', jsonb_build_object(
      'operacion', 'CORRECCION_COBRO_FIFO_1203', 'motivo', p.motivo, 'correccionNumero', 'COR-' || lpad(num_cor::text, 5, '0'),
      'montoMovido', x, 'antes', antes, 'despues', despues, 'pagosCreados', creados)::text, p.autorizado_por);
  END LOOP;
END $$;
