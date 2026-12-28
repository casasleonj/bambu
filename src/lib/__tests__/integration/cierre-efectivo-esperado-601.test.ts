// @tests #601 — el conteo del efectivo se compara contra el efectivo que debe haber, no contra el neto con
// pagos digitales. Handlers y PostgreSQL reales; importes y clientes sintéticos.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { testPrisma, resetAndSeed, disconnect, getAdminUser, registrarBaseDia } from './setup'
import { startOfDayInBogota } from '@/lib/date-helpers'

const actor = { id: 'placeholder', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: actor })),
  requireRole: vi.fn(async () => ({ user: actor })),
}))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn(async () => {}) }))

import { GET as preview, POST as cerrar } from '@/app/api/cierre/route'
import { conConteosReporte } from './conteos-reporte-fixture'

const mediodia = (dia: string) => new Date(`${dia}T12:00:00-05:00`)
const request = (body: unknown) => new NextRequest('http://localhost/api/cierre', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(conConteosReporte(body)),
})
async function pedidoPagado(dia: string, total: number, pagos: Array<{ metodo: 'EFECTIVO' | 'NEQUI' | 'TRANSFERENCIA'; monto: number }>) {
  const cliente = await testPrisma.cliente.create({
    data: { nombre: `Sintético ${randomUUID()}`, telefono: randomUUID(), direccion: 'Prueba', activo: true },
  })
  const pagado = pagos.reduce((s, p) => s + p.monto, 0)
  const p = await testPrisma.pedido.create({ data: {
    clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', fecha: mediodia(dia),
    // La base exige que estadoPago sea el que corresponde a lo pagado (chk_pedido_estadopago_proyectado).
    estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: pagado >= total ? 'PAGADO' : pagado > 0 ? 'PARCIAL' : 'PENDIENTE',
    total, totalPagado: pagado, saldo: total - pagado,
  } })
  for (const pg of pagos) {
    await testPrisma.pago.create({ data: { pedidoId: p.id, monto: pg.monto, metodo: pg.metodo, createdAt: mediodia(dia) } })
  }
  return { p, cliente }
}
const leer = async (dia: string) => {
  const res = await preview(new NextRequest(`http://localhost/api/cierre?fecha=${dia}`))
  expect(res.status).toBe(200)
  return (await res.json()).cierre
}
const conteo = (arqueo: Record<number, number>) => JSON.stringify({ arqueo })
const payload = (dia: string, reporte: string, extra: Record<string, unknown> = {}) => ({
  fecha: dia, baseDia: 50000, salarios: 0, stockIniAgua: 0, prodAgua: 0, stockFinAgua: 0,
  stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0, reporte, ...extra,
})

describe('#601 — efectivo esperado en el cierre de caja', () => {
  beforeAll(async () => { await resetAndSeed(); actor.id = (await getAdminUser()).id })
  beforeEach(async () => { await testPrisma.cierreDia.deleteMany({}) })
  afterAll(disconnect)

  it('el resumen separa el efectivo de lo que llegó por Nequi y transferencia', async () => {
    const dia = '2026-03-20'
    await pedidoPagado(dia, 200000, [{ metodo: 'EFECTIVO', monto: 150000 }, { metodo: 'NEQUI', monto: 50000 }])
    await pedidoPagado(dia, 30000, [{ metodo: 'TRANSFERENCIA', monto: 30000 }])
    const c = await leer(dia)
    expect(c.efectivo).toBe(150000)
    expect(c.cobroVentasHoy).toBe(230000)
    expect(c.cobroEfectivoHoy).toBe(150000)
    expect(c.cobroDigitalHoy).toBe(80000)
    expect(c.netoCaja).toBeNull() // el neto total no cambia: el cierre lo calcula al guardar
  })

  it('gasto externo afecta neto y gastos totales, no arqueo físico ni huella', async () => {
    const dia = '2026-03-25'
    await pedidoPagado(dia, 150000, [{ metodo: 'EFECTIVO', monto: 150000 }])
    await registrarBaseDia(dia, 50000)
    const antes = await leer(dia)
    await testPrisma.gasto.create({ data: { categoria: 'OTRO', descripcion: 'Pago externo sintético', monto: 40000, metodoPago: null, fueraDeCaja: true, fecha: mediodia(dia) } })
    const previo = await leer(dia)
    expect(previo).toMatchObject({ totalGastos: 40000, gastosCajaCalculados: 0, gastosFueraDeCaja: 40000, gastosDigitales: 0, gastosSinMedio: 0 })
    expect(previo.huellaEfectivo).toBe(antes.huellaEfectivo)
    expect(previo.gastosDelDia).toEqual(expect.arrayContaining([expect.objectContaining({ metodoPago: 'FUERA_DE_CAJA', monto: 40000 })]))
    const res = await cerrar(request(payload(dia, conteo({ 100000: 2 }), { efectivoEsperadoConfirmado: 200000, huellaEfectivoConfirmada: previo.huellaEfectivo })))
    expect(res.status).toBe(201)
    const guardado = await testPrisma.cierreDia.findUniqueOrThrow({ where: { fecha: startOfDayInBogota(dia) } })
    expect(Number(guardado.gastos)).toBe(40000)
    expect(Number(guardado.netoCaja)).toBe(160000)
    expect(guardado.reporte).toMatchObject({ efectivoEsperado: 200000, totalContado: 200000, diferenciaArqueo: 0, gastosFueraDeCaja: 40000 })
  })

  it('contar solo el efectivo cuadra aunque haya pagos digitales; antes figuraba como faltante', async () => {
    const dia = '2026-03-21'
    await pedidoPagado(dia, 200000, [{ metodo: 'EFECTIVO', monto: 150000 }, { metodo: 'NEQUI', monto: 50000 }])
    await testPrisma.gasto.create({ data: { categoria: 'OTRO', descripcion: 'Prueba', monto: 20000, metodoPago: 'EFECTIVO', fecha: mediodia(dia) } })
    await testPrisma.gasto.create({ data: { categoria: 'SERVICIOS', descripcion: 'Servicio Nequi', monto: 100000, metodoPago: 'NEQUI', fecha: mediodia(dia) } })
    const previo = await leer(dia)
    expect(previo.totalGastos).toBe(120000)
    expect(previo.gastosCajaCalculados).toBe(20000)
    expect(previo.gastosDigitales).toBe(100000)
    // Debe haber: 50.000 (base) + 150.000 (efectivo) − 20.000 (gasto) = 180.000. Contado: 180.000.
    await registrarBaseDia(dia, 50000) // #688
    const huella = (await leer(dia)).huellaEfectivo
    const gasto = await testPrisma.gasto.findFirstOrThrow({ where: { descripcion: 'Servicio Nequi', fecha: mediodia(dia) } })
    await testPrisma.gasto.update({ where: { id: gasto.id }, data: { metodoPago: 'EFECTIVO' } })
    const desactualizado = await cerrar(request(payload(dia, conteo({ 100000: 1, 50000: 1, 20000: 1, 10000: 1 }), { efectivoEsperadoConfirmado: 180000, huellaEfectivoConfirmada: huella })))
    expect(desactualizado.status).toBe(409)
    expect((await desactualizado.json()).error.code).toBe('EFECTIVO_ESPERADO_CAMBIO')
    expect(await testPrisma.cierreDia.findUnique({ where: { fecha: startOfDayInBogota(dia) } })).toBeNull()
    await testPrisma.gasto.update({ where: { id: gasto.id }, data: { metodoPago: 'NEQUI' } })
    const huellaActual = (await leer(dia)).huellaEfectivo
    const res = await cerrar(request(payload(dia, conteo({ 100000: 1, 50000: 1, 20000: 1, 10000: 1 }), { efectivoEsperadoConfirmado: 180000, huellaEfectivoConfirmada: huellaActual })))
    expect(res.status).toBe(201)
    const guardado = await testPrisma.cierreDia.findUniqueOrThrow({ where: { fecha: startOfDayInBogota(dia) } })
    const reporte = guardado.reporte as Record<string, unknown>
    expect(reporte.efectivoEsperado).toBe(180000)
    expect(reporte.totalContado).toBe(180000)
    expect(reporte.diferenciaArqueo).toBe(0)
    // El neto total sigue incluyendo los 50.000 digitales (dato informativo, distinto del efectivo).
    expect(Number(guardado.netoCaja)).toBe(130000)
    expect(reporte.gastosDigitales).toBe(100000)
    expect(Number(guardado.gastos)).toBe(120000)
  })

  it('#1029: movimientos de caja de igual saldo neto invalidan huella, sin alterar el conteo declarado', async () => {
    const dia = '2026-03-19'
    await registrarBaseDia(dia, 50000)
    await pedidoPagado(dia, 100000, [{ metodo: 'EFECTIVO', monto: 100000 }])
    const previo = await leer(dia)
    expect(previo.huellaEfectivo).toMatch(/^[a-f0-9]{64}$/)
    await pedidoPagado(dia, 20000, [{ metodo: 'NEQUI', monto: 20000 }])
    expect((await leer(dia)).huellaEfectivo).toBe(previo.huellaEfectivo)
    await pedidoPagado(dia, 60600, [{ metodo: 'EFECTIVO', monto: 60600 }])
    await testPrisma.gasto.create({ data: { categoria: 'OTRO', descripcion: 'Salida QA igual importe', monto: 60600, metodoPago: 'EFECTIVO', fecha: mediodia(dia) } })
    const despues = await leer(dia)
    expect(despues.efectivo - despues.gastosCajaCalculados).toBe(previo.efectivo - previo.gastosCajaCalculados)
    expect(despues.huellaEfectivo).not.toBe(previo.huellaEfectivo)
    const datos = conteo({100000: 1, 50000: 1})
    const viejo = await cerrar(request(payload(dia, datos, { efectivoEsperadoConfirmado: 150000, huellaEfectivoConfirmada: previo.huellaEfectivo })))
    expect(viejo.status).toBe(409)
    expect((await viejo.json()).error.code).toBe('EFECTIVO_ESPERADO_CAMBIO')
    expect(await testPrisma.cierreDia.findUnique({ where: { fecha: startOfDayInBogota(dia) } })).toBeNull()
    const viejoSinHuella = await cerrar(request(payload(dia, datos, { efectivoEsperadoConfirmado: 150000 })))
    expect(viejoSinHuella.status).toBe(409)
    expect((await viejoSinHuella.json()).error.code).toBe('EFECTIVO_HUELLA_FALTANTE')
    const nuevo = await cerrar(request(payload(dia, datos, { efectivoEsperadoConfirmado: 150000, huellaEfectivoConfirmada: despues.huellaEfectivo })))
    expect(nuevo.status).toBe(201)
    const reporte = (await testPrisma.cierreDia.findUniqueOrThrow({ where: { fecha: startOfDayInBogota(dia) } })).reporte as Record<string, unknown>
    expect(reporte.totalContado).toBe(150000)
    expect(reporte.diferenciaArqueo).toBe(0)
  })

  it('un faltante real de efectivo se sigue detectando', async () => {
    const dia = '2026-03-22'
    await pedidoPagado(dia, 100000, [{ metodo: 'EFECTIVO', monto: 100000 }, ])
    await pedidoPagado(dia, 40000, [{ metodo: 'NEQUI', monto: 40000 }])
    // Debe haber 150.000 (50.000 de base + 100.000). Contado 145.000 → faltan 5.000.
    await registrarBaseDia(dia, 50000) // #688
    const res = await cerrar(request(payload(dia, conteo({ 100000: 1, 20000: 2, 5000: 1 }))))
    expect(res.status).toBe(201)
    const reporte = (await testPrisma.cierreDia.findUniqueOrThrow({ where: { fecha: startOfDayInBogota(dia) } })).reporte as Record<string, unknown>
    expect(reporte.efectivoEsperado).toBe(150000)
    expect(reporte.diferenciaArqueo).toBe(-5000)
  })

  it('un abono independiente en Nequi no entra al efectivo; uno en efectivo sí', async () => {
    const dia = '2026-03-23'
    const { p, cliente } = await pedidoPagado(dia, 100000, [])
    const factura = await testPrisma.factura.create({ data: {
      numero: `FAC-${randomUUID()}`, clienteId: cliente.id, pedidoId: p.id,
      subtotal: 100000, total: 100000, montoPagado: 0, saldo: 100000, estado: 'EMITIDA', fecha: mediodia(dia),
    } })
    for (const [metodoPago, monto] of [['EFECTIVO', 30000], ['NEQUI', 20000]] as const) {
      await testPrisma.abono.create({ data: {
        numero: `AB-${randomUUID()}`, facturaId: factura.id, clienteId: cliente.id, pedidoId: p.id,
        monto, metodoPago, fecha: mediodia(dia), origenCobro: 'INDEPENDIENTE', offlineId: randomUUID(),
      } })
    }
    const c = await leer(dia)
    expect(c.cobroCartera).toBe(50000)
    expect(c.cobroCarteraEfectivo).toBe(30000)
    expect(c.cobroEfectivoHoy).toBe(30000)
    expect(c.cobroDigitalHoy).toBe(20000)
  })
})
