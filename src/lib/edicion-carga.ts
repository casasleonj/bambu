/** Delta físico registrado al corregir una carga aún abierta.
 * No equivale a un ajuste genérico del inventario del vehículo. */
export const EDICION_CARGA = 'EDICION_CARGA_ABIERTO'

export function deltaEdicionCarga(m: {
  cantidad: number
  authorization: string | null
  metadata: unknown
}): number {
  const d = m.metadata as { motivo?: unknown; effect?: unknown; antes?: unknown; despues?: unknown } | null
  if (m.authorization !== EDICION_CARGA || d?.motivo !== EDICION_CARGA ||
      typeof d.antes !== 'number' || typeof d.despues !== 'number' ||
      !Number.isSafeInteger(d.antes) || !Number.isSafeInteger(d.despues) ||
      d.antes < 0 || d.despues < 0 || !Number.isSafeInteger(m.cantidad) || m.cantidad <= 0)
    throw new Error('EDICION_CARGA_INVALIDA')
  const delta = d.despues - d.antes
  if (Math.abs(delta) !== m.cantidad || d.effect !== (delta > 0 ? 'INCREASE' : 'DECREASE'))
    throw new Error('EDICION_CARGA_INVALIDA')
  return delta
}
