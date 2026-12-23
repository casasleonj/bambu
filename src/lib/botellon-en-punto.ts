/**
 * #353: el botellón tiene tres precios. «En punto» (el cliente lo trae, se llena y se lo lleva) nunca sale en un
 * embarque: un pedido de botellón en punto no se asigna a ninguna ruta. Para llevarlo, la oficina crea el pedido a
 * domicilio, con o sin recogida.
 */
import { apiError } from '@/lib/api-response'

export const CODIGO_BOTELLON_EN_PUNTO = 'PEDIDO_BOTELLON_EN_PUNTO'

interface PedidoParaRuta {
  numero: number
  canal: string
  items: ReadonlyArray<{ producto: string; cantPedido: number }>
}

export function esBotellonEnPunto(p: PedidoParaRuta): boolean {
  return p.canal === 'PUNTO' && p.items.some((i) => i.producto === 'BOTELLON' && i.cantPedido > 0)
}

export class BotellonEnPuntoError extends Error {
  constructor(readonly numeros: number[]) {
    super(CODIGO_BOTELLON_EN_PUNTO)
    this.name = 'BotellonEnPuntoError'
  }
}

/** Lanza si algún pedido es de botellón en punto (rechaza la selección completa). */
export function exigirSinBotellonEnPunto(pedidos: ReadonlyArray<PedidoParaRuta>): void {
  const numeros = pedidos.filter(esBotellonEnPunto).map((p) => p.numero)
  if (numeros.length > 0) throw new BotellonEnPuntoError(numeros)
}

export function respuestaBotellonEnPunto(error: unknown): Response | null {
  if (!(error instanceof BotellonEnPuntoError)) return null
  const lista = error.numeros.join(', ')
  const sujeto = error.numeros.length === 1 ? `El pedido ${lista} es` : `Los pedidos ${lista} son`
  return apiError(
    `${sujeto} de botellón en punto: el cliente lo trae y se lo lleva, así que no sale en un embarque. ` +
      'Para llevarlo a domicilio, crea el pedido a domicilio.',
    422,
    { code: CODIGO_BOTELLON_EN_PUNTO },
  )
}
