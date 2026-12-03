# QA #865 M3 — motivo por categorías y bloqueo por segunda aprobación

Estado: PASÓ (botón habilitado y POST simulado: el traslado sigue cerrado en el servidor, no se activó nada)

- Login real admin → Fiados → Ver pedidos → «Trasladar a trabajador», escritorio (1280) y móvil (390).
- Motivo: tres opciones (No cobró el repartidor / No se avisó desde administración / Otro). Sin elegir → «Continuar» deshabilitado. «Otro» sin detalle → deshabilitado; con detalle → habilitado.
- Responsable administrativo (rol ADMIN): aviso «necesita la aprobación de otro administrador… aún no está disponible» y «Continuar» deshabilitado.
- Envío real del navegador: `{workerId, category: "OTRO", detail, key, version}` (sin `reason`); respuesta simulada TRASLADO_NO_ACTIVADO → «todavía no está activado».
- Servidor (pruebas): categoría inventada, `reason` suelto y «Otro» sin detalle → 400; responsable administrativo o el mismo que autoriza → 409 `SEGUNDA_APROBACION_REQUERIDA` sin abrir caso ni trasladar.
- Pendiente (no incluido): flujo real de segunda aprobación, «Avisos registrados» en el diálogo, renovar promesa y cambiar dueño.
