/** #1203: el cobro que la oficina registra al entregar un pedido paga primero las deudas más antiguas del cliente
 *  (mismo reparto que «Cobrar fiado»). Encendida por defecto porque corrige un error de dinero; `COBRO_ENTREGA_FIFO=false`
 *  la apaga y vuelve al comportamiento anterior (todo el cobro al pedido que se entrega). Lo ya registrado no cambia.
 *  La entrega del repartidor en ruta tiene su propia bandera (#1224, abajo). */
export const cobroEntregaFifoActivo = (): boolean => process.env.COBRO_ENTREGA_FIFO !== 'false'

/** #1224: el cobro del repartidor en ruta (hoja de entrega) también paga primero el fiado más antiguo, y cada abono
 *  guarda el embarque y quién recibió el dinero. Decisión del PO del 13-dic-2026. `COBRO_RUTA_FIFO=false` lo apaga y
 *  el cobro vuelve a ir entero al pedido que se entrega (camino anterior). */
export const cobroRutaFifoActivo = (): boolean => process.env.COBRO_RUTA_FIFO !== 'false'
