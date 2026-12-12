import { describe, expect, it } from 'vitest'
import { adaptarCompensaciones630, type MovimientoCompensatorio630, type Retorno630, type Sustitucion630 } from '@/lib/compensaciones-entregas-630'

const fecha = new Date('2032-04-14T15:00:00.000Z')
const movimiento = (cambios: Partial<MovimientoCompensatorio630> = {}): MovimientoCompensatorio630 => ({
  id: 'm', embarqueId: 'e', tipo: 'RETORNO', producto: 'PACA_AGUA', cantidad: 2,
  origen: 'VEHICULO', destino: 'INSPECCION', createdAt: fecha,
  _count: { retornos: 1, sustitucionRecepcion: 0, sustitucionEntrega: 0 },
  ...cambios,
})
const retorno = (cambios: Partial<Retorno630> = {}): Retorno630 => ({
  id: 'r', pedidoId: 'p', embarqueId: 'e', producto: 'PACA_AGUA', cantidad: 2, movimiento: movimiento(), createdAt: fecha, ...cambios,
})
const sustitucion = (cambios: Partial<Sustitucion630> = {}): Sustitucion630 => ({
  id: 's', pedidoId: 'p', embarqueId: 'e', createdAt: fecha,
  movimientoRecepcion: movimiento({ id: 'mr', _count: { retornos: 0, sustitucionRecepcion: 1, sustitucionEntrega: 0 } }),
  movimientoEntrega: movimiento({ id: 'me', tipo: 'ENTREGA', destino: 'CLIENTE', _count: { retornos: 0, sustitucionRecepcion: 0, sustitucionEntrega: 1 } }),
  ...cambios,
})
describe('#630 evidencia compensatoria separada', () => {
  it('sustitución conserva recepción y reemplazo sin descontar ni añadir cumplimiento', () => {
    const p = adaptarCompensaciones630([], [sustitucion()])
    expect(p.incidencias).toEqual([])
    expect(p.cambios[0]).toMatchObject({ estado: 'PAR_FISICO_VINCULADO', entregaOriginalId: null,
      efectoSobreCumplimiento: 'NO_CERTIFICADO', recepcion: { id: 'mr', cantidad: 2 },
      reemplazo: { id: 'me', cantidad: 2 } })
    expect(p.modo).toBe('EVIDENCIA_SEPARADA_NO_NETEAR')
  })
  it('retorno de vehículo no acredita devolución del cliente aunque tenga pedidoId', () => {
    const p = adaptarCompensaciones630([retorno()], [])
    expect(p.devoluciones[0]).toMatchObject({ estado: 'RETORNO_CUSTODIA_VEHICULO', entregaOriginalId: null })
  })
  it('retorno desde cliente explícito no acredita qué entrega revierte', () => {
    const p = adaptarCompensaciones630([retorno({ movimiento: movimiento({ origen: 'CLIENTE' }) })], [])
    expect(p.devoluciones[0]).toMatchObject({ estado: 'RETORNO_DESDE_CLIENTE_SIN_ENTREGA_ORIGINAL', efectoSobreCumplimiento: 'NO_CERTIFICADO' })
  })
  it('retorno legado sin movimiento queda como declaración sin confirmación física', () => {
    const p = adaptarCompensaciones630([retorno({ movimiento: null })], [])
    expect(p.devoluciones[0]).toMatchObject({ estado: 'REVISAR', cantidadDeclarada: 2, movimiento: null })
    expect(p.incidencias[0].codigo).toBe('RETORNO_VINCULO_O_MOVIMIENTO_NO_CONCILIADO')
  })
  it('rechaza pares de distinta cantidad, producto, custodia o misión', () => {
    for (const cambio of [{ cantidad: 3 }, { producto: 'PACA_HIELO' }, { destino: 'ALMACEN' }, { embarqueId: 'otra' }]) {
      const s = sustitucion()
      const p = adaptarCompensaciones630([], [{ ...s, movimientoEntrega: { ...s.movimientoEntrega, ...cambio } }])
      expect(p.cambios[0].estado).toBe('REVISAR')
    }
  })
  it('no certifica movimientos referenciados más de una vez incluso fuera del conjunto consultado', () => {
    const p = adaptarCompensaciones630([retorno({ movimiento: movimiento({ _count: { retornos: 2, sustitucionRecepcion: 0, sustitucionEntrega: 0 } }) })], [])
    expect(p.devoluciones[0].estado).toBe('REVISAR')
  })
  it('movimiento compartido entre retorno y sustitución no se certifica por duplicado', () => {
    const m = movimiento({ id: 'mr', _count: { retornos: 1, sustitucionRecepcion: 1, sustitucionEntrega: 0 } })
    const p = adaptarCompensaciones630([retorno({ movimiento: m })], [sustitucion({ movimientoRecepcion: m })])
    expect(p.cambios[0].estado).toBe('REVISAR')
    expect(p.devoluciones[0].estado).toBe('REVISAR')
  })
  it('no acredita asignación a pedido cuando solo se conoce el cliente o la misión', () => {
    const p = adaptarCompensaciones630([retorno({ pedidoId: null })], [sustitucion({ pedidoId: null })])
    expect(p.cambios[0].estado).toBe('REVISAR')
    expect(p.devoluciones[0].estado).toBe('REVISAR')
  })
  it('no interpreta registro como fecha efectiva de devolución', () => {
    const p = adaptarCompensaciones630([retorno()], [])
    expect(p.devoluciones[0].fechaRegistro).toBe(fecha.toISOString())
    expect(p.devoluciones[0].movimiento?.fechaRegistro).toBe(fecha.toISOString())
    expect(p.devoluciones[0]).not.toHaveProperty('fechaEfectiva')
  })
})
