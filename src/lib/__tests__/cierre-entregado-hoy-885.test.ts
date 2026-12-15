// #885 / #1029 HU-01 · «Entregado hoy»: la cifra de ventas del cierre se cuenta por el día en que
// el producto SALIÓ, igual que el Dashboard (#883), y no por el día en que se creó el pedido.
// Decisión del PO (14-dic): «Lo entregado ese día». Las notas de crédito solo se restan cuando
// corrigen una entrega de un día anterior (ese día ya se cerró); una nota de algo que salió hoy,
// o de algo que nunca salió, no se resta aparte.
import { describe, expect, it } from 'vitest'
import { resumirEntregadoCierre } from '@/lib/cierre-totales'
import { desglosarCobros, type PagoParaDesglose } from '@/lib/cierre-desglose-cobros'

const PACA = 2300
const c = (pesos: number) => pesos * 100

describe('#885 · Entregado hoy (lógica pura)', () => {
  it('un pedido creado otro día y entregado hoy suma hoy, separado de los pedidos de hoy', () => {
    const r = resumirEntregadoCierre({
      porPedidoCentavos: new Map([['hoy', c(10 * PACA)], ['ayer', c(5 * PACA)]]),
      pedidosDelDia: new Set(['hoy']),
      notas: [],
      pedidosEntregadosAntes: new Set(),
    })
    expect(r.entregadoPedidosDelDia).toBe(10 * PACA)
    expect(r.entregadoPedidosAnteriores).toBe(5 * PACA)
    expect(r.totalVentas).toBe(15 * PACA)
  })

  it('un parcial repartido en dos días cuenta en cada día solo lo que salió ese día', () => {
    // Lunes 10 de 20; martes las otras 10: cada día $23.000, nunca $46.000 de golpe.
    const lunes = resumirEntregadoCierre({
      porPedidoCentavos: new Map([['p', c(10 * PACA)]]), pedidosDelDia: new Set(['p']), notas: [], pedidosEntregadosAntes: new Set(),
    })
    const martes = resumirEntregadoCierre({
      porPedidoCentavos: new Map([['p', c(10 * PACA)]]), pedidosDelDia: new Set(), notas: [], pedidosEntregadosAntes: new Set(['p']),
    })
    expect(lunes.totalVentas + martes.totalVentas).toBe(20 * PACA)
    expect(lunes.totalVentas).toBe(martes.totalVentas)
  })

  it('la nota de crédito de una entrega de un día anterior se resta hoy', () => {
    const r = resumirEntregadoCierre({
      porPedidoCentavos: new Map([['hoy', c(10_000)]]), pedidosDelDia: new Set(['hoy']),
      notas: [{ pedidoId: 'viejo', monto: 4000, reduccionComercial: false }],
      pedidosEntregadosAntes: new Set(['viejo']),
    })
    expect(r.notasCreditoEntregasAnteriores).toBe(4000)
    expect(r.totalVentas).toBe(6000)
    expect(r.totalNotasCredito).toBe(4000)
    expect(r.notasCreditoSinAjusteVentas).toBe(0)
  })

  it('la nota de un pedido anulado hoy que no había salido antes NO se resta (ya no suma su entrega)', () => {
    // Anulado el mismo día: su entrega de hoy queda fuera por el filtro de anulados. Restar su nota
    // descontaría dos veces. Pedido de otro día anulado sin haber salido: nunca sumó.
    const r = resumirEntregadoCierre({
      porPedidoCentavos: new Map([['hoy', c(10_000)]]), pedidosDelDia: new Set(['hoy']),
      notas: [
        { pedidoId: 'anuladoHoy', monto: 3000, reduccionComercial: false },
        { pedidoId: 'viejoSinSalir', monto: 2000, reduccionComercial: false },
      ],
      pedidosEntregadosAntes: new Set(),
    })
    expect(r.notasCreditoEntregasAnteriores).toBe(0)
    expect(r.notasCreditoSinAjusteVentas).toBe(5000)
    expect(r.totalVentas).toBe(10_000)
  })

  it('la nota de una reducción comercial no se resta: solo reduce unidades que no han salido', () => {
    const r = resumirEntregadoCierre({
      porPedidoCentavos: new Map([['hoy', c(10_000)]]), pedidosDelDia: new Set(['hoy']),
      notas: [{ pedidoId: 'viejo', monto: 1500, reduccionComercial: true }],
      pedidosEntregadosAntes: new Set(['viejo']),
    })
    expect(r.notasCreditoEntregasAnteriores).toBe(0)
    expect(r.totalVentas).toBe(10_000)
  })

  it('trabaja en centavos y el total es la suma exacta de sus partes', () => {
    const r = resumirEntregadoCierre({
      porPedidoCentavos: new Map([['a', 10], ['b', 20]]), pedidosDelDia: new Set(['a']),
      notas: [{ pedidoId: 'z', monto: 0.1, reduccionComercial: false }], pedidosEntregadosAntes: new Set(['z']),
    })
    expect(r.entregadoPedidosDelDia).toBe(0.1)
    expect(r.entregadoPedidosAnteriores).toBe(0.2)
    expect(r.totalVentas).toBe(0.2)
    expect(Math.round((r.entregadoPedidosDelDia + r.entregadoPedidosAnteriores - r.notasCreditoEntregasAnteriores) * 100))
      .toBe(Math.round(r.totalVentas * 100))
  })
})

describe('#885 · «Pagos por adelantado» en el desglose de cobros', () => {
  const desde = new Date('2026-12-14T05:00:00Z')
  const hasta = new Date('2026-12-15T05:00:00Z')
  const sinAbonos = { abonosIndependientes: 0, ajustesDeCobros: 0, total: 0, totalEfectivo: 0 }
  const pago = (pedidoId: string, metodo: string, monto: number, ventaDia = monto): PagoParaDesglose => ({
    pedidoId, metodo, monto, pedidoFecha: desde,
    clasificacion: { ventaDiaCentavos: c(ventaDia), carteraCentavos: c(monto - ventaDia), aproximado: false },
  })

  it('lo cobrado hoy de un pedido que aún no sale va a «Pagos por adelantado» y el total no cambia', () => {
    const pagos = [pago('p', 'EFECTIVO', 20_000)]
    const r = desglosarCobros(pagos, desde, hasta, sinAbonos, 20_000, {
      entregadoHoyPorPedidoCentavos: new Map(), pedidosSinPrecio: new Set(),
    })
    expect(r.ventasHoy.total).toBe(0)
    expect(r.anticipos?.total).toBe(20_000)
    expect(r.anticipos?.efectivo).toBe(20_000)
    expect(r.total).toBe(20_000)
    expect(r.cuadra).toBe(true)
  })

  it('pagó completo y salió la mitad: la mitad es cobro de lo entregado y la otra mitad adelanto', () => {
    const r = desglosarCobros([pago('p', 'NEQUI', 20_000)], desde, hasta, sinAbonos, 20_000, {
      entregadoHoyPorPedidoCentavos: new Map([['p', c(10_000)]]), pedidosSinPrecio: new Set(),
    })
    expect(r.ventasHoy.total).toBe(10_000)
    expect(r.anticipos?.total).toBe(10_000)
    expect(r.anticipos?.porMetodo).toEqual({ NEQUI: 10_000 })
    expect(r.cuadra).toBe(true)
  })

  it('el adelanto se toma de los últimos pagos del pedido, conservando el medio de cada uno', () => {
    // Efectivo 10.000 primero, luego Nequi 10.000; salió $12.000 → adelanto 8.000, todo del Nequi.
    const r = desglosarCobros([pago('p', 'EFECTIVO', 10_000), pago('p', 'NEQUI', 10_000)], desde, hasta, sinAbonos, 20_000, {
      entregadoHoyPorPedidoCentavos: new Map([['p', c(12_000)]]), pedidosSinPrecio: new Set(),
    })
    expect(r.ventasHoy.efectivo).toBe(10_000)
    expect(r.ventasHoy.digital).toBe(2000)
    expect(r.anticipos).toMatchObject({ efectivo: 0, digital: 8000, total: 8000 })
    expect(r.total).toBe(20_000)
  })

  it('pagó lo mismo que salió hoy: no hay adelanto', () => {
    const r = desglosarCobros([pago('p', 'EFECTIVO', 10_000)], desde, hasta, sinAbonos, 10_000, {
      entregadoHoyPorPedidoCentavos: new Map([['p', c(10_000)]]), pedidosSinPrecio: new Set(),
    })
    expect(r.anticipos?.total).toBe(0)
    expect(r.ventasHoy.total).toBe(10_000)
  })

  it('un pedido cuyo valor de hoy no se pudo calcular no inventa un adelanto', () => {
    const r = desglosarCobros([pago('p', 'EFECTIVO', 10_000)], desde, hasta, sinAbonos, 10_000, {
      entregadoHoyPorPedidoCentavos: new Map(), pedidosSinPrecio: new Set(['p']),
    })
    expect(r.anticipos?.total).toBe(0)
    expect(r.ventasHoy.total).toBe(10_000)
  })

  it('el cobro de un fiado anterior sigue en «Cobros de entregas anteriores», no es adelanto', () => {
    const r = desglosarCobros([pago('p', 'EFECTIVO', 10_000, 0)], desde, hasta, sinAbonos, 10_000, {
      entregadoHoyPorPedidoCentavos: new Map(), pedidosSinPrecio: new Set(),
    })
    expect(r.fiadosAnteriores.total).toBe(10_000)
    expect(r.anticipos?.total).toBe(0)
  })

  it('sin la opción nueva el desglose es el de siempre (cierres que no la pasan)', () => {
    const r = desglosarCobros([pago('p', 'EFECTIVO', 20_000)], desde, hasta, sinAbonos, 20_000)
    expect(r.ventasHoy.total).toBe(20_000)
    expect(r.anticipos).toBeUndefined()
  })
})
