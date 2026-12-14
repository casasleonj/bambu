import { describe, expect, it } from 'vitest'
import { calcularEntregaRedondeo, entregadoPagoCentavos, redondearCentenaCentavos } from '@/lib/redondeo-pago'

const $ = (pesos: number) => pesos * 100

describe('#1029 HU-06 redondeo a la centena', () => {
  it('redondea a la centena más cercana y la mitad sube', () => {
    expect(redondearCentenaCentavos($(1049))).toBe($(1000))
    expect(redondearCentenaCentavos($(1050))).toBe($(1100))
    expect(redondearCentenaCentavos($(1051))).toBe($(1100))
    expect(redondearCentenaCentavos($(1049) + 99)).toBe($(1000))
    expect(redondearCentenaCentavos($(2000))).toBe($(2000))
  })

  it('nunca entrega dinero negativo', () => {
    expect(redondearCentenaCentavos(-$(40))).toBe(0)
    expect(redondearCentenaCentavos(0)).toBe(0)
  })

  it('rechaza centavos no enteros', () => {
    expect(() => redondearCentenaCentavos(10.5)).toThrow()
  })

  it('ejemplos del PO: $480 → $500 (él debe $20); $440 → $400 (se le deben $40)', () => {
    const a = calcularEntregaRedondeo({ netoCentavos: $(480), saldoAnteriorCentavos: 0, metodo: 'EFECTIVO' })
    expect(a).toMatchObject({ entregadoCentavos: $(500), ajusteCentavos: $(20), saldoQuedaCentavos: -$(20) })
    const b = calcularEntregaRedondeo({ netoCentavos: $(440), saldoAnteriorCentavos: 0, metodo: 'EFECTIVO' })
    expect(b).toMatchObject({ entregadoCentavos: $(400), ajusteCentavos: -$(40), saldoQuedaCentavos: $(40) })
  })

  it('maqueta: comisión $2.020 + $40 a su favor = $2.060 → entrega $2.100 y quedan −$40', () => {
    const r = calcularEntregaRedondeo({ netoCentavos: $(2020), saldoAnteriorCentavos: $(40), metodo: 'EFECTIVO' })
    expect(r).toMatchObject({ objetivoCentavos: $(2060), entregadoCentavos: $(2100), ajusteCentavos: $(80), saldoQuedaCentavos: -$(40), redondea: true })
  })

  it('una secuencia de pagos en efectivo nunca deja el saldo fuera de ±$50 y no pierde un peso', () => {
    let saldo = 0
    let neto = 0
    let entregado = 0
    for (const pesos of [480, 440, 1049, 1050, 2020, 15, 0, 3333, 77, 950]) {
      const r = calcularEntregaRedondeo({ netoCentavos: $(pesos), saldoAnteriorCentavos: saldo, metodo: 'EFECTIVO' })
      expect(r.entregadoCentavos % $(100)).toBe(0)
      expect(r.saldoQuedaCentavos).toBeGreaterThanOrEqual(-$(50))
      expect(r.saldoQuedaCentavos).toBeLessThan($(50))
      expect(Math.abs(r.ajusteCentavos)).toBeLessThanOrEqual($(100))
      saldo = r.saldoQuedaCentavos
      neto += r.netoCentavos
      entregado += r.entregadoCentavos
    }
    // Lo entregado más lo que se le sigue debiendo es exactamente lo que se le liquidó.
    expect(entregado + saldo).toBe(neto)
  })

  it('Nequi, transferencia y Daviplata pagan exacto con el saldo aplicado y lo dejan en cero', () => {
    for (const metodo of ['NEQUI', 'TRANSFERENCIA', 'DAVIPLATA'] as const) {
      const r = calcularEntregaRedondeo({ netoCentavos: $(2020), saldoAnteriorCentavos: -$(40), metodo })
      expect(r).toMatchObject({ entregadoCentavos: $(1980), ajusteCentavos: -$(40), saldoQuedaCentavos: 0, redondea: false })
    }
  })

  it('si todo el pago se fue a deudas y él debe redondeo, no se entrega nada y el saldo sigue', () => {
    const r = calcularEntregaRedondeo({ netoCentavos: 0, saldoAnteriorCentavos: -$(40), metodo: 'EFECTIVO' })
    expect(r).toMatchObject({ entregadoCentavos: 0, ajusteCentavos: 0, saldoQuedaCentavos: -$(40) })
  })

  it('el efectivo entregado de un pago guardado suma el ajuste', () => {
    expect(entregadoPagoCentavos({ monto: 2020, descuentoDeuda: 0, ajusteRedondeo: 80 })).toBe($(2100))
    expect(entregadoPagoCentavos({ monto: 2020, descuentoDeuda: 100, ajusteRedondeo: -20 })).toBe($(1900))
    expect(entregadoPagoCentavos({ monto: 2020 })).toBe($(2020))
  })
})
