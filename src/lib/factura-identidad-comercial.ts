/**
 * #1328: la identidad comercial procede exclusivamente de las relaciones del
 * pedido y de la factura. No deducirla por el nombre, teléfono o primer negocio.
 * El titular fiscal y los importes no forman parte de esta proyección.
 */
export const negocioIdentidadSelect = {
  id: true, clienteId: true, nombre: true,
} as const

type NegocioIdentidad = { id: string; clienteId: string; nombre: string }
type PedidoIdentidad = {
  clienteId: string
  negocioId: string | null
  negocio: NegocioIdentidad | null
}
type FacturaIdentidad = {
  clienteId: string
  negocioId: string | null
  pedido: PedidoIdentidad | null
}
export type IdentidadComercialFactura =
  | { estado: 'NEGOCIO'; negocioId: string; negocioNombre: string }
  | { estado: 'PERSONAL' }
  | { estado: 'REVISAR' }

export function resolverIdentidadComercialFactura(
  factura: FacturaIdentidad,
): IdentidadComercialFactura {
  const pedido = factura.pedido
  if (!pedido || pedido.clienteId !== factura.clienteId) return { estado: 'REVISAR' }
  if (factura.negocioId !== null && factura.negocioId !== pedido.negocioId) {
    return { estado: 'REVISAR' }
  }
  if (pedido.negocioId === null) return { estado: 'PERSONAL' }
  const negocio = pedido.negocio
  if (!negocio || negocio.id !== pedido.negocioId ||
      negocio.clienteId !== factura.clienteId || !negocio.nombre.trim()) {
    return { estado: 'REVISAR' }
  }
  return { estado: 'NEGOCIO', negocioId: negocio.id, negocioNombre: negocio.nombre }
}

/** Para facturas nuevas, persistir solo el identificador cuya titularidad consta en el pedido. */
export function negocioIdParaFactura(
  clienteId: string, pedido: PedidoIdentidad | null,
): string | null {
  const identidad = resolverIdentidadComercialFactura({ clienteId, negocioId: null, pedido })
  return identidad.estado === 'NEGOCIO' ? identidad.negocioId : null
}

/** Solo consolidado: seleccion explícita de tiendas y compras personales. */
export type SeleccionCuentasFactura =
  | { tipo: 'TODAS' }
  | { tipo: 'SELECCION'; negocioIds: string[]; personal: boolean }

export function leerSeleccionCuentasFactura(params: URLSearchParams): SeleccionCuentasFactura {
  const alcance = params.get('alcance')
  const negocioIds = [...new Set(params.getAll('negocioId').map(v => v.trim()))]
  const personal = params.get('personal')
  if (!alcance && negocioIds.length === 0 && personal === null) return { tipo: 'TODAS' }
  if (alcance !== 'seleccion' || params.getAll('alcance').length !== 1 || params.getAll('personal').length > 1 || negocioIds.some(id => !id) ||
      (personal !== null && personal !== 'true' && personal !== 'false') ||
      (negocioIds.length === 0 && personal !== 'true')) {
    throw new Error('SELECCION_CUENTAS_INVALIDA')
  }
  return { tipo: 'SELECCION', negocioIds, personal: personal === 'true' }
}

/** Agrupa exclusivamente por ID verificado; dos negocios homónimos nunca se mezclan. */
export function agruparFacturasPorCuenta<T extends { identidadComercial?: IdentidadComercialFactura; debe: number }>(
  facturas: readonly T[],
) {
  const grupos = new Map<string, { clave: string; nombre: string; facturas: T[]; debe: number }>()
  for (const f of facturas) {
    const identidad = f.identidadComercial
    const clave = identidad?.estado === 'NEGOCIO' ? `negocio:${identidad.negocioId}`
      : identidad?.estado === 'PERSONAL' ? 'personal' : 'revisar'
    const nombre = identidad?.estado === 'NEGOCIO' ? identidad.negocioNombre
      : identidad?.estado === 'PERSONAL' ? 'Pedidos personales del titular' : 'Identidad por revisar'
    const grupo = grupos.get(clave) ?? { clave, nombre, facturas: [], debe: 0 }
    grupo.facturas.push(f)
    // Los saldos son Decimal(10,2). Sumar céntimos evita residuos binarios.
    grupo.debe = (Math.round(grupo.debe * 100) + Math.round(f.debe * 100)) / 100
    grupos.set(clave, grupo)
  }
  return [...grupos.values()]
}
