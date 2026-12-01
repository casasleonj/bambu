import { describe, expect, it } from 'vitest'
import { adaptarEvidenciaCruda630, type AuditoriaCruda630, type MovimientoCrudo630 } from '@/lib/evidencia-entregas-630'

const fecha = '2032-04-14T04:59:59.999Z'
const auditoria = (id = 'a', evento: string | null = 'e', cambios: Record<string, unknown> = {}, pedidoId = 'p'): AuditoriaCruda630 =>
  ({ id, registroId: pedidoId, datos: JSON.stringify({ accion: 'ENTREGA', consultaEntrega: {
    version: 1, eventoEntregaId: evento, fecha, precisionFecha: 'INSTANTE',
    cantidades: [{ producto: 'PACA_AGUA', cantidad: 63, cantidadRegalo: 3, cantidadConPrecio: 60 }],
    ...cambios,
  } }) })
const movimiento = (id: string, tipo: string, cantidad: number, evento = 'e', cambios: Record<string, unknown> = {}): MovimientoCrudo630 =>
  ({ id, producto: 'PACA_AGUA', tipo, cantidad, metadata: { captura: 'ENTREGA_PEDIDO', pedidoId: 'p', eventoEntregaId: evento, ...cambios } })

describe('#630 evidencia cruda F1-B2', () => {
  it('contrasta 60 comerciales y 3 regalos con una sola auditoría física de 63', () => {
    const p = adaptarEvidenciaCruda630([auditoria()], [movimiento('m1', 'ENTREGA', 60), movimiento('m2', 'PROMOCION', 3)])
    expect(p.incidencias).toEqual([])
    expect(p.lineas).toHaveLength(1)
    expect(p.lineas[0]).toMatchObject({ hecho: { cantidad: 63, cantidadRegalo: 3, tiempo: { tipo: 'VERIFICADO_INSTANTE', instante: fecha } }, auditorias: ['a'], movimientos: ['m1', 'm2'] })
  })
  it('no inventa instante efectivo para movimiento huérfano', () => {
    const p = adaptarEvidenciaCruda630([], [movimiento('m1', 'ENTREGA', 60), movimiento('m2', 'PROMOCION', 3)])
    expect(p.lineas[0].hecho).toMatchObject({ cantidad: 63, cantidadRegalo: 3, tiempo: { tipo: 'DESCONOCIDO' } })
    expect(p.incidencias[0].codigo).toBe('MOVIMIENTO_SIN_AUDITORIA')
  })
  it('no pierde cantidad por fecha inválida ni sustituye por registro del movimiento', () => {
    const p = adaptarEvidenciaCruda630([auditoria('a', 'e', { fecha: '2032-02-30' })], [movimiento('m1', 'ENTREGA', 60), movimiento('m2', 'PROMOCION', 3)])
    expect(p.lineas[0].hecho).toMatchObject({ cantidad: 63, tiempo: { tipo: 'DESCONOCIDO' } })
    expect(p.incidencias.map(x => x.codigo)).toContain('FECHA_AUDITORIA_NO_ACREDITADA')
  })
  it('cuarentena cuando cantidad auditada y movimientos discrepan', () => {
    const p = adaptarEvidenciaCruda630([auditoria()], [movimiento('m1', 'ENTREGA', 62), movimiento('m2', 'PROMOCION', 3)])
    expect(p.lineas).toEqual([])
    expect(p.incidencias).toContainEqual({ pedidoId: 'p', codigo: 'AUDITORIA_MOVIMIENTO_NO_COINCIDEN', fuentes: ['a', 'm1', 'm2'] })
  })
  it('no usa movimiento como sustituto de una auditoría de líneas inválidas', () => {
    const p = adaptarEvidenciaCruda630([auditoria('a', 'e', { cantidades: [] })], [movimiento('m1', 'ENTREGA', 60)])
    expect(p.lineas).toEqual([])
    expect(p.incidencias.map(x => x.codigo)).toContain('IDENTIDAD_EVIDENCIA_EN_CONFLICTO')
  })
  it('mantiene dos auditorías sin identidad de evento aunque sus cantidades sean iguales', () => {
    const p = adaptarEvidenciaCruda630([auditoria('a', null), auditoria('b', null)], [])
    expect(p.lineas).toHaveLength(2)
    expect(p.lineas[0].hecho.identidad).not.toBe(p.lineas[1].hecho.identidad)
  })
  it('deduplica auditorías de mismo evento y detecta versiones distintas', () => {
    expect(adaptarEvidenciaCruda630([auditoria('a'), auditoria('b')], []).lineas).toHaveLength(1)
    const p = adaptarEvidenciaCruda630([auditoria('a'), auditoria('b', 'e', { fecha: '2032-04-15T15:00:00.000Z' })], [])
    expect(p.lineas).toEqual([])
    expect(p.incidencias[0].codigo).toBe('VERSIONES_EVIDENCIA_EN_CONFLICTO')
  })
  it('impide reutilizar el mismo evento para dos pedidos', () => {
    const p = adaptarEvidenciaCruda630([auditoria('a'), auditoria('b', 'e', {}, 'p2')], [])
    expect(p.lineas).toEqual([])
    expect(p.incidencias.every(x => x.codigo === 'IDENTIDAD_EVIDENCIA_EN_CONFLICTO')).toBe(true)
  })
  it('no añade regalos de captura legado sin vínculo de auditoría explícito', () => {
    const p = adaptarEvidenciaCruda630([auditoria('a', null)], [movimiento('m2', 'PROMOCION', 3, 'e', { captura: 'REGALO_PEDIDO_LEGADO' })])
    expect(p.lineas).toHaveLength(1)
    expect(p.lineas[0].hecho.cantidad).toBe(63)
    expect(p.incidencias[0].codigo).toBe('REGALO_LEGADO_VINCULO_NO_CERTIFICADO')
  })
  it('preserva precisión de día local y regalo desconocido', () => {
    const p = adaptarEvidenciaCruda630([auditoria('a', 'e', { precisionFecha: 'DIA', cantidades: [{ producto: 'PACA_AGUA', cantidad: 4 }] })], [])
    expect(p.lineas[0].hecho).toMatchObject({ cantidadRegalo: null, tiempo: { tipo: 'VERIFICADO_DIA', dia: '2032-04-13' } })
  })
  it('conserva señal de postcierre sin certificar compensación', () => {
    const p = adaptarEvidenciaCruda630([auditoria('a', 'e', { posCierre: true })], [])
    expect(p.lineas).toHaveLength(1)
    expect(p.incidencias[0].codigo).toBe('ENTREGA_POST_CIERRE')
  })
})
