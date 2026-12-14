// @tests #1222 — armado puro de los cobros posteriores al cierre (tipos, orden, totales por naturaleza).
import { describe, expect, it } from 'vitest'
import { construirCobrosPostCierre, type PagoPostCierreLeido, type AbonoPostCierreLeido } from '@/lib/cobros-post-cierre'

const hc = new Date('2026-03-24T18:00:00-05:00')
const t = (hhmm: string) => new Date(`2026-03-24T${hhmm}:00-05:00`)
const pago = (id: string, metodo: string, monto: number, cuando: Date, pedidoFecha: Date, extra: Partial<PagoPostCierreLeido> = {}): PagoPostCierreLeido => ({
  id, metodo, monto, createdAt: cuando, recibidoPor: null, correcciones: [],
  pedido: { numero: 1, fecha: pedidoFecha, cliente: { nombre: 'C' } }, ...extra,
})
const abono = (id: string, metodoPago: string, monto: number, fecha: Date): AbonoPostCierreLeido => ({
  id, metodoPago, monto, reversion: 0, fecha, pedidoNumero: 7, clienteNombre: 'Tienda',
})

describe('construirCobrosPostCierre', () => {
  it('clasifica cada cobro y suma efectivo, digital y crédito por separado, cada uno una vez', () => {
    const r = construirCobrosPostCierre(hc, [
      pago('a', 'EFECTIVO', 20000, t('18:30'), t('08:00')),
      pago('b', 'EFECTIVO', 12000, t('18:45'), t('18:45')),
      pago('c', 'NEQUI', 15000, t('19:05'), t('09:00')),
      pago('d', 'BONO', 3000, t('19:10'), t('09:00')),
    ], [abono('x', 'EFECTIVO', 8000, t('18:40'))])
    expect(r.filas.map(f => f.pagoId ?? f.abonoId)).toEqual(['a', 'x', 'b', 'c', 'd'])
    expect(r.filas.map(f => f.tipo)).toEqual(['COBRO_ANTERIOR', 'ABONO_CARTERA', 'VENTA_NUEVA', 'COBRO_ANTERIOR', 'COBRO_ANTERIOR'])
    expect(r.totales).toEqual({ efectivo: 40000, digital: 15000, credito: 3000, cantidad: 5 })
  })

  it('informa lo corregido sin restarlo y conserva quién recibió en la calle', () => {
    const r = construirCobrosPostCierre(hc, [
      pago('a', 'EFECTIVO', 20000, t('18:30'), t('08:00'), { recibidoPor: { nombre: 'Luis' }, correcciones: [{ montoRevertido: 5000 }] }),
    ], [])
    expect(r.filas[0]).toMatchObject({ corregido: 5000, monto: 20000, recibidoPor: 'Luis', esEfectivo: true })
    expect(r.totales.efectivo).toBe(20000)
  })

  it('sin cobros devuelve lista vacía y totales en cero', () => {
    expect(construirCobrosPostCierre(hc, [], [])).toEqual({ filas: [], totales: { efectivo: 0, digital: 0, credito: 0, cantidad: 0 } })
  })

  it('no pierde centavos al sumar decimales', () => {
    const r = construirCobrosPostCierre(hc, [pago('a', 'EFECTIVO', 0.1, t('18:30'), t('08:00')), pago('b', 'EFECTIVO', 0.2, t('18:31'), t('08:00'))], [])
    expect(r.totales.efectivo).toBe(0.3)
  })
})
