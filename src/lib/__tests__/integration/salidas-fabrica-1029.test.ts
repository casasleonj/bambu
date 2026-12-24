// @tests #1029 HU-03-B — lo que sale y vuelve a la fábrica en un intervalo. PostgreSQL real; datos sintéticos.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { movimientoFabrica } from '@/lib/salidas-fabrica'

const dia = '2026-03-24'
const h = (hora: string) => new Date(`${dia}T${hora}-05:00`)
const conteo = h('14:00:00')
const finDia = new Date(`2026-03-25T00:00:00-05:00`)
const despues = { desde: conteo, hasta: finDia }

let repartidorId: string
let adminId: string
async function pedido(fecha: Date, agua: number, extra: { embarqueId?: string; embarqueOrigenId?: string } = {}) {
  const cliente = await testPrisma.cliente.create({ data: { nombre: `Sintético ${randomUUID()}`, telefono: randomUUID(), direccion: 'Prueba', activo: true } })
  return testPrisma.pedido.create({ data: {
    clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', fecha, entregadoAt: fecha,
    estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE', total: 10000, saldo: 10000, totalPagado: 0,
    cPacaAguaEnt: agua, ...extra,
  } })
}
let numeroDia = 0
async function embarque(o: { carga: Date; cantidad: number; estado: 'EN_RUTA' | 'CERRADO' | 'CANCELADO'; llegada?: Date; devueltas?: number }) {
  return testPrisma.embarque.create({ data: {
    trabajadorId: repartidorId, fecha: o.carga, numeroDia: ++numeroDia, estado: o.estado, horaSalida: o.carga, horaLlegada: o.llegada ?? null,
    pacasAgua: o.cantidad, devueltasAgua: o.devueltas ?? 0,
    productos: { create: [{ producto: 'PACA_AGUA', cargadas: o.cantidad, devueltas: o.devueltas ?? 0 }] },
    cargas: { create: [{ createdAt: o.carga, productos: { create: [{ producto: 'PACA_AGUA', cantidad: o.cantidad }] } }] },
  } })
}

describe('#1029 HU-03-B — salidas y entradas de la fábrica', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    repartidorId = (await testPrisma.trabajador.create({ data: { nombre: `Rep ${randomUUID()}`, rol: 'REPARTIDOR', tipoPago: 'COMISION' } })).id
  })
  afterAll(disconnect)
  beforeEach(async () => {
    await testPrisma.pedido.deleteMany({})
    await testPrisma.embarque.deleteMany({})
  })

  it('una entrega directa después del conteo sale; una de antes no', async () => {
    await pedido(h('10:00:00'), 7)
    await pedido(h('15:00:00'), 10)
    const m = await movimientoFabrica(testPrisma, despues)
    expect(m.salidas.PACA_AGUA).toBe(10)
    expect(m.entradas.PACA_AGUA).toBe(0)
  })

  it('cargado ANTES del conteo y entregado después: no se vuelve a restar; lo devuelto después suma', async () => {
    const e = await embarque({ carga: h('13:00:00'), cantidad: 30, estado: 'CERRADO', llegada: h('17:00:00'), devueltas: 5 })
    await pedido(h('15:00:00'), 25, { embarqueId: e.id })
    const m = await movimientoFabrica(testPrisma, despues)
    expect(m.salidas.PACA_AGUA).toBe(0)
    expect(m.entradas.PACA_AGUA).toBe(5)
  })

  it('cargado DESPUÉS del conteo: sale al cargarse, no al entregarse (venta en ruta incluida)', async () => {
    const e = await embarque({ carga: h('15:00:00'), cantidad: 20, estado: 'EN_RUTA' })
    await pedido(h('16:00:00'), 12, { embarqueOrigenId: e.id })
    const m = await movimientoFabrica(testPrisma, despues)
    expect(m.salidas.PACA_AGUA).toBe(20)
  })

  it('#452: una recarga posterior en una misión de hace más de dos días sale en el intervalo real', async () => {
    const previa = new Date(+h('13:00:00') - 4 * 86_400_000)
    const e = await embarque({ carga: previa, cantidad: 5, estado: 'EN_RUTA' })
    await testPrisma.embarqueCarga.create({ data: { embarqueId: e.id, createdAt: h('15:00:00'), productos: { create: { producto: 'PACA_AGUA', cantidad: 3 } } } })
    await testPrisma.embarqueProducto.update({ where: { embarqueId_producto: { embarqueId: e.id, producto: 'PACA_AGUA' } }, data: { cargadas: 8 } })
    const m = await movimientoFabrica(testPrisma, despues)
    expect(m.salidas.PACA_AGUA).toBe(3)
    expect(m.entradas.PACA_AGUA).toBe(0)
  })

  it('#452: los cambios autorizados de carga se atribuyen al instante real, sin contar otros ajustes', async () => {
    const previa = new Date(+h('13:00:00') - 4 * 86_400_000)
    const e = await embarque({ carga: previa, cantidad: 5, estado: 'EN_RUTA' })
    await testPrisma.embarqueMovimiento.createMany({ data: [
      { embarqueId: e.id, tipo: 'AJUSTE_AUTORIZADO', producto: 'PACA_AGUA', cantidad: 2, destino: 'VEHICULO', createdAt: h('15:00:00'), userId: adminId, authorization: 'EDICION_CARGA_ABIERTO', metadata: { motivo: 'EDICION_CARGA_ABIERTO', effect: 'INCREASE', antes: 5, despues: 7 } },
      { embarqueId: e.id, tipo: 'AJUSTE_AUTORIZADO', producto: 'PACA_AGUA', cantidad: 1, origen: 'VEHICULO', createdAt: h('16:00:00'), userId: adminId, authorization: 'EDICION_CARGA_ABIERTO', metadata: { motivo: 'EDICION_CARGA_ABIERTO', effect: 'DECREASE', antes: 7, despues: 6 } },
      { embarqueId: e.id, tipo: 'AJUSTE_AUTORIZADO', producto: 'PACA_AGUA', cantidad: 4, destino: 'VEHICULO', createdAt: h('16:00:00'), userId: adminId, authorization: 'OTRO', metadata: { effect: 'INCREASE' } },
    ] })
    const m = await movimientoFabrica(testPrisma, despues)
    expect(m.salidas.PACA_AGUA).toBe(2)
    expect(m.entradas.PACA_AGUA).toBe(1)
  })

  it('un embarque cancelado no cuenta', async () => {
    await embarque({ carga: h('15:00:00'), cantidad: 20, estado: 'CANCELADO' })
    const m = await movimientoFabrica(testPrisma, despues)
    expect(m.salidas.PACA_AGUA).toBe(0)
  })

  it('intervalo vacío: nada', async () => {
    await pedido(h('15:00:00'), 10)
    const m = await movimientoFabrica(testPrisma, { desde: finDia, hasta: finDia })
    expect(m.salidas.PACA_AGUA).toBe(0)
  })
})
