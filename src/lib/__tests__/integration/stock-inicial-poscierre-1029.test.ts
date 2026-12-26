// @tests #1029 HU-03-B — el día siguiente empieza con lo guardado al cerrar menos lo que salió de la fábrica después de
// cerrar ese mismo día (decisión del dueño 22-dic). Solo para cierres con la regla nueva. PostgreSQL real.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { testPrisma, resetAndSeed, disconnect } from './setup'
import { resolverStockInicial } from '@/lib/stock-inicial'

const ayer = '2026-03-23'
const inicioAyer = new Date(`${ayer}T00:00:00-05:00`)
const inicioHoy = new Date(`2026-03-24T00:00:00-05:00`)
const cerradoA = new Date(`${ayer}T18:00:00-05:00`)

async function cierre(stockFinAgua: number, nuevo: boolean) {
  await testPrisma.cierreDia.create({ data: {
    fecha: inicioAyer, numPedidos: 0, totalVentas: 0, cobrado: 0, fiado: 0, efectivo: 0, transferencia: 0, nequi: 0, daviplata: 0, bono: 0,
    baseDia: 0, comisiones: 0, salarios: 0, gastos: 0, netoCaja: 0, stockIniAgua: 0, prodAgua: 0, stockFinAgua,
    stockIniHielo: 0, prodHielo: 0, stockFinHielo: 20, stockFinBotellon: 4, createdAt: cerradoA,
    reporte: nuevo ? { inventarioCalculadoV1: true } : {},
  } })
}
async function venta(agua: number, cuando: Date) {
  const cliente = await testPrisma.cliente.create({ data: { nombre: `Sintético ${randomUUID()}`, telefono: randomUUID(), direccion: 'Prueba', activo: true } })
  await testPrisma.pedido.create({ data: {
    clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', fecha: cuando, entregadoAt: cuando,
    estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE', total: 10000, saldo: 10000, totalPagado: 0, cPacaAguaEnt: agua,
  } })
}

describe('#1029 HU-03-B — inicial del día siguiente', () => {
  beforeAll(resetAndSeed)
  afterAll(disconnect)
  beforeEach(async () => {
    await testPrisma.cierreDia.deleteMany({})
    await testPrisma.pedido.deleteMany({})
  })

  it('cierre con la regla nueva: 88 − 3 que salieron después de cerrar = 85', async () => {
    await cierre(88, true)
    await venta(5, new Date(`${ayer}T10:00:00-05:00`)) // antes del cierre: ya estaba en el día
    await venta(3, new Date(`${ayer}T19:30:00-05:00`)) // después del cierre, mismo día
    await venta(7, new Date(`2026-03-24T08:00:00-05:00`)) // del día siguiente: no toca el inicial
    const s = await resolverStockInicial(testPrisma, inicioHoy)
    expect(s.stockIniAgua).toBe(85)
    expect(s.stockIniHielo).toBe(20)
    expect(s.stockIniBotellon).toBe(4)
  })

  it('nunca negativo', async () => {
    await cierre(2, true)
    await venta(3, new Date(`${ayer}T19:30:00-05:00`))
    expect((await resolverStockInicial(testPrisma, inicioHoy)).stockIniAgua).toBe(0)
  })

  it('cierre anterior a la regla: no cambia (88)', async () => {
    await cierre(88, false)
    await venta(3, new Date(`${ayer}T19:30:00-05:00`))
    expect((await resolverStockInicial(testPrisma, inicioHoy)).stockIniAgua).toBe(88)
  })
})
