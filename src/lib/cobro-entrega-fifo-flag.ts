/** #1203: el cobro que la oficina registra al entregar un pedido paga primero las deudas más antiguas del cliente
 *  (mismo reparto que «Cobrar fiado»). Encendida por defecto porque corrige un error de dinero; `COBRO_ENTREGA_FIFO=false`
 *  la apaga y vuelve al comportamiento anterior (todo el cobro al pedido que se entrega). Lo ya registrado no cambia.
 *  La entrega del repartidor en ruta tiene su propia bandera (#1224, abajo). */
export const cobroEntregaFifoActivo = (): boolean => process.env.COBRO_ENTREGA_FIFO !== 'false'

/** #1224: el cobro del repartidor en ruta (hoja de entrega) también paga primero el fiado más antiguo, y cada abono
 *  guarda el embarque y quién recibió el dinero. Decisión del PO del 13-dic-2026. `COBRO_RUTA_FIFO=false` lo apaga y
 *  el cobro vuelve a ir entero al pedido que se entrega (camino anterior). */
export const cobroRutaFifoActivo = (): boolean => process.env.COBRO_RUTA_FIFO !== 'false'

/** #1243: el dinero que se recibe al CREAR un pedido también paga primero el fiado más antiguo del cliente (decisión
 *  del PO del 14-dic-2026, «Si también»), incluido el pedido a domicilio pagado por adelantado. `COBRO_CREACION_FIFO=false`
 *  lo apaga y el pago vuelve a ir entero al pedido nuevo (camino anterior). Lo ya registrado no cambia. */
export const cobroCreacionFifoActivo = (): boolean => process.env.COBRO_CREACION_FIFO !== 'false'

/** #1039: cada negocio, y lo que la persona pide sin negocio, responde por su propia deuda (decisión del PO del
 *  26-nov-2026, confirmada el 14-dic-2026). El cobro al fiado más antiguo (Fiados, entrega en oficina, hoja del
 *  repartidor y cierre de embarque) solo reparte dentro del grupo del pedido o del grupo elegido.
 *  `COBRO_FIADO_POR_NEGOCIO=false` lo apaga y todo vuelve a repartir entre todos los fiados del titular. */
export const cobroFiadoPorNegocioActivo = (): boolean => process.env.COBRO_FIADO_POR_NEGOCIO !== 'false'
