/**
 * #447 (#443/#444): lo que un pedido ya tenía entregado en misiones ANTERIORES cuando entra a otra.
 *
 * Sin entrega viva no hay evento por pedido: la conciliación del cierre parte del acumulado del pedido (`cXEnt`),
 * que suma todas las misiones. Un parcial reprogramado (5 de 10 en A, 5 en B) contaba 10 en B y fabricaba un
 * «Sobrante sin explicar». Al salir de una misión con algo entregado, el cierre deja en `Historial` cuánto llevaba
 * por producto; la misión siguiente lo descuenta.
 *
 * Registros viejos (`ENTREGA_PARCIAL_CIERRE` sin embarque) solo traen el total: se usan únicamente si el pedido
 * tiene entregas de un solo producto. Sin registro no se descuenta nada (comportamiento anterior).
 */
import type { Prisma } from '@prisma/client'

export const ACCION_ACUMULADO_SALIDA = 'ACUMULADO_SALIDA_MISION'
const ACCION_PARCIAL_VIEJA = 'ENTREGA_PARCIAL_CIERRE'

export const CAMPOS_ENTREGA = ['cPacaAguaEnt', 'cPacaHieloEnt', 'cBotellonFabEnt', 'cBotellonDomEnt', 'cBolsaAguaEnt', 'cBolsaHieloEnt'] as const
export type CampoEntrega = (typeof CAMPOS_ENTREGA)[number]
export type EntregadoPorCampo = Record<CampoEntrega, number>

type Cliente = Pick<Prisma.TransactionClient, 'historial'>

export const ceroEntregado = (): EntregadoPorCampo =>
  Object.fromEntries(CAMPOS_ENTREGA.map((c) => [c, 0])) as EntregadoPorCampo

const leerCampos = (p: Partial<Record<CampoEntrega, unknown>>): EntregadoPorCampo =>
  Object.fromEntries(CAMPOS_ENTREGA.map((c) => [c, Math.max(0, Number(p[c]) || 0)])) as EntregadoPorCampo

/** Al salir de la misión `embarqueId` con algo entregado: deja lo acumulado por producto. */
export async function registrarAcumuladoAlSalir(
  client: Cliente, pedido: { id: string; numero?: number | null }, embarqueId: string,
  acumulado: Partial<Record<CampoEntrega, unknown>>, usuarioId?: string | null,
): Promise<void> {
  const a = leerCampos(acumulado)
  if (CAMPOS_ENTREGA.every((c) => a[c] === 0)) return
  await client.historial.create({
    data: {
      entidad: 'Pedido', registroId: pedido.id, accion: ACCION_ACUMULADO_SALIDA,
      datos: JSON.stringify({ pedidoNumero: pedido.numero ?? null, embarqueId, acumulado: a }),
      usuarioId: usuarioId ?? null,
    },
  })
}

function parse(datos: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(datos)
    return v && typeof v === 'object' ? v as Record<string, unknown> : null
  } catch {
    return null
  }
}

/**
 * Lo entregado en misiones anteriores a `embarqueId`, por pedido. Nunca supera el acumulado actual del pedido
 * (una corrección posterior a la baja no deja negativos).
 */
export async function leerEntregadoMisionesAnteriores(
  client: Cliente, embarqueId: string,
  pedidos: Array<{ id: string } & Partial<Record<CampoEntrega, unknown>>>,
): Promise<Map<string, EntregadoPorCampo>> {
  const res = new Map<string, EntregadoPorCampo>()
  if (pedidos.length === 0) return res
  const filas = await client.historial.findMany({
    where: { entidad: 'Pedido', registroId: { in: pedidos.map((p) => p.id) }, accion: { in: [ACCION_ACUMULADO_SALIDA, ACCION_PARCIAL_VIEJA] } },
    select: { registroId: true, accion: true, datos: true, fecha: true },
    orderBy: [{ fecha: 'desc' }, { id: 'desc' }],
  })
  const porPedido = new Map<string, typeof filas>()
  for (const f of filas) porPedido.set(f.registroId, [...(porPedido.get(f.registroId) ?? []), f])

  for (const p of pedidos) {
    const actual = leerCampos(p)
    for (const f of porPedido.get(p.id) ?? []) {
      const d = parse(f.datos)
      if (!d) continue
      if (f.accion === ACCION_ACUMULADO_SALIDA) {
        if (d.embarqueId === embarqueId || typeof d.acumulado !== 'object' || !d.acumulado) continue
        const a = leerCampos(d.acumulado as Record<string, unknown>)
        res.set(p.id, Object.fromEntries(CAMPOS_ENTREGA.map((c) => [c, Math.min(a[c], actual[c])])) as EntregadoPorCampo)
        break
      }
      // Registro viejo: solo el total. Los nuevos llevan embarque y van con su ACUMULADO_SALIDA_MISION.
      if ('embarqueId' in d || d.completo === true) continue
      const total = Math.max(0, Number(d.entregadoAcumulado) || 0)
      const conEntrega = CAMPOS_ENTREGA.filter((c) => actual[c] > 0)
      if (total > 0 && conEntrega.length === 1) {
        const base = ceroEntregado()
        base[conEntrega[0]] = Math.min(total, actual[conEntrega[0]])
        res.set(p.id, base)
      }
      break
    }
  }
  return res
}

/** El pedido con su acumulado menos lo de misiones anteriores (lo que cuenta para ESTA misión). */
export function restarMisionesAnteriores<T extends Partial<Record<CampoEntrega, unknown>>>(pedido: T, previas?: Partial<EntregadoPorCampo> | null): T {
  if (!previas) return pedido
  const out = { ...pedido } as Record<string, unknown>
  for (const c of CAMPOS_ENTREGA) out[c] = Math.max(0, (Number(pedido[c]) || 0) - (Number(previas[c]) || 0))
  return out as T
}
