/**
 * Traduce el motivo técnico que devolvió el servidor para una venta sin conexión
 * rechazada (DLQ) a un texto que el usuario no técnico entienda. El motivo original
 * se conserva en `failedItems.lastError` y en los logs; esto solo cambia lo que se muestra.
 */

const MENSAJES_CONOCIDOS: ReadonlyArray<{ patron: RegExp; texto: string }> = [
  {
    patron: /debe pagar completo/i,
    texto: 'Como el cliente no está registrado, debes cobrar el total completo. Revisa la venta, cobra el total y vuelve a guardarla.',
  },
  {
    // #1245: la venta trae un producto sin precio configurado; no se guardó a $0.
    patron: /no tienen? precio configurado/i,
    texto: 'Un producto de esta venta no tiene precio configurado. Cuando la oficina le ponga precio, toca «Corregir venta» y guárdala otra vez.',
  },
  {
    patron: /por debajo del m[ií]nimo/i,
    texto: 'Un precio está por debajo del mínimo permitido. Corrige el precio y vuelve a guardar la venta.',
  },
]

export const MENSAJE_FALLO_GENERICO =
  'La venta no se pudo guardar en el servidor. Revísala y vuelve a intentarlo.'

export function mensajeFalloParaUsuario(motivoTecnico: string): string {
  const coincidencia = MENSAJES_CONOCIDOS.find((m) => m.patron.test(motivoTecnico))
  return coincidencia ? coincidencia.texto : MENSAJE_FALLO_GENERICO
}

export interface BorradorVentaLibre {
  clienteId: string
  cantidades: Record<string, number>
  pagos: { metodo: string; monto: number }[]
  obs: string
  fotoEntrega: string | null
}

function esRegistro(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * Lee el cuerpo guardado de una venta libre fallida para reabrir el formulario con sus datos.
 * Devuelve null si el cuerpo no tiene la forma esperada.
 */
export function leerBorradorVentaLibre(cuerpo: string): BorradorVentaLibre | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(cuerpo)
  } catch {
    return null
  }
  if (!esRegistro(parsed)) return null
  const { clienteId, items, pagos, obs, fotoEntrega } = parsed
  if (typeof clienteId !== 'string' || !Array.isArray(items) || !Array.isArray(pagos)) return null

  const cantidades: Record<string, number> = {}
  for (const item of items) {
    if (!esRegistro(item) || typeof item.producto !== 'string' || typeof item.cantidad !== 'number') return null
    cantidades[item.producto] = item.cantidad
  }

  const pagosValidos: { metodo: string; monto: number }[] = []
  for (const pago of pagos) {
    if (!esRegistro(pago) || typeof pago.metodo !== 'string' || typeof pago.monto !== 'number') return null
    pagosValidos.push({ metodo: pago.metodo, monto: pago.monto })
  }

  return {
    clienteId,
    cantidades,
    pagos: pagosValidos,
    obs: typeof obs === 'string' ? obs : '',
    fotoEntrega: typeof fotoEntrega === 'string' ? fotoEntrega : null,
  }
}
