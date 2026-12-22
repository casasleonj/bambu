/**
 * #1246 (H-PREC-144): una venta libre que llega otra vez con un `offlineId` ya guardado devuelve la venta
 * original (idempotencia del borrador). Si el reenvío trae otros productos, cantidades o precios a mano,
 * esa diferencia no puede pasar en silencio: este módulo la describe para registrarla y alertarla.
 * Función pura: no lee ni escribe la base.
 */

export interface ItemReenviado {
  producto: string
  cantidad: number
  precioManual?: number
}

export interface ItemGuardadoVentaLibre {
  producto: string
  cantPedido: number
  precio: number | string | { toString(): string }
  precioOrigen: string
}

interface Resumen {
  cantidad: number
  manuales: number[]
}

const centavos = (v: number | string | { toString(): string }) => Math.round(Number(v.toString()) * 100)

function resumir<T>(items: T[], producto: (i: T) => string, cantidad: (i: T) => number, manual: (i: T) => number | null) {
  const porProducto = new Map<string, Resumen>()
  for (const i of items) {
    const r = porProducto.get(producto(i)) ?? { cantidad: 0, manuales: [] }
    r.cantidad += cantidad(i)
    const m = manual(i)
    if (m !== null) r.manuales.push(m)
    porProducto.set(producto(i), r)
  }
  for (const r of porProducto.values()) r.manuales.sort((a, b) => a - b)
  return porProducto
}

/** Lista legible de diferencias entre el reenvío y la venta guardada; vacía si coinciden. */
export function diferenciasReenvioVentaLibre(reenviados: ItemReenviado[], guardados: ItemGuardadoVentaLibre[]): string[] {
  // Igual que la ruta: los renglones con cantidad 0 no se guardan.
  const pedidos = resumir(
    reenviados.filter((i) => i.cantidad > 0),
    (i) => i.producto,
    (i) => i.cantidad,
    (i) => (i.precioManual === undefined ? null : centavos(i.precioManual)),
  )
  const enBase = resumir(
    guardados.filter((i) => i.cantPedido > 0),
    (i) => i.producto,
    (i) => i.cantPedido,
    (i) => (i.precioOrigen === 'manual' ? centavos(i.precio) : null),
  )
  const diferencias: string[] = []
  const productos = [...new Set([...pedidos.keys(), ...enBase.keys()])].sort()
  for (const p of productos) {
    const a = pedidos.get(p)
    const b = enBase.get(p)
    if (!a) { diferencias.push(`${p}: guardado y ausente en el reenvío`); continue }
    if (!b) { diferencias.push(`${p}: en el reenvío y ausente en lo guardado`); continue }
    if (a.cantidad !== b.cantidad) diferencias.push(`${p}: cantidad guardada ${b.cantidad}, reenviada ${a.cantidad}`)
    if (a.manuales.join(',') !== b.manuales.join(',')) {
      const fmt = (xs: number[]) => (xs.length ? xs.map((c) => c / 100).join('/') : 'sin precio a mano')
      diferencias.push(`${p}: precio a mano guardado ${fmt(b.manuales)}, reenviado ${fmt(a.manuales)}`)
    }
  }
  return diferencias
}
