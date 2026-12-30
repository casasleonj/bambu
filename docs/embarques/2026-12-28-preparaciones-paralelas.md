# Preparaciones paralelas por repartidor — decisión PO 28/12/2026

La regla anterior de alta descrita en el diagnóstico/convergencia F5 (solo otro
embarque tras cerrar/cancelar el previo) queda reemplazada **solo para
preparaciones**: se pueden crear varios embarques ABIERTO para un repartidor,
aunque uno ya esté EN_RUTA. No es una recarga del embarque activo, ni una
segunda salida simultánea.

- Cada embarque tiene su carga propia, descontada de la bodega conforme al
  contrato físico existente, capacidad y pedidos distintos. Un ABIERTO no
  representa una promesa de mercancía sin reserva. No se relaja el stock
  estimado ni el cupo configurado. No se duplica ni se transfiere base de dinero;
  #1345 sigue separado.
- Crear conserva idempotencia y no asigna numeroViajeDia ni
  jornadaDespacho; estos siguen siendo del momento del despacho #1347.
- Una sola misión EN_RUTA por repartidor: el mismo prepararDespachoJornada
  verifica otra misión en ruta dentro de transacción Serializable y lock por
  repartidor en POST enviar y PUT. Un intento rechazado conserva su ABIERTO,
  carga y pedidos; no consume el consecutivo.
- Mi Ruta debe priorizar EN_RUTA frente a cualquier ABIERTO más reciente
  (#1362); al cerrar la ruta descubre la nueva misión sin mezclar pedidos.
  Ese ajuste de lectura se integra por separado y es requisito para certificar
  el lote conjunto en navegador.
- Pruebas previstas: creación simultánea y replay, stock insuficiente sin
  doble reserva, dos despachos simultáneos solo uno válido, secuencia al
  salir realmente y recorrido oficina/repartidor en desktop y móvil.
