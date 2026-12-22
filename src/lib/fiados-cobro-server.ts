import { leerExigibles } from './entregas-exigibles-db'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { leerMetodosRequierenConfirmacion } from './pago-confirmacion'
import type { DeudaFiado, GrupoDeuda, PreparacionCobroEntrega, PreparacionCobroFiado, ResultadoCobroFiado } from './fiados-cobro'
import { cobroEntregaFifoActivo, cobroFiadoPorNegocioActivo } from './cobro-entrega-fifo-flag'
import { isConsumidorFinalCanonical } from './cliente-canonical'
import { diaBogota } from './gestion-admin-fecha'
import { todayStringBogota } from './dates'

type Lectura = Pick<Prisma.TransactionClient, 'pedido' | 'cliente' | 'config' | 'negocio'>
export const idResultadoFiado = (offlineId: string) => `cobro-fiado:${offlineId}`
export const huellaCobroFiado = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/**
 * Misma lectura para la revisión y para revalidar bajo CARTERA al registrar.
 * Con `pedidoId` (#597) solo devuelve ese pedido y, aparte, si el reparto por antigüedad pagaría
 * ANTES otra deuda del cliente (`deudaAnterior`): en ese caso el dinero no debe ir a este pedido.
 *
 * #1039: con `grupo` (o con `pedidoId`, que toma el grupo de ese pedido) solo cuentan las deudas de ese negocio, o
 * las sin negocio si `negocioId` es null; las de los otros grupos del titular se informan aparte en
 * `deudaOtrosGrupos` y no entran en la versión, así un pago de otro grupo no invalida esta revisión. Sin `grupo` ni
 * `pedidoId` (cobros guardados antes del cambio) o con la bandera apagada, el reparto sigue siendo por titular.
 */
export async function prepararCobroFiado(clienteId: string, db: Lectura = prisma, pedidoId?: string, grupo?: GrupoDeuda): Promise<PreparacionCobroFiado | null> {
  const [cliente, candidatas, metodosPorConfirmar] = await Promise.all([
    db.cliente.findUnique({ where: { id: clienteId }, select: { nombre: true, apellido: true } }),
    db.pedido.findMany({ where: { clienteId, estadoEntrega: { notIn: ['CANCELADO', 'ANULADO'] }, saldo: { gt: 0 } },
      orderBy: [{ fecha: 'asc' }, { numero: 'asc' }],
      select: { id: true, numero: true, fecha: true, total: true, totalPagado: true, saldo: true, estadoEntrega: true,
        factura: { select: { id: true, numero: true, estado: true, saldo: true, montoPagado: true } },
        entregadoAt: true, promesaPagoFecha: true, negocioId: true },
    }),
    leerMetodosRequierenConfirmacion(db),
  ])
  if (!cliente) return null
  const exigibles = await leerExigibles(db, { id: { in: candidatas.map(p => p.id) } })
  const delTitular = candidatas.filter(p => (exigibles.get(p.id) ?? 0) > 0)
  const porNegocio = cobroFiadoPorNegocioActivo()
  const delPedido = pedidoId ? candidatas.find(p => p.id === pedidoId) : undefined
  const grupoEfectivo: GrupoDeuda | undefined = !porNegocio ? undefined
    : delPedido ? { negocioId: delPedido.negocioId } : pedidoId ? undefined : grupo
  const enGrupo = (p: { negocioId: string | null }) => !grupoEfectivo || p.negocioId === grupoEfectivo.negocioId
  const todas = delTitular.filter(enGrupo)
  const centavosOtros = delTitular.filter(p => !enGrupo(p)).reduce((sum, p) => sum + Math.round((exigibles.get(p.id) ?? 0) * 100), 0)
  const negocio = grupoEfectivo?.negocioId
    ? await db.negocio.findUnique({ where: { id: grupoEfectivo.negocioId }, select: { nombre: true } }) : null
  // El orden de `todas` es el del reparto (fecha, número): lo que esté antes del pedido se paga antes.
  const indice = pedidoId ? todas.findIndex(p => p.id === pedidoId) : -1
  const raw = pedidoId ? (indice >= 0 ? [todas[indice]] : []) : todas
  const anteriores = indice > 0 ? todas.slice(0, indice) : []
  const pedidos: DeudaFiado[] = raw.map(p => ({ id: p.id, numero: p.numero, fecha: p.fecha.toISOString(),
    total: Number(p.total), totalPagado: Number(p.totalPagado), saldo: Number(p.saldo), exigible: exigibles.get(p.id) ?? 0, estadoEntrega: p.estadoEntrega,
    factura: p.factura ? { id: p.factura.id, numero: p.factura.numero } : null,
    ...(pedidoId ? { entregadoAt: p.entregadoAt?.toISOString() ?? null, promesaPagoFecha: p.promesaPagoFecha?.toISOString() ?? null } : {}) }))
  // La versión no cambia para el cobro de Fiados: no incluye los campos agregados por #597.
  const base = raw.map(({ entregadoAt: _e, promesaPagoFecha: _p, negocioId: _n, ...resto }) => resto)
  return { clienteId, clienteNombre: [cliente.nombre, cliente.apellido].filter(Boolean).join(' '), pedidos,
    deudaTotal: pedidos.reduce((sum, p) => sum + Math.round((p.exigible ?? p.saldo) * 100), 0) / 100,
    metodosPorConfirmar,
    ...(pedidoId ? { deudaAnterior: { cantidad: anteriores.length, masAntiguaNumero: anteriores[0]?.numero ?? 0 } } : {}),
    ...(grupoEfectivo ? { grupo: { negocioId: grupoEfectivo.negocioId, nombre: negocio?.nombre ?? null }, deudaOtrosGrupos: centavosOtros / 100 } : {}),
    // Sin grupo la huella es la de antes (cobros guardados sin conexión); con grupo se agrega para no confundir revisiones.
    version: huellaCobroFiado({ clienteId, raw: base, exigibles: pedidos.map(p => p.exigible), metodosPorConfirmar,
      ...(pedidoId ? { pedidoId, anteriores: anteriores.length } : {}),
      ...(grupoEfectivo ? { negocioId: grupoEfectivo.negocioId } : {}) }),
  }
}

/**
 * #1203: misma lectura que «Cobrar fiado», partida alrededor del pedido que la oficina entrega. Se usa en la
 * revisión (pantalla) y, bajo CARTERA, al registrar: así ambos calculan el mismo reparto. El pedido que se entrega
 * nunca figura en las listas (su tope es su saldo, no lo exigible). La venta sin cliente no tiene deudas.
 */
export async function prepararCobroEntrega(clienteId: string, pedidoId: string, db: Lectura = prisma): Promise<PreparacionCobroEntrega | null> {
  const pedido = await db.pedido.findUnique({ where: { id: pedidoId }, select: { clienteId: true, fecha: true, numero: true, negocioId: true } })
  if (!pedido || pedido.clienteId !== clienteId) return null
  const vacia: PreparacionCobroEntrega = { clienteId, pedidoId, clienteNombre: '', activo: false, anteriores: [], posteriores: [], metodosPorConfirmar: [] }
  if (!cobroEntregaFifoActivo() || isConsumidorFinalCanonical(clienteId)) return vacia
  // #1039: solo las deudas del grupo del pedido que se entrega (su negocio, o sin negocio).
  const prep = await prepararCobroFiado(clienteId, db, undefined, { negocioId: pedido.negocioId })
  if (!prep) return null
  return { ...vacia, clienteNombre: prep.clienteNombre, activo: true, ...partirDeudasAlrededor(prep.pedidos, { id: pedidoId, fecha: pedido.fecha, numero: pedido.numero }),
    metodosPorConfirmar: prep.metodosPorConfirmar }
}

/**
 * Parte las deudas de un cliente alrededor del pedido que se entrega, en el orden del reparto (fecha, número).
 * El pedido que se entrega nunca figura en las listas. Lo usan la oficina (#1203) y la hoja del repartidor (#1224).
 */
export function partirDeudasAlrededor(deudas: DeudaFiado[], pedido: { id: string; fecha: Date; numero: number }): { anteriores: DeudaFiado[]; posteriores: DeudaFiado[] } {
  const fecha = pedido.fecha.toISOString()
  const otras = deudas.filter(p => p.id !== pedido.id)
  const esAnterior = (p: DeudaFiado) => p.fecha < fecha || (p.fecha === fecha && p.numero < pedido.numero)
  return { anteriores: otras.filter(esAnterior), posteriores: otras.filter(p => !esAnterior(p)) }
}

export interface RegistroCobroFiado {
  operacion: 'COBRO_FIADO_V2'
  huella: string
  resultado: ResultadoCobroFiado
}

export function leerResultadoFiado(datos: string): RegistroCobroFiado | null {
  try {
    const value: unknown = JSON.parse(datos)
    if (!value || typeof value !== 'object' || !('operacion' in value)
      || value.operacion !== 'COBRO_FIADO_V2' || !('huella' in value) || typeof value.huella !== 'string'
      || !('resultado' in value) || !value.resultado || typeof value.resultado !== 'object') return null
    const r = value.resultado
    if (!('clienteId' in r) || typeof r.clienteId !== 'string' || !('pagosAplicados' in r) || !Array.isArray(r.pagosAplicados)) return null
    // El resultado lo escribe únicamente este handler, en la misma tx del pago.
    return value as RegistroCobroFiado
  } catch { return null }
}

export interface ErrorCobroPedido { code: string; message: string; status: 400 | 409 }

/**
 * #597: el cobro de UN pedido (lista de Pedidos) solo aplica a un pedido entregado HOY, con saldo, de un
 * cliente real y sin otra deuda que el reparto por antigüedad pagaría antes (si no, el dinero iría al pedido
 * equivocado). Todo lo demás es un fiado y se cobra en Fiados.
 * #1001 (decisión del PO, 24-nov-2026): una promesa de pago (venta fiada a propósito) YA NO bloquea el cobro de lo
 * entregado hoy. Hasta el corte ese cliente no figura en Fiados, así que sin esto no había dónde cobrarlo. Los
 * resguardos de integridad (solo este pedido, entregado hoy, sin deuda anterior, monto ≤ saldo) no cambian.
 * `montoCentavos` se valida solo al registrar: el cobro de un pedido nunca genera saldo a favor.
 */
export function errorCobroPedido(prep: PreparacionCobroFiado, clienteId: string, montoCentavos?: number): ErrorCobroPedido | null {
  if (isConsumidorFinalCanonical(clienteId)) return { code: 'CONSUMIDOR_FINAL', status: 400,
    message: 'Las ventas sin cliente se cobran completas al vender; no tienen saldo pendiente.' }
  const pedido = prep.pedidos[0]
  if (!pedido) return { code: 'SIN_DEUDA', status: 400,
    message: 'Este pedido no tiene saldo por cobrar o todavía no está entregado.' }
  // Día de la entrega; si no se registró (ventas inmediatas antiguas), el del pedido.
  if (diaBogota(new Date(pedido.entregadoAt ?? pedido.fecha)) !== todayStringBogota()) return { code: 'PEDIDO_NO_ES_DEL_DIA', status: 409,
    message: 'Este pedido no se entregó hoy, por eso es un fiado. Cóbralo en la pestaña Fiados.' }
  if (prep.deudaAnterior && prep.deudaAnterior.cantidad > 0) return { code: 'CLIENTE_CON_DEUDA_ANTERIOR', status: 409,
    message: `Este cliente tiene deuda anterior (la más antigua es el pedido #${prep.deudaAnterior.masAntiguaNumero}). El pago se aplica primero a la más antigua: cóbralo en la pestaña Fiados.` }
  if (montoCentavos !== undefined && montoCentavos > Math.round((pedido.exigible ?? pedido.saldo) * 100)) return { code: 'MONTO_EXCEDE_PEDIDO', status: 400,
    message: `El monto supera el saldo del pedido (${pedido.saldo}). Registra como máximo el saldo pendiente.` }
  return null
}
