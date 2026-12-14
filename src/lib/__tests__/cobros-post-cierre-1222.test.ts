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
    expect(r.totales).toMatchObject({ efectivo: 40000, digital: 15000, credito: 3000, cantidad: 5 })
  })

  it('informa lo corregido sin restarlo y conserva quién recibió en la calle', () => {
    const r = construirCobrosPostCierre(hc, [
      pago('a', 'EFECTIVO', 20000, t('18:30'), t('08:00'), { recibidoPor: { nombre: 'Luis' }, correcciones: [{ montoRevertido: 5000 }] }),
    ], [])
    expect(r.filas[0]).toMatchObject({ corregido: 5000, monto: 20000, recibidoPor: 'Luis', esEfectivo: true })
    expect(r.totales.efectivo).toBe(20000)
  })

  it('sin cobros devuelve lista vacía y totales en cero', () => {
    expect(construirCobrosPostCierre(hc, [], [])).toEqual({ filas: [], totales: { efectivo: 0, digital: 0, credito: 0, cantidad: 0, entregado: 0, porEntregar: 0, porEntregarPorResponsable: [] } })
  })

  it('no pierde centavos al sumar decimales', () => {
    const r = construirCobrosPostCierre(hc, [pago('a', 'EFECTIVO', 0.1, t('18:30'), t('08:00')), pago('b', 'EFECTIVO', 0.2, t('18:31'), t('08:00'))], [])
    expect(r.totales.efectivo).toBe(0.3)
  })

  // #1222 fase 2
  it('lo corregido baja lo que se entrega; un cobro corregido del todo no se entrega', () => {
    const r = construirCobrosPostCierre(hc, [
      pago('a', 'EFECTIVO', 20000, t('18:30'), t('08:00'), { correcciones: [{ montoRevertido: 5000 }] }),
      pago('b', 'EFECTIVO', 10000, t('18:31'), t('08:00'), { correcciones: [{ montoRevertido: 10000 }] }),
    ], [])
    expect(r.filas.map(f => [f.neto, f.entregable])).toEqual([[15000, true], [0, false]])
    expect(r.totales.porEntregar).toBe(15000)
  })

  it('quién tiene el dinero: quien lo recibió en la calle, si no quien lo registró, si no la oficina', () => {
    const juan = { id: 'u1', nombre: 'Juan', username: 'juan' }
    const r = construirCobrosPostCierre(hc, [
      pago('a', 'EFECTIVO', 1000, t('18:30'), t('08:00'), { recibidoPor: { id: 't1', nombre: 'Luis' }, registradoPor: juan }),
      pago('b', 'EFECTIVO', 2000, t('18:31'), t('08:00'), { registradoPor: juan }),
      pago('c', 'EFECTIVO', 4000, t('18:32'), t('08:00')),
    ], [])
    expect(r.filas.map(f => [f.responsable, f.registradoPor])).toEqual([['Luis', 'Juan'], ['Juan', 'Juan'], ['Oficina', null]])
    expect(r.totales.porEntregarPorResponsable.map(g => [g.responsable, g.total])).toEqual([['Oficina', 4000], ['Juan', 2000], ['Luis', 1000]])
  })

  it('lo entregado suma el monto guardado en la entrega y ya no está por entregar', () => {
    const entregaEncargado = { monto: 1000, entrega: { id: 'e1', createdAt: t('19:00'), encargado: { id: 'u2', nombre: 'Marta', username: 'marta' } } }
    const r = construirCobrosPostCierre(hc, [
      pago('a', 'EFECTIVO', 1000, t('18:30'), t('08:00'), { entregaEncargado }),
      pago('b', 'EFECTIVO', 3000, t('18:31'), t('08:00')),
    ], [])
    expect(r.filas[0]).toMatchObject({ entregable: false, entrega: { entregaId: 'e1', encargado: 'Marta' } })
    expect(r.totales).toMatchObject({ entregado: 1000, porEntregar: 3000 })
  })

  it('el sobrante a saldo a favor es un cobro más (la caja ya lo cuenta)', () => {
    const r = construirCobrosPostCierre(hc, [], [], [{ id: 'i', metodo: 'EFECTIVO', monto: 2500, createdAt: t('18:40'), cliente: { nombre: 'Tienda' }, recibidoPor: null }])
    expect(r.filas[0]).toMatchObject({ tipo: 'SALDO_A_FAVOR', ingresoSaldoFavorId: 'i', pedidoNumero: null, entregable: true })
    expect(r.totales).toMatchObject({ efectivo: 2500, porEntregar: 2500, cantidad: 1 })
  })
})
