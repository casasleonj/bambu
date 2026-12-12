// #1203: la oficina registra una entrega de un cliente que ya debía otros pedidos:
// el dinero paga primero lo más antiguo. Sin otras deudas, todo sigue igual que antes.
import { describe, it, expect } from 'vitest'
import {
  datosIniciales, hoyBogota, montoAlPedido, repartoCobro, resumen, saldoEntregadoTrasEntrega, tieneOtrasDeudas, validar,
  type DatosEntrega, type DeudasCliente, type PedidoParaEntrega,
} from '../logica'
import type { DeudaFiado } from '@/lib/fiados-cobro'

const AHORA = new Date('2026-12-11T20:00:00.000Z')
const HOY = hoyBogota(AHORA)
const P: PedidoParaEntrega = {
  id: 'hoy', numero: 2100, canal: 'DOMICILIO', clienteId: 'c1', nombreCliente: 'Cliente QA',
  total: 23000, totalPagado: 0, entregadoPorId: null,
  items: [{ producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 0 }],
}
const deuda = (id: string, numero: number, fecha: string, saldo: number): DeudaFiado => ({
  id, numero, fecha, total: saldo, totalPagado: 0, saldo, exigible: saldo, factura: null,
})
const DEUDAS: DeudasCliente = {
  anteriores: [deuda('a1', 1001, '2026-12-02T05:00:00.000Z', 20000), deuda('a2', 1050, '2026-12-06T05:00:00.000Z', 15000)],
  posteriores: [],
}
const SIN: DeudasCliente = { anteriores: [], posteriores: [] }
const datos = (monto: string, o: Partial<DatosEntrega> = {}): DatosEntrega => ({
  ...datosIniciales(P, AHORA), alcance: 'COMPLETA', repartidorId: 'r1', quienRecibio: monto ? 'OFICINA' : null,
  lineas: [{ metodo: 'EFECTIVO', monto }], ...o,
})
const nombre = (c: string) => c

describe('#1203 reparto del dinero de la entrega (oficina)', () => {
  it('caso A: $23.000 pagan #1001 y parte de #1050; el pedido de hoy queda debiendo y pide promesa', () => {
    const r = repartoCobro(P, datos('23000'), DEUDAS)!
    expect(r.anteriores.map((a) => [a.numero, a.montoAplicado])).toEqual([[1001, 20000], [1050, 3000]])
    expect(r.alPedido).toBe(0)
    expect(r.sobrante).toBe(0)
    expect(montoAlPedido(P, datos('23000'), DEUDAS)).toBe(0)
    expect(saldoEntregadoTrasEntrega(P, datos('23000'), false, DEUDAS)).toBe(23000)
    const e = validar(P, datos('23000'), AHORA, false, DEUDAS)
    expect(e.monto).toBeUndefined()
    expect(e.promesa).toMatch(/hasta cuándo/)
    expect(validar(P, datos('23000', { promesa: HOY }), AHORA, false, DEUDAS).promesa).toBeUndefined()
  })

  it('caso B: $70.000 pagan todo y sobran $12.000 como saldo a favor; no pide promesa', () => {
    const d = datos('70000')
    const r = repartoCobro(P, d, DEUDAS)!
    expect(r.anteriores.map((a) => a.montoAplicado)).toEqual([20000, 15000])
    expect(r.alPedido).toBe(23000)
    expect(r.sobrante).toBe(12000)
    const e = validar(P, d, AHORA, false, DEUDAS)
    expect(e.monto).toBeUndefined()
    expect(e.promesa).toBeUndefined()
    const frases = resumen(P, d, [], nombre, false, DEUDAS)
    expect(frases).toContain('El dinero paga primero lo más antiguo: $20.000 al pedido #1001, $15.000 al pedido #1050, $23.000 a este pedido.')
    expect(frases).toContain('Sobran $12.000: quedan como saldo a favor de Cliente QA.')
    expect(frases).toContain('El pedido queda pagado completo.')
  })

  it('caso C: sin dinero no hay reparto; el pedido de hoy queda fiado y se recuerda lo que ya debía', () => {
    const d = datos('')
    expect(repartoCobro(P, d, DEUDAS)).toBeNull()
    expect(montoAlPedido(P, d, DEUDAS)).toBe(0)
    expect(validar(P, d, AHORA, false, DEUDAS).promesa).toMatch(/hasta cuándo/)
    expect(resumen(P, { ...d, promesa: HOY }, [], nombre, false, DEUDAS)).toContain('Cliente QA ya debía $35.000 de otros pedidos; no cambian.')
  })

  it('los pedidos posteriores al de hoy se pagan después del de hoy', () => {
    const conPosterior: DeudasCliente = { anteriores: [], posteriores: [deuda('b1', 2200, '2026-12-12T05:00:00.000Z', 10000)] }
    const r = repartoCobro(P, datos('30000'), conPosterior)!
    expect(r.alPedido).toBe(23000)
    expect(r.posteriores.map((a) => [a.numero, a.montoAplicado])).toEqual([[2200, 7000]])
  })

  it('con otras deudas permite recibir más de lo que debe este pedido; sin ellas sigue siendo un error', () => {
    expect(validar(P, datos('30000'), AHORA, false, DEUDAS).monto).toBeUndefined()
    expect(validar(P, datos('30000'), AHORA, false, SIN).monto).toMatch(/mayor que lo que se debe/)
    expect(validar(P, datos('30000'), AHORA).monto).toMatch(/mayor que lo que se debe/)
  })
})

describe('#1203 regresión: sin otras deudas el diálogo hace exactamente lo de antes', () => {
  const casos: Array<[string, DatosEntrega]> = [
    ['sin dinero', datos('')],
    ['pago parcial', datos('10000')],
    ['pago completo', datos('23000')],
    ['parcial con promesa', datos('5000', { promesa: HOY })],
  ]
  it.each(casos)('%s: mismas reglas, montos y frases con deudas vacías o sin consultar', (_n, d) => {
    expect(tieneOtrasDeudas(SIN)).toBe(false)
    expect(repartoCobro(P, d, SIN)).toBeNull()
    expect(montoAlPedido(P, d, SIN)).toBe(montoAlPedido(P, d))
    expect(saldoEntregadoTrasEntrega(P, d, false, SIN)).toBe(saldoEntregadoTrasEntrega(P, d))
    expect(validar(P, d, AHORA, false, SIN)).toEqual(validar(P, d, AHORA))
    expect(resumen(P, d, [], nombre, false, SIN)).toEqual(resumen(P, d, [], nombre))
  })
  it('venta sin cliente registrado: no se puede dejar fiado, como siempre', () => {
    const anon = { ...P, clienteId: 'CONSUMIDOR_FINAL' }
    expect(validar(anon, datos('10000'), AHORA).monto).toBe('No se puede dejar fiado a un cliente sin nombre. Registra el pago completo.')
    expect(validar(anon, datos('10000'), AHORA, false, SIN).monto).toBe('No se puede dejar fiado a un cliente sin nombre. Registra el pago completo.')
  })
})
