# QA #865 F3d — pestaña «Trasladados» en Fiados

Estado: PASÓ (con respuesta del endpoint simulada: el traslado está desactivado en producción y la tabla local lo bloquea por CHECK)

- Login real admin/admin123, Pedidos → Fiados → botón «Trasladados · 2».
- Escritorio (1280) y móvil (390): 2 filas (una pendiente $ 25.000, una «Saldada»), enlace «Ver deuda» a `/trabajadores/<id>`.
- Recarga: conserva la vista (`fiadosVista=trasladados`) y las filas.
- Error 500: alerta «No se pudieron cargar los trasladados» con Reintentar; Reintentar con lista vacía → «Aún no hay fiados trasladados».
- Volver a «Por cobrar»: el total de deuda del cliente sigue visible y no cambió.
- Solo ADMIN/ASISTENTE ven la pestaña y el endpoint (403 para otros, probado con unit test).
