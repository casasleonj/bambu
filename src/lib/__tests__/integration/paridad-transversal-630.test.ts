// #630 F1-B2: gate de paridad transversal, DB aislada, sin cambiar autoridades.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { testPrisma as db, resetAndSeed, disconnect, getAdminUser } from './setup'
import { leerEntregasRango630 } from '@/lib/consultar-entregas-rango-630'
import { detalleUnidadesEntregadasDelDia } from '@/lib/unidades-entregadas-dia'
import { getVentasDelDia } from '@/lib/ventas'
import { construirResumenCierre } from '@/lib/cierre-resumen'
import { leerVentasEntregadasDiaPorPedido } from '@/modules/dashboard/infrastructure/ventas-entregadas.repository'
import { leerBalanceOperativoHoy } from '@/lib/pedidos-balance-operativo-hoy.repository'
import { leerStockArrastreDiagnostico } from '@/lib/leer-stock-arrastre-diagnostico'
import { calcularComisionRepartidor } from '@/lib/comision-repartidor'

const d1 = new Date('2033-04-12T05:00:00.000Z')
const d2 = new Date(+d1 + 86400000)
const d3 = new Date(+d2 + 86400000)
const anterior = new Date(+d1 - 86400000)
let pedidoId: string
let repartidorId: string

describe('#630 paridad física y comercial en escenario comparable', () => {
  beforeAll(async () => {
    await resetAndSeed()
    const admin = await getAdminUser()
    const cliente = await db.cliente.create({ data: { nombre: 'Paridad #630', telefono: randomUUID() } })
    const trabajador = await db.trabajador.create({ data: { nombre: 'Paridad ' + randomUUID(), rol: 'REPARTIDOR', usaMoto: true } })
    repartidorId = trabajador.id
    const p = await db.pedido.create({ data: {
      clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', estado: 'ENTREGADO',
      estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE', total: 23000, saldo: 23000, totalPagado: 0,
      fecha: new Date(+d1 + 1000), entregadoAt: d2, entregadoPorId: repartidorId,
      cPacaAguaPed: 10, cPacaAguaEnt: 10,
      items: { create: [{ producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 10,
        cantRegaloPedido: 2, cantRegaloEntrega: 2,
        regaloAutorizadoPorId: admin.id, regaloAutorizadoEn: new Date(+d1 + 1000), regaloMotivo: 'Fixture paridad #630',
        precio: 2300, subtotal: 23000 }] },
    } })
    pedidoId = p.id
    for (const [fecha, cantidad] of [[new Date(+d2 - 1), 5], [d2, 7]] as const) {
      await db.historial.create({ data: { entidad: 'Pedido', registroId: p.id, accion: 'UPDATE', fecha,
        datos: JSON.stringify({ accion: 'ENTREGA', consultaEntrega: {
          version: 1, eventoEntregaId: randomUUID(), precisionFecha: 'INSTANTE',
          fecha: fecha.toISOString(), repartidorId, cantidades: [{ producto: 'PACA_AGUA', cantidad,
            cantidadRegalo: 1, cantidadConPrecio: cantidad - 1 }],
        } }) } })
    }
    await db.cierreDia.create({ data: { fecha: anterior, stockFinAgua: 100, stockFinHielo: 0 } })
  })
  afterAll(disconnect)

  it('segundo día: mismo corte, 7 físicas, 6 comerciales, previas y regalo preservados', async () => {
    await db.$transaction(async tx => {
      const rango = { desde: d2, hasta: d3 }
      const oficial = await detalleUnidadesEntregadasDelDia(tx, rango)
      const sombra = await leerEntregasRango630(tx, rango)
      const linea = sombra.pedidos.find(p => p.pedidoId === pedidoId)?.lineas.find(l => l.producto === 'PACA_AGUA')
      expect(linea?.enRango.verificadas).toBe(7)
      expect(linea?.enRango.detalle.find(h => h.posicionRango === 'DENTRO')).toMatchObject({
        cantidad: 7, cantidadRegalo: 1, cantidadPrevia: 5, cantidadRegaloPrevia: 1,
      })
      expect(oficial.detalle.find(l => l.pedidoId === pedidoId)).toMatchObject({
        cantidad: 7, cantidadRegalo: 1, cantidadPrevia: 5, cantidadRegaloPrevia: 1,
      })
      const dashboard = await leerVentasEntregadasDiaPorPedido(tx, { start: d2, end: d3 }, oficial)
      expect(dashboard.unidades.agua).toBe(7)
      expect(dashboard.porPedidoCentavos.get(pedidoId)).toBe(6 * 2300 * 100)
      expect((await getVentasDelDia(d2, tx)).aguaVendida).toBe(7)
      expect((await construirResumenCierre(tx, '2033-04-13')).cierre.aguaVendida).toBe(7)
      const balance = await leerBalanceOperativoHoy(tx, rango, oficial)
      expect(balance.productos.find(p => p.producto === 'PACA_AGUA')?.grupos.parcialesAnteriores)
        .toMatchObject({ porGestionar: 7, entregadasHoy: 7, faltan: 0 })
      const comision = await calcularComisionRepartidor(tx, repartidorId, d2, new Date(+d3 - 1), { agua: 200, hielo: 200, botellon: 200 })
      expect(comision.entregasAgua).toBe(7)
      expect(comision.total).toBe(1400)
    }, { isolationLevel: 'RepeatableRead', timeout: 30_000 })
  }, 40_000)

  it('dos jornadas: arrastre conserva 12 físicas sin alterar obligación ni cierre histórico', async () => {
    await db.$transaction(async tx => {
      const antes = await tx.pedido.findUniqueOrThrow({ where: { id: pedidoId }, select: { total: true, saldo: true, totalPagado: true } })
      const cierreAntes = await tx.cierreDia.findUniqueOrThrow({ where: { fecha: anterior } })
      const p = await leerEntregasRango630(tx, { desde: d1, hasta: d3 })
      expect(p.pedidos.find(x => x.pedidoId === pedidoId)?.lineas[0].enRango.verificadas).toBe(12)
      const arrastre = await leerStockArrastreDiagnostico(tx, '2033-04-14')
      expect(arrastre.productos.find(x => x.producto === 'PACA_AGUA')).toMatchObject({ base: 100, entregadas: 12, saldoParcial: 88 })
      expect(await tx.pedido.findUniqueOrThrow({ where: { id: pedidoId }, select: { total: true, saldo: true, totalPagado: true } })).toEqual(antes)
      expect(await tx.cierreDia.findUniqueOrThrow({ where: { fecha: anterior } })).toEqual(cierreAntes)
    }, { isolationLevel: 'RepeatableRead', timeout: 30_000 })
  }, 40_000)
})
