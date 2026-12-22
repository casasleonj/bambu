import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Prisma } from '@prisma/client'
import { testPrisma, disconnect, resetAndSeed, getAdminUser, uniqueId } from './setup'
import type { TransactionRunner } from '../../fiado-traslado-prisma'
import { acquireAdvisoryLockTx } from '../../locks'
import { writeTransferRows } from '../../fiado-traslado-writer'
import { calculateFiadoTransfer } from '../../fiado-traslado-contract'
import { executeFiadoReassignmentForTests865, executeInternalFiadoReassignment865,
  leerEstadoReasignacion865, type Reasignacion865Request } from '../../fiado-reasignacion-prisma'

class Rollback extends Error {}
async function conRollback(fn: (tx: Prisma.TransactionClient) => Promise<void>) {
  try {
    await testPrisma.$transaction(async tx => { await fn(tx); throw new Rollback() }, { timeout: 60_000 })
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
  }
}
function ejecutor(tx: Prisma.TransactionClient): TransactionRunner {
  let n = 0
  return { $transaction: async fn => {
    const sp = `sp_reasignacion_${n++}`
    await tx.$executeRawUnsafe(`SAVEPOINT ${sp}`)
    try {
      const result = await fn(tx)
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`)
      return result
    } catch (e) {
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${sp}`)
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`)
      throw e
    }
  } }
}

let admin: { id: string }
beforeAll(async () => { await resetAndSeed(); admin = await getAdminUser() })
afterAll(disconnect)

async function escenario(tx: Prisma.TransactionClient) {
  await tx.$executeRawUnsafe('ALTER TABLE "Pedido" DROP CONSTRAINT IF EXISTS chk_pedido_traslado_inactivo_865')
  await tx.$executeRawUnsafe('ALTER TABLE "FiadoTraslado" DROP CONSTRAINT IF EXISTS chk_fiado_traslado_inactivo_865')
  await tx.$executeRawUnsafe('ALTER TABLE "Pedido" DROP CONSTRAINT IF EXISTS chk_pedido_saldo_calc')
  const cliente = await tx.cliente.create({ data: { nombre: uniqueId('cliente'), telefono: `3${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`, direccion: 'Calle 1', barrio: 'Centro', activo: true } })
  const pedido = await tx.pedido.create({ data: { clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO',
    estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE', total: 20000, totalPagado: 0, saldo: 20000,
    fecha: new Date(), fechaEntrega: new Date(), items: { create: { producto: 'PACA_AGUA', cantPedido: 2, cantEntrega: 2, precio: 10000, subtotal: 20000 } } } })
  const trabajador = await tx.trabajador.create({ data: { nombre: uniqueId('inactivo'), rol: 'REPARTIDOR', activo: false } })
  const destino = await tx.trabajador.create({ data: { nombre: uniqueId('destino'), rol: 'ADMINISTRADOR', activo: true } })
  const caso = await tx.responsibilityCase.create({ data: { clienteId: cliente.id, pedidoId: pedido.id, tipo: 'FIADO_NO_COBRADO', descripcion: 'Fixture sintético' } })
  // Se siembra una raíz sintética mediante el escritor anterior, no se modifica su puerta de producción.
  await writeTransferRows(tx, { pedidoId: pedido.id, caseId: caso.id, workerId: trabajador.id, actorId: admin.id,
    authorizerId: admin.id, reason: 'Fixture', key: uniqueId('root'), version: pedido.updatedAt.toISOString() }, 'fixture',
  calculateFiadoTransfer({ total: 2000000, paid: 0, delivered: 2000000, transferred: 0 }))
  const raiz = await tx.fiadoTraslado.findUniqueOrThrow({ where: { pedidoId: pedido.id } })
  const request: Reasignacion865Request = { trasladoId: raiz.id, origenId: raiz.debtId, destinoTrabajadorId: destino.id,
    monto: 1000000, version: (await leerEstadoReasignacion865(tx, raiz.id)).version, requestKey: uniqueId('mov'),
    motivo: 'Fixture reasignación', actorId: admin.id, authorizerId: admin.id, autorizacionRef: 'SOLO PRUEBA' }
  return { pedido, raiz, trabajador, destino, request }
}

describe('#865 tramos de reasignación en PostgreSQL', () => {
  it('mantiene privado el historial, con permisos mínimos para los roles de Prisma si existen', async () => {
    const [tabla] = await testPrisma.$queryRaw<Array<{ rls: boolean; accesoPublico: boolean }>>`
      SELECT c.relrowsecurity AS rls, EXISTS (
        SELECT 1 FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
        WHERE a.grantee = 0
      ) AS "accesoPublico"
      FROM pg_class c WHERE c.oid = 'public."FiadoReasignacion"'::regclass
    `
    expect(tabla).toEqual({ rls: true, accesoPublico: false })
    const roles = await testPrisma.$queryRaw<Array<{
      rol: string; lectura: boolean; insercion: boolean; mutacion: boolean
    }>>`
      SELECT rolname::text AS rol,
        has_table_privilege(oid, 'public."FiadoReasignacion"'::regclass, 'SELECT') AS lectura,
        has_table_privilege(oid, 'public."FiadoReasignacion"'::regclass, 'INSERT') AS insercion,
        has_table_privilege(oid, 'public."FiadoReasignacion"'::regclass,
          'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS mutacion
      FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'app_read', 'app_write')
    `
    const politicas = await testPrisma.$queryRaw<Array<{ nombre: string; comando: string; roles: string[] }>>`
      SELECT policyname::text AS nombre, cmd::text AS comando, roles::text[] AS roles
      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'FiadoReasignacion'
    `
    for (const rol of roles) {
      expect(rol).toMatchObject({
        lectura: rol.rol === 'app_read' || rol.rol === 'app_write',
        insercion: rol.rol === 'app_write', mutacion: false,
      })
      const comandos = politicas.filter(p => p.roles.includes(rol.rol)).map(p => p.comando).sort()
      expect(comandos).toEqual(rol.rol === 'app_write' ? ['INSERT', 'SELECT'] :
        rol.rol === 'app_read' ? ['SELECT'] : [])
    }
    expect(politicas.every(p => p.roles.every(r => r === 'app_read' || r === 'app_write'))).toBe(true)
  })
  it('traslada de un responsable activo a uno inactivo y luego parcialmente al administrador conservando el historial', async () => {
    await conRollback(async tx => {
      const e = await escenario(tx)
      await tx.$executeRawUnsafe('ALTER TABLE "FiadoReasignacion" DROP CONSTRAINT chk_865_reasignacion_inactiva')
      await tx.trabajador.update({ where: { id: e.trabajador.id }, data: { activo: true } })
      const inactivo = await tx.trabajador.create({ data: {
        nombre: uniqueId('responsable-original-inactivo'), rol: 'REPARTIDOR', activo: false,
      } })
      const antes = await tx.pedido.findUniqueOrThrow({ where: { id: e.pedido.id } })
      const store = ejecutor(tx)
      const primero = await executeFiadoReassignmentForTests865(store, {
        ...e.request, destinoTrabajadorId: inactivo.id, monto: 2000000,
      })
      expect(await leerEstadoReasignacion865(tx, e.raiz.id)).toMatchObject({
        principal: 2000000, pendiente: 2000000, recuperado: 0, saldada: false,
        responsables: expect.arrayContaining([
          { trabajadorId: e.trabajador.id, pendiente: 0 },
          { trabajadorId: inactivo.id, pendiente: 2000000 },
        ]),
      })
      // Abono sintético acreditado de $5.000; no es prueba de la ruta real de abonos.
      await tx.abonoDeuda.create({ data: { deudaId: primero.deudaDestinoId, monto: 5000,
        metodo: 'NEQUI', registradoPorId: admin.id } })
      await tx.deudaTrabajador.update({ where: { id: primero.deudaDestinoId }, data: { montoPendiente: 15000 } })
      const version = (await leerEstadoReasignacion865(tx, e.raiz.id)).version
      const segundoRequest = { ...e.request, origenId: primero.deudaDestinoId, monto: 1000000,
        version, requestKey: uniqueId('mov-segundo') }
      const segundo = await executeFiadoReassignmentForTests865(store, segundoRequest)
      expect(await executeFiadoReassignmentForTests865(store, segundoRequest)).toEqual(segundo)
      const final = await leerEstadoReasignacion865(tx, e.raiz.id)
      expect(final).toMatchObject({
        principal: 2000000, pendiente: 1500000, recuperado: 500000, saldada: false,
        responsables: expect.arrayContaining([
          { trabajadorId: e.trabajador.id, pendiente: 0 },
          { trabajadorId: inactivo.id, pendiente: 500000 },
          { trabajadorId: e.destino.id, pendiente: 1000000 },
        ]),
        detalle: expect.arrayContaining([
          { deudaId: e.raiz.debtId, trabajadorId: e.trabajador.id, original: 2000000, pendiente: 0, recuperado: 0, reasignado: 2000000 },
          { deudaId: primero.deudaDestinoId, trabajadorId: inactivo.id, original: 2000000, pendiente: 500000, recuperado: 500000, reasignado: 1000000 },
          { deudaId: segundo.deudaDestinoId, trabajadorId: e.destino.id, original: 1000000, pendiente: 1000000, recuperado: 0, reasignado: 0 },
        ]),
      })
      expect(final.detalle).toHaveLength(3)
      expect(await tx.fiadoReasignacion.count({ where: { trasladoId: e.raiz.id } })).toBe(2)
      expect(await tx.abonoDeuda.count({ where: { deuda: { pedidoId: e.pedido.id } } })).toBe(1)
      expect(await tx.pedido.findUniqueOrThrow({ where: { id: e.pedido.id } })).toEqual(antes)
      expect(await tx.fiadoTraslado.findUniqueOrThrow({ where: { id: e.raiz.id } })).toEqual(e.raiz)
      expect((await tx.trabajador.findUniqueOrThrow({ where: { id: inactivo.id } })).activo).toBe(false)
    })
  })
  it('mantiene cerrados el punto de entrada y la base; un intento revierte todos los cambios', async () => {
    await expect(executeInternalFiadoReassignment865()).rejects.toThrow('REASIGNACION_865_ACTIVACION_BLOQUEADA')
    await conRollback(async tx => {
      const e = await escenario(tx)
      await expect(executeFiadoReassignmentForTests865(ejecutor(tx), e.request)).rejects.toThrow()
      expect(await tx.fiadoReasignacion.count({ where: { trasladoId: e.raiz.id } })).toBe(0)
      expect(await tx.deudaTrabajador.count({ where: { pedidoId: e.pedido.id } })).toBe(1)
      expect((await leerEstadoReasignacion865(tx, e.raiz.id)).pendiente).toBe(2000000)
    })
  })
  it('reasigna saldo, conserva un abono previo y reintenta sin duplicación; no reactiva trabajador', async () => {
    await conRollback(async tx => {
      const e = await escenario(tx)
      await tx.$executeRawUnsafe('ALTER TABLE "FiadoReasignacion" DROP CONSTRAINT chk_865_reasignacion_inactiva')
      await tx.abonoDeuda.create({ data: { deudaId: e.raiz.debtId, monto: 5000, metodo: 'NEQUI', registradoPorId: admin.id } })
      await tx.deudaTrabajador.update({ where: { id: e.raiz.debtId }, data: { montoPendiente: 15000 } })
      const req = { ...e.request, version: (await leerEstadoReasignacion865(tx, e.raiz.id)).version }
      const store = ejecutor(tx)
      const antes = await tx.pedido.findUniqueOrThrow({ where: { id: e.pedido.id } })
      const res = await executeFiadoReassignmentForTests865(store, req)
      expect(await executeFiadoReassignmentForTests865(store, req)).toEqual(res)
      expect(await leerEstadoReasignacion865(tx, e.raiz.id)).toMatchObject({
        principal: 2000000, pendiente: 1500000, recuperado: 500000, saldada: false,
        responsables: [{ trabajadorId: e.trabajador.id, pendiente: 500000 }, { trabajadorId: e.destino.id, pendiente: 1000000 }],
      })
      expect(await tx.pedido.findUniqueOrThrow({ where: { id: e.pedido.id } })).toEqual(antes)
      expect(await tx.abonoDeuda.count({ where: { deuda: { pedidoId: e.pedido.id } } })).toBe(1)
      expect((await tx.trabajador.findUniqueOrThrow({ where: { id: e.trabajador.id } })).activo).toBe(false)
      await expect(executeFiadoReassignmentForTests865(store, { ...req, monto: 1 })).rejects.toThrow('REASIGNACION_865_CONFLICTO')
      await expect(executeFiadoReassignmentForTests865(store, { ...req, requestKey: uniqueId('stale') })).rejects.toThrow('REASIGNACION_865_VERSION_OBSOLETA')
      expect(await tx.fiadoReasignacion.count({ where: { trasladoId: e.raiz.id } })).toBe(1)
    })
  })
  it('invalida la versión si cambia el recibo que respalda el mismo saldo', async () => {
    await conRollback(async tx => {
      const e = await escenario(tx)
      const abono = await tx.abonoDeuda.create({ data: { deudaId: e.raiz.debtId, monto: 5000,
        metodo: 'NEQUI', registradoPorId: admin.id } })
      await tx.deudaTrabajador.update({ where: { id: e.raiz.debtId }, data: { montoPendiente: 15000 } })
      const antes = await leerEstadoReasignacion865(tx, e.raiz.id)
      await tx.abonoDeuda.delete({ where: { id: abono.id } })
      await tx.abonoDeuda.create({ data: { deudaId: e.raiz.debtId, monto: 5000,
        metodo: 'NEQUI', registradoPorId: admin.id } })
      const despues = await leerEstadoReasignacion865(tx, e.raiz.id)
      expect(despues.pendiente).toBe(antes.pendiente)
      expect(despues.version).not.toBe(antes.version)
      await expect(executeFiadoReassignmentForTests865(ejecutor(tx), { ...e.request, version: antes.version }))
        .rejects.toThrow('REASIGNACION_865_VERSION_OBSOLETA')
      expect(await tx.fiadoReasignacion.count({ where: { trasladoId: e.raiz.id } })).toBe(0)
    })
  })
  it('no confunde una deducción de nómina pendiente con recuperación efectivamente pagada', async () => {
    await conRollback(async tx => {
      const e = await escenario(tx)
      await tx.$executeRawUnsafe('ALTER TABLE "FiadoReasignacion" DROP CONSTRAINT chk_865_reasignacion_inactiva')
      const fecha = new Date()
      const nomina = await tx.nomina.create({ data: { trabajadorId: e.trabajador.id,
        fechaInicio: fecha, fechaFin: fecha, total: 15000, descuentoDeudas: 5000, estado: 'PENDIENTE' } })
      await tx.deduccionDeuda.create({ data: { nominaId: nomina.id, deudaId: e.raiz.debtId, monto: 5000 } })
      await tx.deudaTrabajador.update({ where: { id: e.raiz.debtId }, data: { montoPendiente: 15000 } })
      await expect(leerEstadoReasignacion865(tx, e.raiz.id)).rejects.toThrow('RECUPERACION_865_NO_ACREDITADA')
      await expect(executeFiadoReassignmentForTests865(ejecutor(tx), e.request)).rejects.toThrow('RECUPERACION_865_NO_ACREDITADA')
      expect(await tx.fiadoReasignacion.count({ where: { trasladoId: e.raiz.id } })).toBe(0)
      await tx.nomina.update({ where: { id: nomina.id }, data: { estado: 'PAGADA', fechaPago: fecha } })
      // Una nómina pagada tampoco acredita más descuentos que los realmente liquidados.
      await tx.nomina.update({ where: { id: nomina.id }, data: { descuentoDeudas: 4000 } })
      await expect(leerEstadoReasignacion865(tx, e.raiz.id)).rejects.toThrow('RECUPERACION_865_NO_ACREDITADA')
      await tx.nomina.update({ where: { id: nomina.id }, data: { descuentoDeudas: 5000 } })
      const estado = await leerEstadoReasignacion865(tx, e.raiz.id)
      expect(estado).toMatchObject({ principal: 2000000, recuperado: 500000, pendiente: 1500000 })
      await executeFiadoReassignmentForTests865(ejecutor(tx), { ...e.request, version: estado.version })
      expect(await leerEstadoReasignacion865(tx, e.raiz.id)).toMatchObject({ recuperado: 500000, pendiente: 1500000 })
    })
  })
  it('rechaza una deducción de una nómina ajena al responsable económico', async () => {
    await conRollback(async tx => {
      const e = await escenario(tx)
      const fecha = new Date()
      const nomina = await tx.nomina.create({ data: { trabajadorId: e.destino.id,
        fechaInicio: fecha, fechaFin: fecha, total: 15000, descuentoDeudas: 5000, estado: 'PAGADA', fechaPago: fecha } })
      await tx.deduccionDeuda.create({ data: { nominaId: nomina.id, deudaId: e.raiz.debtId, monto: 5000 } })
      await tx.deudaTrabajador.update({ where: { id: e.raiz.debtId }, data: { montoPendiente: 15000 } })
      await expect(leerEstadoReasignacion865(tx, e.raiz.id)).rejects.toThrow('RECUPERACION_865_NO_ACREDITADA')
    })
  })
  it('respeta el mismo candado de trabajador que el abono y la nómina en dos conexiones', async () => {
    await conRollback(async tx => {
      const e = await escenario(tx)
      await tx.$executeRawUnsafe('ALTER TABLE "FiadoReasignacion" DROP CONSTRAINT chk_865_reasignacion_inactiva')
      let liberar = () => {}
      let avisar = () => {}
      const espera = new Promise<void>(resolve => { liberar = resolve })
      const listo = new Promise<void>(resolve => { avisar = resolve })
      const titular = testPrisma.$transaction(async other => {
        await acquireAdvisoryLockTx(other, 'DEUDA_TRABAJADOR', e.trabajador.id)
        avisar()
        await espera
      }, { timeout: 15_000 })
      try {
        await Promise.race([listo, titular])
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '400ms'")
        await expect(executeFiadoReassignmentForTests865(ejecutor(tx), e.request)).rejects.toThrow(/lock|timeout|55P03/i)
        expect(await tx.fiadoReasignacion.count({ where: { trasladoId: e.raiz.id } })).toBe(0)
        expect((await leerEstadoReasignacion865(tx, e.raiz.id)).pendiente).toBe(2000000)
      } finally {
        liberar()
        await titular
      }
      // Liberado el lock, el mismo comando puede ejecutarse en la BD sintética.
      await executeFiadoReassignmentForTests865(ejecutor(tx), e.request)
      expect(await tx.fiadoReasignacion.count({ where: { trasladoId: e.raiz.id } })).toBe(1)
    })
  })
  it('el movimiento económico persistido no se edita ni elimina', async () => {
    await conRollback(async tx => {
      const e = await escenario(tx)
      await tx.$executeRawUnsafe('ALTER TABLE "FiadoReasignacion" DROP CONSTRAINT chk_865_reasignacion_inactiva')
      const store = ejecutor(tx)
      const res = await executeFiadoReassignmentForTests865(store, e.request)
      await expect(store.$transaction(inner => inner.fiadoReasignacion.update({
        where: { id: res.movimientoId }, data: { motivo: 'modificado' },
      }))).rejects.toThrow('REASIGNACION_865_INMUTABLE')
      await expect(store.$transaction(inner => inner.fiadoReasignacion.delete({
        where: { id: res.movimientoId },
      }))).rejects.toThrow('REASIGNACION_865_INMUTABLE')
      expect(await tx.fiadoReasignacion.count({ where: { trasladoId: e.raiz.id } })).toBe(1)
    })
  })
  it('un fallo del escritor después de crear el movimiento revierte el tramo y el saldo', async () => {
    await conRollback(async tx => {
      const e = await escenario(tx)
      await tx.$executeRawUnsafe('ALTER TABLE "FiadoReasignacion" DROP CONSTRAINT chk_865_reasignacion_inactiva')
      const base = ejecutor(tx)
      const roto: TransactionRunner = { $transaction: fn => base.$transaction(async inner => {
        await fn(inner)
        throw new Error('FALLO_INYECTADO')
      }) }
      await expect(executeFiadoReassignmentForTests865(roto, e.request)).rejects.toThrow('FALLO_INYECTADO')
      expect(await tx.fiadoReasignacion.count({ where: { trasladoId: e.raiz.id } })).toBe(0)
      expect(await tx.deudaTrabajador.count({ where: { pedidoId: e.pedido.id } })).toBe(1)
      expect((await leerEstadoReasignacion865(tx, e.raiz.id)).pendiente).toBe(2000000)
    })
  })
})
