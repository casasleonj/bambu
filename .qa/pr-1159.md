# QA #1060 D10 fase 4 — Cobro semanal (lista + cron)

Estado: PASÓ (base local con la migración aplicada; sin simular respuestas, salvo el 500 del error)

- Sembradas 3 promesas: 9 días, 16 días y 3 días de vencidas. Cron real con secreto: creó 1 tarea (9 d), 1 escalada (16 d) y no tocó la de 3 d. Segunda corrida: 0 y 0 (idempotente). Sin secreto: 401.
- Saldos de los 3 pedidos intactos ($ 10.000 cada uno).
- Login admin → Pedidos → Fiados → «Cobro semanal · 2»: fila escalada (día 16) primero y tarea de cobro (día 9), dueño «Administración» (el pedido no tiene quien entregó).
- Escritorio (1280) y móvil (390): igual. Recarga conserva la vista. 500 → alerta con Reintentar. Volver a «Por cobrar»: el total de deuda no cambió.
- Datos de prueba locales eliminados.
- No hay aviso externo (correo/push): «tarea creada el …» solo registra la fecha. Avisos por rol quedan pendientes (infra no verificada).
