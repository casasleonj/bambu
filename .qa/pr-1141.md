### QA en navegador
- Estado: PASÓ
- Build/SHA y entorno: `next dev` local (puerto 3001) sobre la rama `feat/865-f3b-ui-traslado`, PostgreSQL local con datos del seed.
- Herramienta: Playwright (Chromium) con la respuesta de `/api/pedidos?scope=fiados` y de la ruta de traslado interceptadas, porque la activación real está cerrada en la base y el botón no puede aparecer sin ese interruptor.
- Rol y datos: `admin`; cliente sintético con 3 pedidos entregados y saldo.
- Viewports: escritorio 1280×900 y móvil 390×844.
- Recorridos: 3/3 (botón oculto con el interruptor apagado; diálogo en dos pasos; ruta que responde «no activado»).
- Pasos: Fiados › Ver pedidos › «Trasladar a trabajador» › elegir persona y motivo › Continuar › importe 9000 (botón «Trasladar» deshabilitado y «El importe no coincide») › importe 10000 › Trasladar › aviso «El traslado todavía no está activado. No se cambió nada.».
- Esperado / Observado: coincide. Se hizo un único envío, con `workerId`, `reason`, `key` y `version`. Sin interceptar nada, el botón no aparece (0 botones). El panel del diálogo salió sin fondo en la primera pasada; se corrigió y se repitió el recorrido.
- Incidencia: no verificado en navegador: éxito real, saldo cambió y reintento con red caída (cubiertos por pruebas de componente); la lista de trabajadores del seed local no se recorrió con la ruta real.
