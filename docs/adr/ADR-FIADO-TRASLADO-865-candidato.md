# ADR candidato — traslado de fiado #865 F2b

Estado: propuesta no activada. Base revisada: 17255b72c62219366024fe3e7fc06be5ae5795c6. F1 #1021 y F2a #1070 fusionados. #1060 rev 2.2 delega F4b a #865.

## Contrato
- Reutilizar ResponsibilityCase como evidencia y autorización, no como segundo motor económico.
- Un traslado por pedido, saldo exigible completo, responsable elegido y activo; no inferir responsabilidad por entrega. Validar actor y autoridad en servidor.
- Separar dinero recibido y extinción no monetaria. Candidato: total = totalPagado + saldo + trasladado. No alterar ventas, stock ni comisiones por el traslado.
- CARTERA(cliente) → PEDIDO(id); releer importe y versión bajo lock. Identidad persistente y huella de solicitud; reintento idéntico devuelve resultado, distinto rechaza. Caso, deuda y extinción en una transacción. No anidar withAdvisoryLock.
- No reabrir automáticamente ni restituir traslado consumado; rollback técnico sí. No habilitar deducción automática.

## Barreras de activación
#715: reproducir CHECK reales, incluido chk_pedido_saldo_calc, y verificar compatibilidad de despliegue. #569/#570: recuperación solo al pagar y caja real; no generar deducciones al preparar nómina. F2c: factura, cartera, fiados, límites, cierre, dashboard, histórico, anulación y escritores de saldo. F2d: comando real, carreras, rollback, persistencia, autorización, offline y builds compatibles. Mantener ruta sin activación hasta completar barreras. No asumir política de segundo traslado tras entrega parcial posterior.

## Pruebas exigidas
Cobro concurrente, doble traslado, cambio de responsable, autorización falsificada, monto obsoleto, rollback tras crear deuda, reintento después de commit, corte histórico anterior y posterior, pago de nómina sin doble recuperación, conservación de ventas y caja. F2a solo aporta fixtures sintéticos, no certifica el comando.

## Pendientes
Contexto Maestro íntegro, contraste de todos los escritores y restricciones, revisión independiente, aprobación de diseño aplicable. Sin cambios funcionales ni migraciones en este documento.
