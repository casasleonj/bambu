import { formatCurrency } from '@/lib/utils'

/**
 * Ayuda de caja de solo lectura (#828). El formulario de la venta la entrega
 * junto a los datos, pero NUNCA viaja al servidor ni se guarda: el efectivo
 * recibido y el cambio no se persisten (HUB_REVISION_INTEGRAL: total ≠ recibido
 * ≠ cambio ≠ aplicado). Solo sirve para el aviso que ve la persona al cobrar.
 */
export interface AyudaCaja {
  /** Lo que el operador anotó en «Recibido en efectivo»; 0 si no lo anotó. */
  recibidoEfectivo: number
}
export interface PagoAplicado {
  metodo: string
  monto: number
}
export interface ResumenCobro {
  /** Valor de la venta (el del pedido guardado). */
  importe: number
  /** Dinero que entró: lo aplicado, o con el efectivo realmente recibido si se anotó. */
  recibido: number
  /** Efectivo que debe devolverse. */
  cambio: number
  /** Lo que queda por cobrar (0 si se pagó completo). */
  pendiente: number
}

const centavos = (n: number) => Math.round((Number(n) || 0) * 100)

/**
 * `importe` = total del pedido; `pagos` = dinero aplicado a la venta;
 * `recibidoEfectivo` = efectivo anotado por el operador.
 * Sin efectivo anotado (o insuficiente para lo aplicado en efectivo) no se
 * inventa un cambio: se muestra lo aplicado como recibido y cambio 0.
 */
export function resumenCobro(
  importe: number,
  pagos: readonly PagoAplicado[],
  ayuda?: AyudaCaja,
): ResumenCobro {
  const aplicado = pagos.reduce((s, p) => s + centavos(p.monto), 0)
  const efectivoAplicado = pagos.filter((p) => p.metodo === 'EFECTIVO').reduce((s, p) => s + centavos(p.monto), 0)
  const anotado = Math.max(0, centavos(ayuda?.recibidoEfectivo ?? 0))
  const hayEfectivoAnotado = efectivoAplicado > 0 && anotado >= efectivoAplicado
  const cambio = hayEfectivoAnotado ? anotado - efectivoAplicado : 0
  const recibido = hayEfectivoAnotado ? aplicado - efectivoAplicado + anotado : aplicado
  const pendiente = Math.max(0, centavos(importe) - aplicado)
  return { importe, recibido: recibido / 100, cambio: cambio / 100, pendiente: pendiente / 100 }
}

/** Texto del aviso «Venta cobrada»: número, importe, recibido y cambio (y lo pendiente si lo hay). */
export function textoAvisoCobro(numero: number | null, r: ResumenCobro): { titulo: string; detalle: string } {
  const partes = [
    `Importe ${formatCurrency(r.importe)}`,
    `Recibido ${formatCurrency(r.recibido)}`,
    `Cambio ${formatCurrency(r.cambio)}`,
  ]
  if (r.pendiente > 0) partes.push(`Pendiente ${formatCurrency(r.pendiente)}`)
  return { titulo: numero != null ? `Venta cobrada · #${numero}` : 'Venta cobrada', detalle: partes.join(' · ') }
}

/** «3 dic»: día y mes corto en hora de Bogotá, sin el punto que agrega `es-CO`. */
export function fechaCortaFiado(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  // Por partes: según el motor, `es-CO` arma «3 de dic.»; aquí siempre «3 dic».
  const partes = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', timeZone: 'America/Bogota' }).formatToParts(d)
  const dia = partes.find((p) => p.type === 'day')?.value ?? ''
  const mes = (partes.find((p) => p.type === 'month')?.value ?? '').replace('.', '')
  return `${dia} ${mes}`.trim()
}

/** Lo que devuelve el servidor cuando el pago abonó primero fiados anteriores (#1243). */
export interface CobroFiadosAnteriores {
  pagados: Array<{ pedidoId: string; numero: number; fecha: string; montoAplicado: number; saldoRestante: number }>
  montoRecibido: number
  alPedidoNuevo: number
  saldoPedidoNuevo: number
  saldoFavorAcreditado: number
}

const MEDIO_TEXTO: Record<string, string> = {
  EFECTIVO: 'en efectivo', TRANSFERENCIA: 'por transferencia', NEQUI: 'por Nequi', DAVIPLATA: 'por Daviplata', BONO: 'en bono',
}

/**
 * #1243 (maqueta aprobada): aviso final cuando el pago fue primero a fiados anteriores. Dice a qué pedidos fue el
 * dinero y cuánto queda por cobrar del pedido nuevo, con el reparto REAL del servidor (no el de la vista previa).
 * `recibido`/`cambio` son la ayuda de caja de siempre (no se guardan); sin ellos, solo el reparto.
 */
export function textoAvisoCobroFiados(
  numero: number | null,
  cobro: CobroFiadosAnteriores,
  opciones: { esVenta: boolean; pagos?: readonly PagoAplicado[]; caja?: { recibido: number; cambio: number } },
): { titulo: string; detalle: string } {
  const titulo = `${opciones.esVenta ? 'Venta guardada' : 'Pedido creado'}${numero != null ? ` · #${numero}` : ''}`
  const partes: string[] = []
  const metodos = [...new Set((opciones.pagos ?? []).filter((p) => p.monto > 0).map((p) => p.metodo))]
  if (opciones.caja) {
    const medio = metodos.length === 1 ? ` ${MEDIO_TEXTO[metodos[0]] ?? ''}`.trimEnd() : ''
    const cambio = metodos.includes('EFECTIVO') ? ` · Cambio ${formatCurrency(opciones.caja.cambio)}` : ''
    partes.push(`Recibido ${formatCurrency(opciones.caja.recibido)}${medio}${cambio}.`)
  }
  const pedidoTxt = (p: CobroFiadosAnteriores['pagados'][number]) => {
    const fecha = fechaCortaFiado(p.fecha)
    return `pedido #${p.numero}${fecha ? ` (${fecha})` : ''}`
  }
  const [unico] = cobro.pagados
  if (cobro.pagados.length === 1 && unico.saldoRestante <= 0) {
    partes.push(`${formatCurrency(unico.montoAplicado)} pagaron el ${pedidoTxt(unico)}.`)
  } else if (cobro.pagados.length > 0) {
    const abonos = cobro.pagados.map((p) => `${formatCurrency(p.montoAplicado)} al ${pedidoTxt(p)}`)
    const lista = abonos.length === 1 ? abonos[0] : `${abonos.slice(0, -1).join(', ')} y ${abonos[abonos.length - 1]}`
    partes.push(`Se abonaron ${lista}.`)
    for (const p of cobro.pagados.filter((x) => x.saldoRestante > 0)) {
      partes.push(`El pedido #${p.numero} sigue debiendo ${formatCurrency(p.saldoRestante)}.`)
    }
  }
  partes.push(cobro.saldoPedidoNuevo > 0
    ? `Este pedido queda por cobrar ${formatCurrency(cobro.saldoPedidoNuevo)}.`
    : 'Este pedido queda pagado.')
  if (cobro.saldoFavorAcreditado > 0) partes.push(`Quedan ${formatCurrency(cobro.saldoFavorAcreditado)} como saldo a favor.`)
  return { titulo, detalle: partes.join(' ') }
}
