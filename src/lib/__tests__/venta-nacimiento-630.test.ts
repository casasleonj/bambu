import { describe, expect, it } from 'vitest'
import { adaptarVentaNacimiento630, type VentaNacimiento630 } from '@/lib/venta-nacimiento-630'
import { metadataDeclaracionFechaVentaLibre } from '@/lib/declaracion-fecha-venta-libre-630'

const fecha = new Date('2032-04-14T15:00:00.000Z')
const pedido = (cambios: Partial<VentaNacimiento630> = {}): VentaNacimiento630 => ({
  id: 'p', origen: 'VENTA_LIBRE', canal: 'DOMICILIO', estadoEntrega: 'ENTREGADO', fecha,
  entregadoAt: fecha, embarqueOrigenId: 'e', occurredAt: null, capturedAt: null,
  serverReceivedAt: null, clasificacionTemporal: null,
  items: [{ producto: 'PACA_AGUA', cantPedido: 6, cantEntrega: 6, cantRegaloPedido: 1, cantRegaloEntrega: 1 }],
  _count: { ajustesCantidad: 0, reduccionesComerciales: 0 }, ...cambios,
})
const declaracion = (id = 'a', dia = '2032-04-13', embarque = 'e') => ({
  id, registroId: 'p', fecha,
  datos: JSON.stringify(metadataDeclaracionFechaVentaLibre({ precision: 'DIA', fecha: dia }, embarque, fecha)),
})
describe('#630 venta nacida entregada', () => {
  it('venta de cierre declarada ayer conserva 7 físicas una sola vez y registro de hoy', () => {
    const p = adaptarVentaNacimiento630(pedido(), [declaracion()], false)
    expect(p.lineas).toHaveLength(1)
    expect(p.lineas[0].hecho).toMatchObject({ cantidad: 7, cantidadRegalo: 1, tiempo: { tipo: 'DECLARADO', dia: '2032-04-13' } })
    expect(p.procedencia.fechaRegistro).toBe(fecha.toISOString())
    expect(p.procedencia.declaraciones).toEqual(['a'])
  })
  it('sin declaración no acredita hora del cierre', () => {
    expect(adaptarVentaNacimiento630(pedido(), [], false).lineas[0].hecho.tiempo)
      .toEqual({ tipo: 'CONVENCIONAL', dia: '2032-04-14' })
  })
  it('captura offline tardía conserva fecha del operador y recepción por separado', () => {
    const occurredAt = new Date('2032-04-14T04:59:59.000Z')
    const p = adaptarVentaNacimiento630(pedido({ occurredAt, capturedAt: occurredAt, serverReceivedAt: fecha, clasificacionTemporal: 'TARDIA' }), [], false)
    expect(p.lineas[0].hecho.tiempo).toEqual({ tipo: 'DECLARADO', dia: '2032-04-13', hora: '23:59' })
    expect(p.procedencia.occurredAt).toBe(occurredAt.toISOString())
    expect(p.procedencia.serverReceivedAt).toBe(fecha.toISOString())
  })
  it('NORMAL sin timestamps no certifica la fecha efectiva', () => {
    expect(adaptarVentaNacimiento630(pedido({ serverReceivedAt: fecha, clasificacionTemporal: 'NORMAL' }), [], false).lineas[0].hecho.tiempo)
      .toEqual({ tipo: 'CONVENCIONAL', dia: '2032-04-14' })
  })
  it('captura futura o sospechosa queda sin fecha', () => {
    for (const cambios of [
      { occurredAt: new Date(+fecha + 1000), serverReceivedAt: fecha, clasificacionTemporal: 'NORMAL' },
      { occurredAt: new Date(+fecha - 1000), serverReceivedAt: fecha, clasificacionTemporal: 'SOSPECHOSA' },
    ]) {
      const p = adaptarVentaNacimiento630(pedido(cambios), [], false)
      expect(p.lineas[0].hecho.tiempo).toEqual({ tipo: 'DESCONOCIDO' })
      expect(p.motivos).toContain('CAPTURA_TEMPORAL_REVISAR')
    }
  })
  it('declaraciones duplicadas idénticas no duplican cantidad', () => {
    expect(adaptarVentaNacimiento630(pedido(), [declaracion('a'), declaracion('b')], false).lineas).toHaveLength(1)
  })
  it('declaraciones contradictorias o de otro embarque quedan sin fecha', () => {
    for (const ds of [[declaracion('a'), declaracion('b', '2032-04-12')], [declaracion('a', '2032-04-13', 'otro')]]) {
      const p = adaptarVentaNacimiento630(pedido(), ds, false)
      expect(p.lineas[0].hecho.tiempo).toEqual({ tipo: 'DESCONOCIDO' })
      expect(p.motivos).toContain('DECLARACION_VENTA_LIBRE_NO_CONCILIADA')
    }
  })
  it('no agrega nacimiento a entrega registrada posteriormente ni cuando hay auditoría previa', () => {
    expect(adaptarVentaNacimiento630(pedido({ entregadoAt: new Date(+fecha + 60_000) }), [], false).lineas).toEqual([])
    expect(adaptarVentaNacimiento630(pedido(), [declaracion()], true).lineas).toEqual([])
  })
  it('no infiere cantidades luego de corrección ni con cantidades incompletas', () => {
    expect(adaptarVentaNacimiento630(pedido({ _count: { ajustesCantidad: 1, reduccionesComerciales: 0 } }), [], false).lineas).toEqual([])
    expect(adaptarVentaNacimiento630(pedido({ items: [{ producto: 'PACA_AGUA', cantPedido: 6, cantEntrega: 3, cantRegaloPedido: 0, cantRegaloEntrega: 0 }] }), [], false).lineas).toEqual([])
  })
  it('mostrador entregado al vender conserva instante, sin confundir venta libre', () => {
    const p = adaptarVentaNacimiento630(pedido({ origen: 'VENTA_RAPIDA', canal: 'PUNTO' }), [], false)
    expect(p.lineas[0].hecho.tiempo).toEqual({ tipo: 'VERIFICADO_INSTANTE', instante: fecha.toISOString() })
  })
})
