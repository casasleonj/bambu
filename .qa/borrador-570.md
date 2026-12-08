# QA #570 — Abono de deuda del trabajador con medio de pago; el efectivo entra a la caja del día

Estado: PASÓ (local; renombrar a `pr-<N>.md` al abrir el PR)

Entorno: Next dev local + Postgres local (`db push` + migración 20261209 aplicada e idempotente), navegador real (Playwright/Chromium), datos de semilla.

- **ADMIN (escritorio 1280):** ficha → pestaña Deudas → «Registrar Abono». Monto 150.000 sobre una deuda de 120.000 → «El abono ($ 150.000) supera la deuda pendiente ($ 120.000)» y no avanza. Con 50.000 en Efectivo: «Entra a la caja de hoy: el efectivo del cierre sube $ 50.000. Pendiente después: $ 70.000». Confirmación («Se suma a la caja de hoy… No se puede editar después») → «Sí, registrar» → toast «Abono de $ 50.000 registrado. Sumado a la caja de hoy.», saldo $ 70.000 y chip «$ 50.000 · Efectivo (en caja)». Tras recargar persiste.
- **Cierre (ADMIN):** con base de $ 50.000 la ficha dice «Debe haber $ 100.000» con «+ Abonos de deudas recibidos $ 50.000».
- **ASISTENTE (móvil 390):** lista de trabajadores → insignia de deuda → detalle con botón «Abonar» → hoja inferior con Efectivo/Transferencia/Nequi/Daviplata. Transferencia 20.000: «No suma a la caja (se informa aparte en el cierre)». Confirma; el detalle vuelve con total $ 50.000. El cierre NO cambia (sigue $ 100.000: la transferencia no suma).
- **CONTADOR (móvil):** el detalle abre pero sin botón «Abonar» (solo consulta).
- **Adversarial/API (Postgres real, handlers reales):** sin `metodo` → 400; BONO → 400; abono mayor al saldo → 400; día de hoy cerrado + efectivo → 409 `DIA_CERRADO` (transferencia sí pasa); abono sin medio (anterior a #570) no cuenta en ninguna caja; regla V20 detecta un cierre que no cuadra con los abonos en efectivo.
- **No verificado en navegador:** el 409 de día cerrado en la pantalla (cubierto por prueba de componente e integración), la sincronía con dos pestañas abonando a la vez (el bloqueo por trabajador es el mismo de #569 y lo cubre su prueba).
