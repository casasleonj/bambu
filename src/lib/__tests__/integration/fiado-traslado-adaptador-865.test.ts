import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Prisma } from '@prisma/client'
import { testPrisma, disconnect, resetAndSeed, getAdminUser, getRepartidorUser, uniqueId } from './setup'
import { acquireAdvisoryLockTx } from '../../locks'
import { esPedidoTrasladado } from '../../pedido-trasladado'
import { executeFiadoTransfer, type TransferRequest, type TransferStore } from '../../fiado-traslado-command'
import {
  createFiadoTransferStoreForTests, executeInternalFiadoTransfer, type TransactionRunner,
} from '../../fiado-traslado-prisma'

/** #865 F2b · adaptador de traslado contra PostgreSQL real. Todo corre dentro de una transacción externa que
 * siempre se revierte; la activación de producción sigue cerrada (se prueba que lo esté). */
class Rollback extends Error {}

async function conRollback(fn: (outer: Prisma.TransactionClient) => Promise<void>) {
  try {
    await testPrisma.$transaction(async outer => { await fn(outer); throw new Rollback() }, { timeout: 60_000 })
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
  }
}

/** Cada llamada del adaptador es atómica con un SAVEPOINT, como lo sería su propia transacción. */
function ejecutor(outer: Prisma.TransactionClient): TransactionRunner {
  let n = 0
  return {
    $transaction: async fn => {
      const sp = `sp_traslado_${n++}`
      await outer.$executeRawUnsafe(`SAVEPOINT ${sp}`)
      try {
        const r = await fn(outer)
        await outer.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`)
        return r
      } catch (e) {
        await outer.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${sp}`)
        await outer.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`)
        throw e
      }
    },
  }
}

/** Retira solo dentro de la transacción (se revierte): el bloqueo de inactivo y el CHECK antiguo de producción. */
async function abrirActivacionSoloEnEstaTransaccion(outer: Prisma.TransactionClient) {
  await outer.$executeRawUnsafe('ALTER TABLE "Pedido" DROP CONSTRAINT IF EXISTS chk_pedido_traslado_inactivo_865')
  await outer.$executeRawUnsafe('ALTER TABLE "FiadoTraslado" DROP CONSTRAINT IF EXISTS chk_fiado_traslado_inactivo_865')
  await outer.$executeRawUnsafe('ALTER TABLE "Pedido" DROP CONSTRAINT IF EXISTS chk_pedido_saldo_calc')
}

interface Escenario { pedidoId: string; caseId: string; workerId: string; clienteId: string }

async function crearEscenario(outer: Prisma.TransactionClient, o: {
  total?: number; saldo?: number; pagado?: number; estadoEntrega?: 'ENTREGADO' | 'EN_RUTA'; workerActivo?: boolean; workerId?: string
} = {}): Promise<Escenario> {
  if (o.saldo !== undefined) await outer.$executeRawUnsafe('ALTER TABLE "Pedido" DROP CONSTRAINT IF EXISTS chk_pedido_traslado_balance')
  const total = o.total ?? 26000
  const pagado = o.pagado ?? 0
  const cliente = await outer.cliente.create({ data: { nombre: `Cliente 865 ${uniqueId('c')}`, telefono: `3${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`, direccion: 'Calle 1', barrio: 'Centro', activo: true } })
  const estadoEntrega = o.estadoEntrega ?? 'ENTREGADO'
  const pedido = await outer.pedido.create({ data: {
    clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', estado: estadoEntrega, estadoEntrega, estadoPago: pagado > 0 ? 'PARCIAL' : 'PENDIENTE',
    total, totalPagado: pagado, saldo: o.saldo ?? total - pagado, fecha: new Date(), fechaEntrega: new Date(),
    items: { create: { producto: 'PACA_AGUA', cantPedido: 2, cantEntrega: estadoEntrega === 'ENTREGADO' ? 2 : 0, precio: total / 2, subtotal: total } },
  } })
  const worker = o.workerId ? { id: o.workerId } : await outer.trabajador.create({ data: { nombre: `Trabajador 865 ${uniqueId('w')}`, rol: 'REPARTIDOR', activo: o.workerActivo ?? true } })
  const caso = await outer.responsibilityCase.create({ data: { clienteId: cliente.id, pedidoId: pedido.id, tipo: 'FIADO_NO_COBRADO', descripcion: 'Fiado no cobrado (prueba #865)' } })
  return { pedidoId: pedido.id, caseId: caso.id, workerId: worker.id, clienteId: cliente.id }
}

async function version(outer: Prisma.TransactionClient, pedidoId: string) {
  return (await outer.pedido.findUniqueOrThrow({ where: { id: pedidoId }, select: { updatedAt: true } })).updatedAt.toISOString()
}

function solicitud(e: Escenario, actorId: string, v: string, extra: Partial<TransferRequest> = {}): TransferRequest {
  return { pedidoId: e.pedidoId, caseId: e.caseId, workerId: e.workerId, actorId, authorizerId: actorId,
    reason: 'Faltante comprobado en la entrega', key: uniqueId('k'), version: v, ...extra }
}

async function conteos(outer: Prisma.TransactionClient, e: Escenario) {
  return {
    deudas: await outer.deudaTrabajador.count({ where: { pedidoId: e.pedidoId } }),
    traslados: await outer.fiadoTraslado.count({ where: { pedidoId: e.pedidoId } }),
    caso: (await outer.responsibilityCase.findUniqueOrThrow({ where: { id: e.caseId } })).estado,
    pedido: await outer.pedido.findUniqueOrThrow({ where: { id: e.pedidoId } }),
  }
}

let admin: { id: string }
let repartidor: { id: string }

beforeAll(async () => {
  await resetAndSeed()
  admin = await getAdminUser()
  repartidor = await getRepartidorUser()
})
afterAll(disconnect)

describe('#865 F2b · bloqueos explícitos de activación', () => {
  it('la base rechaza cualquier traslado mientras las restricciones de inactivo estén instaladas', async () => {
    await conRollback(async outer => {
      const e = await crearEscenario(outer)
      const v = await version(outer, e.pedidoId)
      const store = createFiadoTransferStoreForTests(ejecutor(outer), admin.id)
      await expect(executeFiadoTransfer(store, solicitud(e, admin.id, v))).rejects.toThrow()
      const c = await conteos(outer, e)
      expect(c).toMatchObject({ deudas: 0, traslados: 0, caso: 'ABIERTA' })
      expect(Number(c.pedido.totalTrasladado)).toBe(0)
      expect(Number(c.pedido.saldo)).toBe(26000)
    })
  })

  it('el punto de entrada de producción sigue cerrado y no escribe nada', async () => {
    await conRollback(async outer => {
      const e = await crearEscenario(outer)
      const v = await version(outer, e.pedidoId)
      await abrirActivacionSoloEnEstaTransaccion(outer)
      await expect(executeInternalFiadoTransfer(ejecutor(outer), admin.id, solicitud(e, admin.id, v)))
        .rejects.toThrow('TRANSFER_ACTIVATION_BLOCKED')
      expect(await conteos(outer, e)).toMatchObject({ deudas: 0, traslados: 0, caso: 'ABIERTA' })
    })
  })
})

describe('#865 F2b · escritor con la activación abierta SOLO dentro de la transacción de prueba', () => {
  it('traslada el saldo exigible completo, deja trazabilidad y conserva dinero, pagos y venta', async () => {
    await conRollback(async outer => {
      await abrirActivacionSoloEnEstaTransaccion(outer)
      const e = await crearEscenario(outer, { total: 26000, pagado: 6000 })
      const v = await version(outer, e.pedidoId)
      const req = solicitud(e, admin.id, v)
      const r = await executeFiadoTransfer(createFiadoTransferStoreForTests(ejecutor(outer), admin.id), req)
      expect(r.amount).toBe(2000000)
      const c = await conteos(outer, e)
      expect(c).toMatchObject({ deudas: 1, traslados: 1, caso: 'RESUELTA_CON_CARGO' })
      expect(Number(c.pedido.totalTrasladado)).toBe(20000)
      expect(Number(c.pedido.saldo)).toBe(0)
      expect(Number(c.pedido.totalPagado)).toBe(6000)
      expect(Number(c.pedido.total)).toBe(26000)
      const deuda = await outer.deudaTrabajador.findUniqueOrThrow({ where: { id: r.debtId } })
      expect(deuda).toMatchObject({ pedidoId: e.pedidoId, trabajadorId: e.workerId, tipo: 'FIADO_NO_COBRADO', createdById: admin.id })
      expect(Number(deuda.montoPendiente)).toBe(20000)
      const t = await outer.fiadoTraslado.findUniqueOrThrow({ where: { pedidoId: e.pedidoId } })
      expect(t).toMatchObject({ debtId: r.debtId, workerId: e.workerId, actorId: admin.id, authorizerId: admin.id, requestKey: req.key })
      expect(Number(t.monto)).toBe(20000)
    })
  })

  it('un reintento idéntico devuelve el mismo resultado sin crear otra deuda', async () => {
    await conRollback(async outer => {
      await abrirActivacionSoloEnEstaTransaccion(outer)
      const e = await crearEscenario(outer)
      const req = solicitud(e, admin.id, await version(outer, e.pedidoId))
      const store = createFiadoTransferStoreForTests(ejecutor(outer), admin.id)
      const a = await executeFiadoTransfer(store, req)
      const b = await executeFiadoTransfer(store, req)
      expect(b).toEqual(a)
      expect(await conteos(outer, e)).toMatchObject({ deudas: 1, traslados: 1 })
    })
  })

  it('misma clave con otro pedido, o mismo pedido con otra clave o responsable, es conflicto', async () => {
    await conRollback(async outer => {
      await abrirActivacionSoloEnEstaTransaccion(outer)
      const e1 = await crearEscenario(outer)
      const e2 = await crearEscenario(outer)
      const store = createFiadoTransferStoreForTests(ejecutor(outer), admin.id)
      const req1 = solicitud(e1, admin.id, await version(outer, e1.pedidoId))
      await executeFiadoTransfer(store, req1)
      await expect(executeFiadoTransfer(store, solicitud(e2, admin.id, await version(outer, e2.pedidoId), { key: req1.key })))
        .rejects.toThrow('TRANSFER_CONFLICT')
      await expect(executeFiadoTransfer(store, { ...req1, key: uniqueId('otra') })).rejects.toThrow('TRANSFER_CONFLICT')
      await expect(executeFiadoTransfer(store, { ...req1, workerId: e2.workerId })).rejects.toThrow('TRANSFER_CONFLICT')
      expect(await conteos(outer, e2)).toMatchObject({ deudas: 0, traslados: 0, caso: 'ABIERTA' })
      expect(await conteos(outer, e1)).toMatchObject({ deudas: 1, traslados: 1 })
    })
  })

  it('un fallo después de escribir revierte todo: deuda, caso, traslado y saldo', async () => {
    await conRollback(async outer => {
      await abrirActivacionSoloEnEstaTransaccion(outer)
      const e = await crearEscenario(outer)
      const base = createFiadoTransferStoreForTests(ejecutor(outer), admin.id)
      const roto: TransferStore = {
        transaction: fn => base.transaction(tx => fn({
          ...tx,
          persist: async (...args) => { await tx.persist(...args); throw new Error('FALLO_INYECTADO') },
        })),
      }
      await expect(executeFiadoTransfer(roto, solicitud(e, admin.id, await version(outer, e.pedidoId)))).rejects.toThrow('FALLO_INYECTADO')
      const c = await conteos(outer, e)
      expect(c).toMatchObject({ deudas: 0, traslados: 0, caso: 'ABIERTA' })
      expect(Number(c.pedido.totalTrasladado)).toBe(0)
      expect(Number(c.pedido.saldo)).toBe(26000)
    })
  })

  it('una versión obsoleta (el pedido cambió) no traslada nada', async () => {
    await conRollback(async outer => {
      await abrirActivacionSoloEnEstaTransaccion(outer)
      const e = await crearEscenario(outer)
      const vieja = await version(outer, e.pedidoId)
      await outer.pedido.update({ where: { id: e.pedidoId }, data: { updatedAt: new Date(Date.now() + 5000) } })
      await expect(executeFiadoTransfer(createFiadoTransferStoreForTests(ejecutor(outer), admin.id), solicitud(e, admin.id, vieja)))
        .rejects.toThrow('STALE_TRANSFER_VERSION')
      expect(await conteos(outer, e)).toMatchObject({ deudas: 0, traslados: 0, caso: 'ABIERTA' })
    })
  })
})

describe('#865 F2b · autorización y elegibilidad adversariales', () => {
  const rechaza = async (armar: (outer: Prisma.TransactionClient) => Promise<{ e: Escenario; actor: string; extra?: Partial<TransferRequest> }>, mensaje: string) => {
    await conRollback(async outer => {
      await abrirActivacionSoloEnEstaTransaccion(outer)
      const { e, actor, extra } = await armar(outer)
      const v = await version(outer, e.pedidoId)
      await expect(executeFiadoTransfer(createFiadoTransferStoreForTests(ejecutor(outer), actor), solicitud(e, actor, v, extra)))
        .rejects.toThrow(mensaje)
      expect(await conteos(outer, e)).toMatchObject({ deudas: 0, traslados: 0, caso: 'ABIERTA' })
    })
  }

  it('un rol sin permiso no puede trasladar', () => rechaza(async o => ({ e: await crearEscenario(o), actor: repartidor.id }), 'FORBIDDEN_TRANSFER'))
  it('el autorizador no puede ser otra persona (sin autorización delegada)', () =>
    rechaza(async o => ({ e: await crearEscenario(o), actor: admin.id, extra: { authorizerId: repartidor.id } }), 'FORBIDDEN_TRANSFER'))
  it('un trabajador inactivo no puede recibir la deuda', () =>
    rechaza(async o => ({ e: await crearEscenario(o, { workerActivo: false }), actor: admin.id }), 'INELIGIBLE_TRANSFER'))
  it('un pedido no entregado (entrega parcial o en ruta) no se traslada', () =>
    rechaza(async o => ({ e: await crearEscenario(o, { estadoEntrega: 'EN_RUTA' }), actor: admin.id }), 'INELIGIBLE_TRANSFER'))
  it('un caso que pertenece a otro pedido no sirve', async () => {
    await conRollback(async outer => {
      await abrirActivacionSoloEnEstaTransaccion(outer)
      const e1 = await crearEscenario(outer)
      const e2 = await crearEscenario(outer)
      const v = await version(outer, e1.pedidoId)
      await expect(executeFiadoTransfer(createFiadoTransferStoreForTests(ejecutor(outer), admin.id), solicitud(e1, admin.id, v, { caseId: e2.caseId })))
        .rejects.toThrow('INELIGIBLE_TRANSFER')
      expect(await conteos(outer, e1)).toMatchObject({ deudas: 0, traslados: 0, caso: 'ABIERTA' })
    })
  })
  it('si saldo y entregado-menos-pagado no coinciden queda «por conciliar» y no se traslada', () =>
    rechaza(async o => ({ e: await crearEscenario(o, { total: 26000, saldo: 20000 }), actor: admin.id }), 'EXIGIBLE_MISMATCH'))
})

describe('#865 F2b · concurrencia real con dos conexiones', () => {
  it('mientras un traslado está en curso, el trabajador no puede desactivarse', async () => {
    const seed = await testPrisma.trabajador.findFirstOrThrow({ where: { activo: true } })
    const e = await testPrisma.$transaction(async tx => crearEscenario(tx, { workerId: seed.id }))
    try {
      let liberar: () => void = () => undefined
      const espera = new Promise<void>(res => { liberar = res })
      let bloqueado: () => void = () => undefined
      const listo = new Promise<void>(res => { bloqueado = res })
      const store = createFiadoTransferStoreForTests(testPrisma, admin.id)
      const req = solicitud(e, admin.id, await testPrisma.pedido.findUniqueOrThrow({ where: { id: e.pedidoId } }).then(p => p.updatedAt.toISOString()))
      const enCurso = store.transaction(async tx => { await tx.authorizeAndLock(req); bloqueado(); await espera })
      await listo
      await expect(testPrisma.$transaction(async tx => {
        await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '400ms'`)
        await tx.trabajador.update({ where: { id: e.workerId }, data: { activo: false } })
      })).rejects.toThrow(/lock|timeout|55P03/i)
      liberar()
      await enCurso
      await testPrisma.trabajador.update({ where: { id: e.workerId }, data: { activo: false } })
      expect((await testPrisma.trabajador.findUniqueOrThrow({ where: { id: e.workerId } })).activo).toBe(false)
    } finally {
      await testPrisma.trabajador.update({ where: { id: e.workerId }, data: { activo: true } })
      await testPrisma.responsibilityCase.deleteMany({ where: { id: e.caseId } })
      await testPrisma.pedidoItem.deleteMany({ where: { pedidoId: e.pedidoId } })
      await testPrisma.pedido.deleteMany({ where: { id: e.pedidoId } })
      await testPrisma.cliente.deleteMany({ where: { id: e.clienteId } })
    }
  }, 30_000)
})


describe('#865 F2d · un cobro no se entrelaza con un traslado del mismo cliente', () => {
  it('mientras el traslado tiene la cartera del cliente, un cobro (mismo candado CARTERA) espera y no avanza', async () => {
    const seed = await testPrisma.trabajador.findFirstOrThrow({ where: { activo: true } })
    const e = await testPrisma.$transaction(async tx => crearEscenario(tx, { workerId: seed.id }))
    try {
      let liberar: () => void = () => undefined
      const espera = new Promise<void>(res => { liberar = res })
      let bloqueado: () => void = () => undefined
      const listo = new Promise<void>(res => { bloqueado = res })
      const store = createFiadoTransferStoreForTests(testPrisma, admin.id)
      const req = solicitud(e, admin.id, await testPrisma.pedido.findUniqueOrThrow({ where: { id: e.pedidoId } }).then(p => p.updatedAt.toISOString()))
      const enCurso = store.transaction(async tx => { await tx.authorizeAndLock(req); bloqueado(); await espera })
      await listo
      await expect(testPrisma.$transaction(async tx => {
        await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '400ms'`)
        await acquireAdvisoryLockTx(tx, 'CARTERA', e.clienteId)
      })).rejects.toThrow(/lock|timeout|55P03/i)
      liberar()
      await enCurso
      await testPrisma.$transaction(async tx => { await acquireAdvisoryLockTx(tx, 'CARTERA', e.clienteId) })
    } finally {
      await testPrisma.responsibilityCase.deleteMany({ where: { id: e.caseId } })
      await testPrisma.pedidoItem.deleteMany({ where: { pedidoId: e.pedidoId } })
      await testPrisma.pedido.deleteMany({ where: { id: e.pedidoId } })
      await testPrisma.cliente.deleteMany({ where: { id: e.clienteId } })
    }
  }, 30_000)
})


describe('#865 F2c · guarda de la base sobre pedidos ya trasladados', () => {
  async function trasladado(outer: Prisma.TransactionClient) {
    await abrirActivacionSoloEnEstaTransaccion(outer)
    const e = await crearEscenario(outer, { total: 26000, pagado: 6000 })
    const v = await version(outer, e.pedidoId)
    await executeFiadoTransfer(createFiadoTransferStoreForTests(ejecutor(outer), admin.id), solicitud(e, admin.id, v))
    return e
  }

  it.each([
    ['pagar más', 'UPDATE "Pedido" SET "totalPagado" = "totalPagado" + 1000 WHERE id = $1'],
    ['cambiar el total', 'UPDATE "Pedido" SET total = total - 1000 WHERE id = $1'],
    ['cambiar el saldo', 'UPDATE "Pedido" SET saldo = 500 WHERE id = $1'],
    ['revertir el traslado', 'UPDATE "Pedido" SET "totalTrasladado" = 0 WHERE id = $1'],
  ])('rechaza %s con PEDIDO_TRASLADADO', async (_n, sql) => {
    await conRollback(async outer => {
      const e = await trasladado(outer)
      await expect(outer.$executeRawUnsafe(sql, e.pedidoId)).rejects.toThrow('PEDIDO_TRASLADADO')
    })
  })

  it('un pedido sin traslado conserva el comportamiento de siempre', async () => {
    await conRollback(async outer => {
      await abrirActivacionSoloEnEstaTransaccion(outer)
      const e = await crearEscenario(outer, { total: 26000, pagado: 6000 })
      await outer.$executeRawUnsafe('UPDATE "Pedido" SET "totalPagado" = "totalPagado" + 1000, saldo = saldo - 1000 WHERE id = $1', e.pedidoId)
    })
  })
})

describe('#865 F2d · la guarda llega reconocible por el ORM', () => {
  it('pagar, corregir o anular un pedido trasladado produce un error que esPedidoTrasladado reconoce', async () => {
    await conRollback(async outer => {
      await abrirActivacionSoloEnEstaTransaccion(outer)
      const e = await crearEscenario(outer, { total: 26000, pagado: 6000 })
      const v = await version(outer, e.pedidoId)
      await executeFiadoTransfer(createFiadoTransferStoreForTests(ejecutor(outer), admin.id), solicitud(e, admin.id, v))
      const cambios: Prisma.PedidoUpdateInput[] = [{ totalPagado: 99 }, { total: 1 }, { saldo: 5 }, { estado: 'ANULADO' }]
      for (const data of cambios) {
        const sp = `sp_orm_${Object.keys(data)[0]}`
        await outer.$executeRawUnsafe(`SAVEPOINT ${sp}`)
        let error: unknown
        try { await outer.pedido.update({ where: { id: e.pedidoId }, data }) } catch (err) { error = err }
        await outer.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${sp}`)
        expect(esPedidoTrasladado(error), JSON.stringify(data)).toBe(true)
      }
    })
  })
})
