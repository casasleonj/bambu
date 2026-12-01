// #630 F1-B2: PostgreSQL aislado. No ejecutar contra producción.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'
import { consultarProyeccionEntregas630 } from '@/lib/consultar-proyeccion-entregas-630'
import { unidadesEntregadasDelDia } from '@/lib/unidades-entregadas-dia'

const lunes = new Date('2032-04-12T15:00:00.000Z')
const martes = new Date('2032-04-13T15:00:00.000Z')
const rango = { desde: new Date('2032-04-13T05:00:00Z'), hasta: new Date('2032-04-14T05:00:00Z') }

describe('#630 F1-B2 snapshot de evidencia cruda por IDs', () => {
  let clienteId: string
  beforeAll(async () => {
    await resetAndSeed()
    clienteId = (await db.cliente.create({ data: { nombre: 'Prueba proyección #630', telefono: randomUUID() } })).id
  })
  afterAll(disconnect)
  async function pedido(cantidad: number, estadoEntrega: 'EN_RUTA' | 'ANULADO' = 'EN_RUTA') {
    return db.pedido.create({ data: {
      clienteId, fecha: lunes, canal: 'DOMICILIO', origen: 'PEDIDO',
      estado: estadoEntrega, estadoEntrega, estadoPago: estadoEntrega === 'ANULADO' ? 'ANULADO' : 'PENDIENTE',
      total: estadoEntrega === 'ANULADO' ? 0 : 23000, saldo: estadoEntrega === 'ANULADO' ? 0 : 23000,
      totalPagado: 0, cPacaAguaEnt: cantidad,
    } })
  }
  async function evento(pedidoId: string, cantidad: number, fecha: Date, identidad = randomUUID()) {
    return db.historial.create({ data: { entidad: 'Pedido', registroId: pedidoId, accion: 'UPDATE',
      datos: JSON.stringify({ accion: 'ENTREGA', consultaEntrega: {
        version: 1, eventoEntregaId: identidad, precisionFecha: 'INSTANTE',
        fecha: fecha.toISOString(), cantidades: [{ producto: 'PACA_AGUA', cantidad }],
      } }),
    } })
  }
  it('parcial con residual sin fecha, sin alterar cálculo oficial ni filas', async () => {
    const p = await pedido(10)
    await evento(p.id, 4, martes)
    const antes = await unidadesEntregadasDelDia(db, rango)
    const h = await db.historial.count({ where: { registroId: p.id } })
    const resultado = await consultarProyeccionEntregas630(db, [p.id, p.id, 'inexistente-630'])
    expect(resultado).toMatchObject({ modo: 'SOLO_LECTURA', cobertura: 'IDS_EXPLICITOS_NO_CERTIFICAN_DIA',
      consistencia: 'SNAPSHOT_REPEATABLE_READ', pedidosNoEncontrados: ['inexistente-630'] })
    expect(resultado.pedidos).toHaveLength(1)
    expect(resultado.pedidos[0].lineas[0]).toMatchObject({ totalIdentificado: 4, residualSinFecha: 6,
      porDiaVerificado: [{ dia: '2032-04-13', cantidad: 4 }] })
    expect(await unidadesEntregadasDelDia(db, rango)).toEqual(antes)
    expect(await db.historial.count({ where: { registroId: p.id } })).toBe(h)
  })
  it('anulación conserva la entrega previa, sin declarar retorno físico ni residual', async () => {
    const p = await pedido(3, 'ANULADO')
    await evento(p.id, 3, martes)
    const resultado = await consultarProyeccionEntregas630(db, [p.id])
    expect(resultado.pedidos[0].motivos).toContain('ESTADO_TERMINAL_REVISAR_COMPENSACION')
    expect(resultado.pedidos[0].lineas[0]).toMatchObject({ totalIdentificado: 3, residualSinFecha: null })
  })
  it('identidad repetida con versiones distintas no se atribuye arbitrariamente', async () => {
    const p = await pedido(10), identidad = randomUUID()
    await evento(p.id, 4, lunes, identidad)
    await evento(p.id, 6, martes, identidad)
    const resultado = await consultarProyeccionEntregas630(db, [p.id])
    expect(resultado.incidencias.map(i => i.codigo)).toContain('VERSIONES_EVIDENCIA_EN_CONFLICTO')
    expect(resultado.pedidos[0].lineas[0]).toMatchObject({ totalIdentificado: 0, residualSinFecha: null })
  })
  it('venta libre offline conserva captura y registro sin duplicar ni cambiar cálculo oficial', async () => {
    const p = await db.pedido.create({ data: {
      clienteId, fecha: martes, entregadoAt: martes, serverReceivedAt: martes,
      occurredAt: lunes, capturedAt: lunes, clasificacionTemporal: 'TARDIA',
      canal: 'DOMICILIO', origen: 'VENTA_LIBRE', estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO',
      estadoPago: 'PENDIENTE', total: 13800, saldo: 13800, totalPagado: 0, cPacaAguaPed: 6, cPacaAguaEnt: 6,
      items: { create: [{ producto: 'PACA_AGUA', cantPedido: 6, cantEntrega: 6, precio: 2300, subtotal: 13800 }] },
    } })
    const antes = await unidadesEntregadasDelDia(db, rango)
    const resultado = await consultarProyeccionEntregas630(db, [p.id])
    expect(resultado.pedidos[0].lineas[0]).toMatchObject({
      totalIdentificado: 6, cantidadDeclarada: 6, residualSinFecha: 0, porDiaVerificado: [],
    })
    expect(resultado.pedidos[0].ventaNacimiento.procedencia).toMatchObject({
      occurredAt: lunes.toISOString(), serverReceivedAt: martes.toISOString(),
    })
    expect(await unidadesEntregadasDelDia(db, rango)).toEqual(antes)
    await evento(p.id, 6, martes)
    const conAuditoria = await consultarProyeccionEntregas630(db, [p.id])
    expect(conAuditoria.pedidos[0].lineas[0].totalIdentificado).toBe(6)
    expect(conAuditoria.pedidos[0].ventaNacimiento.lineas).toEqual([])
  })
  it('no acepta alcance excesivo ni IDs vacíos', async () => {
    await expect(consultarProyeccionEntregas630(db, [' '])).rejects.toThrow('ALCANCE_PROYECCION_630_INVALIDO')
    await expect(consultarProyeccionEntregas630(db, Array.from({ length: 101 }, (_, i) => String(i)))).rejects.toThrow('ALCANCE_PROYECCION_630_INVALIDO')
  })
})
