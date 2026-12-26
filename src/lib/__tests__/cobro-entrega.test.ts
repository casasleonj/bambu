import { describe, it, expect } from 'vitest'
import { calcularCobroEntrega } from '../cobro-entrega'

const base = { saldo: 100_000, deudaAceptada: false, esAnonimo: false }

describe('calcularCobroEntrega (#318)', () => {
  it('cobra todo → PAGADO y permitido aunque la oficina no haya aceptado deuda', () => {
    const r = calcularCobroEntrega({ ...base, monto: 100_000 })
    expect(r).toMatchObject({ estado: 'PAGADO', restante: 0, permitido: true })
  })

  it('cobra de más → se limita al saldo (nunca cobra más de lo que se debe)', () => {
    const r = calcularCobroEntrega({ ...base, monto: 1_000_000 })
    expect(r).toMatchObject({ montoAplicado: 100_000, restante: 0, estado: 'PAGADO' })
  })

  it('monto negativo o NaN se trata como 0', () => {
    expect(calcularCobroEntrega({ ...base, monto: -5 }).montoAplicado).toBe(0)
    expect(calcularCobroEntrega({ ...base, monto: Number.NaN }).montoAplicado).toBe(0)
  })

  it('parcial sin deuda aceptada → bloqueado FIADO_NO_AUTORIZADO (opción A: no se entrega)', () => {
    const r = calcularCobroEntrega({ ...base, monto: 60_000 })
    expect(r).toMatchObject({ estado: 'PARCIAL', restante: 40_000, permitido: false, motivoBloqueo: 'FIADO_NO_AUTORIZADO' })
  })

  it('parcial con deuda aceptada por la oficina → permitido', () => {
    const r = calcularCobroEntrega({ ...base, monto: 60_000, deudaAceptada: true })
    expect(r).toMatchObject({ estado: 'PARCIAL', restante: 40_000, permitido: true })
  })

  it('sin cobro con deuda aceptada → FIADO permitido', () => {
    const r = calcularCobroEntrega({ ...base, monto: 0, deudaAceptada: true })
    expect(r).toMatchObject({ estado: 'FIADO', restante: 100_000, permitido: true })
  })

  it('venta anónima nunca puede dejar deuda, ni con deuda aceptada', () => {
    const r = calcularCobroEntrega({ ...base, monto: 10_000, deudaAceptada: true, esAnonimo: true })
    expect(r).toMatchObject({ permitido: false, motivoBloqueo: 'VENTA_ANONIMA' })
  })

  it('saldo 0 (ya prepagado) → PAGADO sin cobrar nada', () => {
    const r = calcularCobroEntrega({ saldo: 0, monto: 0, deudaAceptada: false, esAnonimo: false })
    expect(r).toMatchObject({ estado: 'PAGADO', permitido: true, montoAplicado: 0 })
  })

  it('no acumula error de punto flotante', () => {
    const r = calcularCobroEntrega({ saldo: 0.3, monto: 0.1 + 0.2, deudaAceptada: false, esAnonimo: false })
    expect(r.restante).toBe(0)
  })
})

// #1224: el cliente ya debía otros pedidos. Datos de la maqueta: Pedro debe #1001 (8 dic, $10.000) y #1050
// (10 dic, $6.000); hoy se le entrega #2100 por $10.000.
describe('calcularCobroEntrega con otras deudas (#1224)', () => {
  const deuda = (id: string, numero: number, fecha: string, saldo: number) => ({ id, numero, fecha, total: saldo, totalPagado: 0, saldo, factura: null })
  const deudas = { anteriores: [deuda('a', 1001, '2026-12-08T15:00:00.000Z', 10_000), deuda('b', 1050, '2026-12-10T15:00:00.000Z', 6_000)], posteriores: [] }
  const base = { saldo: 10_000, deudaAceptada: false, esAnonimo: false, deudas }

  it('caso A: paga lo de hoy → va al fiado más antiguo, la deuda no sube y se puede entregar sin promesa', () => {
    const r = calcularCobroEntrega({ ...base, monto: 10_000 })
    expect(r.permitido).toBe(true)
    expect(r.montoAplicado).toBe(10_000)
    expect(r.estado).toBe('FIADO')
    expect(r.restante).toBe(10_000)
    expect(r.ruta?.reparto.anteriores.map((a) => [a.numero, a.montoAplicado])).toEqual([[1001, 10_000]])
    expect(r.ruta?.reparto.alPedido).toBe(0)
    expect(r.ruta?.deudaAntes).toBe(26_000)
    expect(r.ruta?.deudaDespues).toBe(16_000)
  })

  it('caso B: paga menos que lo de hoy y sin deuda aceptada → bloqueado', () => {
    const r = calcularCobroEntrega({ ...base, monto: 5_000 })
    expect(r.permitido).toBe(false)
    expect(r.motivoBloqueo).toBe('FIADO_NO_AUTORIZADO')
    expect(r.ruta?.deudaDespues).toBe(21_000)
  })

  it('caso B con la deuda aceptada → se entrega y queda fiado', () => {
    const r = calcularCobroEntrega({ ...base, monto: 5_000, deudaAceptada: true })
    expect(r.permitido).toBe(true)
    expect(r.estado).toBe('FIADO')
  })

  it('paga todo y más: hoy queda pagado y lo que sobra queda a favor (sin tope)', () => {
    const r = calcularCobroEntrega({ ...base, monto: 30_000 })
    expect(r.estado).toBe('PAGADO')
    expect(r.montoAplicado).toBe(30_000)
    expect(r.ruta?.reparto.alPedido).toBe(10_000)
    expect(r.ruta?.reparto.sobrante).toBe(4_000)
    expect(r.ruta?.deudaDespues).toBe(0)
  })

  it('el pedido de hoy se paga antes que un fiado más nuevo', () => {
    const r = calcularCobroEntrega({ ...base, monto: 12_000, deudas: { anteriores: [], posteriores: [deuda('n', 2200, '2026-12-14T15:00:00.000Z', 5_000)] } })
    expect(r.estado).toBe('PAGADO')
    expect(r.ruta?.reparto.posteriores.map((a) => a.montoAplicado)).toEqual([2_000])
  })

  it('#429: segunda visita cobra solo la nueva entrega sin incrementar deuda exigible', () => {
    const r = calcularCobroEntrega({ ...base, saldo: 5_000, saldoContractual: 10_000, umbralNuevaDeuda: 2_000, monto: 2_000 })
    expect(r).toMatchObject({ permitido: true, restante: 5_000, montoAplicado: 2_000 })
    expect(r.ruta?.reparto.alPedido).toBe(0)
    expect(r.ruta?.deudaDespues).toBe(19_000)
  })

  it('#429: anticipo de mercancía futura ocupa saldo contractual antes de un fiado posterior; no inventa saldo a favor', () => {
    const r = calcularCobroEntrega({ ...base, saldo: 5_000, saldoContractual: 10_000, umbralNuevaDeuda: 5_000, monto: 17_000,
      deudas: { anteriores: [deuda('a', 1001, '2026-12-08T15:00:00.000Z', 5_000)], posteriores: [deuda('n', 2200, '2026-12-14T15:00:00.000Z', 5_000)] } })
    expect(r).toMatchObject({ permitido: true, estado: 'PAGADO', restante: 0, montoAplicado: 17_000 })
    expect(r.ruta?.reparto.alPedido).toBe(10_000)
    expect(r.ruta?.reparto.sobrante).toBe(0)
    expect(r.ruta?.reparto.posteriores.map(a => a.montoAplicado)).toEqual([2_000])
    expect(r.ruta?.deudaDespues).toBe(3_000)
  })

  it('venta anónima: ignora las deudas y sigue la regla de siempre', () => {
    const r = calcularCobroEntrega({ ...base, monto: 5_000, esAnonimo: true })
    expect(r.ruta).toBeUndefined()
    expect(r.motivoBloqueo).toBe('VENTA_ANONIMA')
  })

  it('sin otras deudas, el monto sigue con tope en el saldo como antes', () => {
    const r = calcularCobroEntrega({ ...base, monto: 15_000, deudas: { anteriores: [], posteriores: [] } })
    expect(r.ruta).toBeUndefined()
    expect(r.montoAplicado).toBe(10_000)
  })
})
