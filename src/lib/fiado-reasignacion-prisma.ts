import { createHash } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { acquireAdvisoryLockTx } from './locks'
import type { TransactionRunner } from './fiado-traslado-prisma'
import { calcularReasignacionFiado865, proyectarExpedienteFiado865, type ExpedienteFiado865 } from './fiado-reasignacion-contract'

const centavos = (n: Prisma.Decimal) => n.mul(100).toNumber()
const dinero = (n: number) => new Prisma.Decimal(n).div(100)
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const deudaInclude = {
  abonos: { orderBy: { id: 'asc' }, select: { id: true, monto: true } },
  deducciones: { orderBy: { id: 'asc' }, select: { id: true, monto: true,
    nomina: { select: { id: true, estado: true, trabajadorId: true, fechaPago: true, descuentoDeudas: true, deduccionesDeudas: { select: { monto: true } } } },
    pagoComision: { select: { id: true, trabajadorId: true, descuentoDeuda: true, deducciones: { select: { monto: true } } } },
  } },
} as const
type Deuda = Prisma.DeudaTrabajadorGetPayload<{ include: typeof deudaInclude }>

export interface Reasignacion865Request {
  trasladoId: string
  origenId: string
  destinoTrabajadorId: string
  monto: number
  version: string
  requestKey: string
  motivo: string
  actorId: string
  authorizerId: string
  autorizacionRef: string
}

function validarRequest(r: Reasignacion865Request) {
  const campos = [r.trasladoId, r.origenId, r.destinoTrabajadorId, r.requestKey, r.motivo, r.actorId, r.authorizerId, r.autorizacionRef, r.version]
  if (campos.some(x => typeof x !== 'string' || !x.trim()) || r.requestKey.length > 256 || r.motivo.length > 4000 ||
      r.autorizacionRef.length > 512 || !/^[a-f0-9]{64}$/.test(r.version) || !Number.isSafeInteger(r.monto) || r.monto <= 0)
    throw new Error('REASIGNACION_865_REQUEST_INVALIDA')
}

/** Solo recuperación con respaldo monetario positivo. Una deducción pendiente,
 * sin pago comprobable o asociada a otro trabajador impide mover el expediente:
 * no se libera ni se considera cobrado ese importe por aproximación. */
function recuperacionAcreditada(deuda: Deuda): number {
  const positivo = (m: Prisma.Decimal) => {
    const n = centavos(m)
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error('RECUPERACION_865_NO_ACREDITADA')
    return n
  }
  let recuperado = deuda.abonos.reduce((n, a) => n + positivo(a.monto), 0)
  for (const d of deuda.deducciones) {
    const monto = positivo(d.monto)
    const { nomina, pagoComision } = d
    const totalDeducciones = (filas: readonly { monto: Prisma.Decimal }[]) =>
      filas.reduce((n, fila) => n + positivo(fila.monto), 0)
    const nominaPagada = !!nomina && nomina.estado === 'PAGADA' && !!nomina.fechaPago &&
      nomina.trabajadorId === deuda.trabajadorId &&
      centavos(nomina.descuentoDeudas) === totalDeducciones(nomina.deduccionesDeudas)
    const comisionPagada = !!pagoComision && pagoComision.trabajadorId === deuda.trabajadorId &&
      centavos(pagoComision.descuentoDeuda) === totalDeducciones(pagoComision.deducciones)
    if ((!!nomina === !!pagoComision) || (!nominaPagada && !comisionPagada))
      throw new Error('RECUPERACION_865_NO_ACREDITADA')
    recuperado += monto
  }
  if (!Number.isSafeInteger(recuperado)) throw new Error('RECUPERACION_865_NO_ACREDITADA')
  return recuperado
}

async function cargar(tx: Prisma.TransactionClient, trasladoId: string) {
  const raiz = await tx.fiadoTraslado.findUniqueOrThrow({
    where: { id: trasladoId }, include: { deuda: { include: deudaInclude },
      pedido: { select: { totalTrasladado: true } },
      reasignaciones: { orderBy: { id: 'asc' }, include: { destino: { include: deudaInclude } } } },
  })
  if (!raiz.pedido.totalTrasladado.equals(raiz.monto) || raiz.deuda.trabajadorId !== raiz.workerId) throw new Error('EXPEDIENTE_865_INCONSISTENTE')
  const deudas: Deuda[] = [raiz.deuda, ...raiz.reasignaciones.map(m => m.destino)]
  if (deudas.some(d => d.pedidoId !== raiz.pedidoId || d.tipo !== 'FIADO_NO_COBRADO')) throw new Error('EXPEDIENTE_865_INCONSISTENTE')
  const expediente: ExpedienteFiado865 = { raizId: raiz.debtId, principal: centavos(raiz.monto),
    tramos: deudas.map(d => ({ deudaId: d.id, trabajadorId: d.trabajadorId, original: centavos(d.montoOriginal),
      pendiente: centavos(d.montoPendiente),
      recuperado: recuperacionAcreditada(d) })),
    movimientos: raiz.reasignaciones.map(m => ({ id: m.id, origenId: m.origenId, destinoId: m.destinoId, monto: centavos(m.monto) })),
  }
  const proyeccion = proyectarExpedienteFiado865(expediente)
  const version = hash(JSON.stringify([trasladoId, expediente,
    deudas.map(d => [d.id, d.updatedAt.toISOString(),
      d.abonos.map(a => [a.id, centavos(a.monto)]),
      d.deducciones.map(x => [x.id, centavos(x.monto), x.nomina?.id ?? null, x.pagoComision?.id ?? null]),
    ])]))
  return { raiz, deudas, expediente, proyeccion, version }
}

/** Lectura interna. El consumidor debe proporcionar una fotografía transaccional y comprobar permisos. */
export async function leerEstadoReasignacion865(tx: Prisma.TransactionClient, trasladoId: string) {
  const { proyeccion, version } = await cargar(tx, trasladoId)
  return { ...proyeccion, version }
}

/** El único punto de entrada productivo permanece cerrado. Falta acreditación persistida
 * de autorización y revisión de todos los escritores/consumidores antes de activarlo. */
export async function executeInternalFiadoReassignment865(): Promise<never> {
  throw new Error('REASIGNACION_865_ACTIVACION_BLOQUEADA')
}

/** SOLO PRUEBAS aisladas. La autorización del request es sintética, NO una aprobación
 * real. No importar desde rutas. El mismo CHECK de activación bloquea la BD. */
export function executeFiadoReassignmentForTests865(runner: TransactionRunner, r: Reasignacion865Request) {
  validarRequest(r)
  const fingerprint = hash(JSON.stringify([r.trasladoId, r.origenId, r.destinoTrabajadorId, r.monto, r.version,
    r.requestKey, r.motivo, r.actorId, r.authorizerId, r.autorizacionRef]))
  return runner.$transaction(async tx => {
    // Raíz primero: serializa reasignaciones de un expediente. Luego los locks que
    // ya usan abonos y nómina, en orden estable; el traslado no toca CIERRE ni CARTERA.
    await tx.$queryRaw`SELECT id FROM "FiadoTraslado" WHERE id = ${r.trasladoId} FOR UPDATE`
    // Antes de adquirir locks de trabajador solo leer identidad, nunca validar
    // importes con una fotografía que podría cambiar durante un abono.
    const inicial = await tx.fiadoTraslado.findUniqueOrThrow({ where: { id: r.trasladoId },
      select: { deuda: { select: { id: true, trabajadorId: true } },
        reasignaciones: { select: { destino: { select: { id: true, trabajadorId: true } } } } } })
    const miembros = [inicial.deuda, ...inicial.reasignaciones.map(m => m.destino)]
    const trabajadores = [...new Set([...miembros.map(d => d.trabajadorId), r.destinoTrabajadorId])].sort()
    for (const id of trabajadores) await acquireAdvisoryLockTx(tx, 'DEUDA_TRABAJADOR', id)
    const previo = await tx.fiadoReasignacion.findUnique({ where: { requestKey: r.requestKey } })
    if (previo) {
      if (previo.fingerprint !== fingerprint) throw new Error('REASIGNACION_865_CONFLICTO')
      return { movimientoId: previo.id, deudaDestinoId: previo.destinoId, monto: centavos(previo.monto) }
    }
    // Bloqueo de filas protege también contra escritores que aún no usan el lock de trabajador.
    for (const id of miembros.map(d => d.id).sort())
      await tx.$queryRaw`SELECT id FROM "DeudaTrabajador" WHERE id = ${id} FOR UPDATE`
    const actual = await cargar(tx, r.trasladoId)
    // El expediente no puede adquirir nuevos miembros entre ambas lecturas;
    // la raíz ya está bloqueada. Si un escritor ajeno alteró identidad, no persistir.
    if (actual.deudas.length !== miembros.length ||
        actual.deudas.some(d => !miembros.some(m => m.id === d.id && m.trabajadorId === d.trabajadorId)) ||
        actual.version !== r.version) throw new Error('REASIGNACION_865_VERSION_OBSOLETA')
    const calculo = calcularReasignacionFiado865(actual.expediente, r.origenId, r.destinoTrabajadorId, r.monto)
    const origen = actual.deudas.find(d => d.id === r.origenId)
    if (!origen) throw new Error('REASIGNACION_865_INVALIDA')
    await tx.trabajador.findUniqueOrThrow({ where: { id: r.destinoTrabajadorId }, select: { id: true } })
    const cambio = await tx.deudaTrabajador.updateMany({ where: { id: origen.id, updatedAt: origen.updatedAt,
      montoPendiente: origen.montoPendiente }, data: { montoPendiente: dinero(calculo.origenPendiente) } })
    if (cambio.count !== 1) throw new Error('REASIGNACION_865_VERSION_OBSOLETA')
    const destino = await tx.deudaTrabajador.create({ data: {
      trabajadorId: r.destinoTrabajadorId, pedidoId: actual.raiz.pedidoId,
      createdById: r.actorId, tipo: 'FIADO_NO_COBRADO', montoOriginal: dinero(r.monto),
      montoPendiente: dinero(r.monto), descripcion: r.motivo,
    } })
    const movimiento = await tx.fiadoReasignacion.create({ data: {
      trasladoId: r.trasladoId, pedidoId: actual.raiz.pedidoId, origenId: origen.id, destinoId: destino.id,
      origenWorkerId: origen.trabajadorId, destinoWorkerId: destino.trabajadorId, actorId: r.actorId,
      authorizerId: r.authorizerId, autorizacionRef: r.autorizacionRef, motivo: r.motivo,
      requestKey: r.requestKey, fingerprint, monto: dinero(r.monto),
    } })
    const final = await cargar(tx, r.trasladoId)
    if (final.proyeccion.pendiente !== calculo.pendienteGlobal ||
        final.proyeccion.recuperado !== calculo.recuperadoGlobal) throw new Error('EXPEDIENTE_865_INCONSISTENTE')
    return { movimientoId: movimiento.id, deudaDestinoId: destino.id, monto: r.monto }
  })
}
