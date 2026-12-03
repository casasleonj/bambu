### QA en navegador
- Estado: PASÓ
- Build/SHA y entorno: `next dev` local (puerto 3001) sobre la rama `feat/865-f3c-origen-deuda`, PostgreSQL local con datos del seed.
- Herramienta: Playwright (Chromium). La respuesta de `/api/trabajadores/*/deudas-pendientes` se simuló, porque el traslado real está bloqueado en la base y no hay forma de crear una deuda trasladada. La deuda antigua se sembró de verdad en la base local y se borró al terminar.
- Rol y datos: `admin`; trabajadora con una deuda real «Fiado no cobrado» sin traslado.
- Viewports: escritorio 1280×900 y móvil 390×844.
- Recorridos: 1/1 (Trabajadores › insignia de deuda › detalle).
- Pasos: Trabajadores › «Deuda pendiente» › detalle con tres deudas.
- Esperado / Observado: coincide. La deuda trasladada muestra fecha, quién la registró, quién la autorizó y el motivo; el fiado antiguo muestra «Sin origen registrado»; el préstamo no muestra nada. Igual en escritorio y móvil.
- Incidencia: no verificado en navegador: la vista del propio trabajador (sin origen), cubierta por pruebas de ruta y de componente; los enlaces al pedido y a la factura no se incluyeron.
