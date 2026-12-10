/**
 * Regla ÚNICA de resolución de coordenadas efectivas de un pedido.
 *
 * Contrato documentado en `prisma/schema.prisma` (modelo Negocio, comentario
 * sobre `lat`/`lng`): "Si Negocio tiene coords propias, gana". Los 5
 * consumidores (TSP, Maps del repartidor, payload API de pedidos, SSR de
 * /pedidos, validación GPS) usan ESTA función para que no diverjan.
 *
 * Resolución: coords propias del pedido → negocio con coords válidas → cliente.
 * `Number` cast (los campos son Decimal nullable) + `isFinite`.
 */

export interface CoordSource {
  lat: unknown
  lng: unknown
  nombre?: string | null
}

export interface PedidoCoordInput {
  /**
   * Destino PROPIO del pedido (`Pedido.entregaLat/entregaLng`). Gana sobre
   * negocio y cliente: es el destino puntual de ESTE pedido. NO es el GPS de
   * comprobación de entrega (`gpsLat/gpsLng`), que nunca se pasa acá.
   */
  pedido?: CoordSource | null
  cliente?: CoordSource | null
  negocio?: CoordSource | null
}

export interface EffectiveCoords {
  lat: number
  lng: number
  nombre: string | null
}

function firstValid(sources: Array<CoordSource | null | undefined>): EffectiveCoords | null {
  for (const s of sources) {
    if (!s) continue
    // Ojo: Number(null) === 0 → coords (0,0) en el Golfo de Guinea.
    // Fuentes sin coords (null/undefined) se saltan ANTES del cast.
    if (s.lat == null || s.lng == null) continue
    const lat = Number(s.lat)
    const lng = Number(s.lng)
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      return { lat, lng, nombre: s.nombre ?? null }
    }
  }
  return null
}

/** Resuelve las coords efectivas de un pedido. `null` si ninguna fuente tiene coords válidas. */
export function pickCoords(p: PedidoCoordInput): EffectiveCoords | null {
  return firstValid([p.pedido, p.negocio, p.cliente])
}

/**
 * Link de Google Maps para unas coords. Se usa cuando el destino es la
 * ubicación PROPIA del pedido: el `linkUbicacion` del cliente/negocio
 * apuntaría a otro sitio. Devuelve `null` si las coords no son válidas.
 */
export function mapsLinkDeCoords(lat: unknown, lng: unknown): string | null {
  if (lat == null || lng == null) return null
  const la = Number(lat)
  const ln = Number(lng)
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return null
  return `https://www.google.com/maps/search/?api=1&query=${la.toFixed(6)},${ln.toFixed(6)}`
}

type MapsDestination = CoordSource & {
  linkUbicacion?: string | null
}

function mapsLinkGuardado(source?: MapsDestination | null): string | null {
  const link = source?.linkUbicacion?.trim()
  if (link) {
    try {
      const url = new URL(link)
      const host = url.hostname.toLowerCase()
      const isMaps = host === 'maps.app.goo.gl'
        || (host === 'goo.gl' && url.pathname.startsWith('/maps/'))
        || host === 'maps.google.com'
        || ((host === 'www.google.com' || host === 'google.com')
          && (url.pathname === '/maps' || url.pathname.startsWith('/maps/')))
      if (url.protocol === 'https:' && !url.username && !url.password && !url.port && isMaps) return link
    } catch {
      // Un enlace mal formado no impide compartir un pin guardado.
    }
  }
  return mapsLinkDeCoords(source?.lat, source?.lng)
}

/** No comparte el pin del cliente si este pedido cambió de destino por texto. */
export function mapsLinkParaCompartirPedido(input: {
  pedido: CoordSource
  cliente?: MapsDestination | null
  negocio?: MapsDestination | null
  destinoDistintoSinPin?: boolean
}): string | null {
  const propio = mapsLinkDeCoords(input.pedido.lat, input.pedido.lng)
  if (propio) return propio
  if (input.destinoDistintoSinPin) return null
  // Si el pedido identifica una tienda, no confundirla con la dirección del dueño.
  return mapsLinkGuardado(input.negocio ?? input.cliente)
}
