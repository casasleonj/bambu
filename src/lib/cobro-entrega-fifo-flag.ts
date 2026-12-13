/** #1203: el cobro que la oficina registra al entregar un pedido paga primero las deudas más antiguas del cliente
 *  (mismo reparto que «Cobrar fiado»). Encendida por defecto porque corrige un error de dinero; `COBRO_ENTREGA_FIFO=false`
 *  la apaga y vuelve al comportamiento anterior (todo el cobro al pedido que se entrega). Lo ya registrado no cambia.
 *  No toca la entrega del repartidor: su cobro sigue yendo al pedido que entrega y se concilia en la oficina. */
export const cobroEntregaFifoActivo = (): boolean => process.env.COBRO_ENTREGA_FIFO !== 'false'
