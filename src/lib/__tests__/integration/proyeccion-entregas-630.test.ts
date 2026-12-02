// #630 F1-B2: PostgreSQL aislado. No ejecutar contra producción.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'
import { consultarProyeccionEntregas630 } from '@/lib/consultar-proyeccion-entregas-630'
import { consultarEntregasRango630, leerEntregasRango630 } from '@/lib/consultar-entregas-rango-630'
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
  it('retorno y sustitución vinculados conservan entrega original y no generan cumplimiento adicional', async () => {
    const p = await pedido(10)
    await evento(p.id, 10, martes)
    const trabajador = await db.trabajador.create({ data: { nombre: 'Prueba compensación ' + randomUUID(), rol: 'REPARTIDOR', usaMoto: true } })
    const e = await db.embarque.create({ data: { trabajadorId: trabajador.id, fecha: martes, estado: 'EN_RUTA', baseDinero: 0 } })
    const mov = (tipo: 'RETORNO' | 'ENTREGA', cantidad: number, destino: string) => db.embarqueMovimiento.create({
      data: { embarqueId: e.id, tipo, cantidad, producto: 'PACA_AGUA', origen: 'VEHICULO', destino },
    })
    const [mr, me, retornoMov] = await Promise.all([mov('RETORNO', 2, 'INSPECCION'), mov('ENTREGA', 2, 'CLIENTE'), mov('RETORNO', 3, 'INSPECCION')])
    const s = await db.sustitucion.create({ data: { embarqueId: e.id, pedidoId: p.id, movimientoRecepcionId: mr.id, movimientoEntregaId: me.id } })
    await db.retorno.create({ data: { embarqueId: e.id, pedidoId: p.id, producto: 'PACA_AGUA', cantidad: 3, movimientoId: retornoMov.id } })
    const antes = await unidadesEntregadasDelDia(db, rango)
    const resultado = await consultarProyeccionEntregas630(db, [p.id])
    const pedidoResultado = resultado.pedidos[0]
    expect(pedidoResultado.lineas[0]).toMatchObject({ totalIdentificado: 10, residualSinFecha: null,
      porDiaVerificado: [{ dia: '2032-04-13', cantidad: 10 }] })
    expect(pedidoResultado.compensacion.cambios).toMatchObject([{ id: s.id, estado: 'PAR_FISICO_VINCULADO',
      recepcion: { cantidad: 2 }, reemplazo: { cantidad: 2 } }])
    expect(pedidoResultado.compensacion.devoluciones).toMatchObject([{ estado: 'RETORNO_CUSTODIA_VEHICULO', cantidadDeclarada: 3 }])
    expect(await unidadesEntregadasDelDia(db, rango)).toEqual(antes)
  })
  it('auditoría de anulación y nota monetaria no constituyen retorno ni borran entrega', async () => {
    const p = await pedido(3, 'ANULADO')
    await evento(p.id, 3, martes)
    await db.historial.create({ data: { entidad: 'Pedido', registroId: p.id, accion: 'UPDATE',
      datos: JSON.stringify({ modo: 'ANULAR', notaCredito: true, reversion: 6900 }) } })
    const resultado = (await consultarProyeccionEntregas630(db, [p.id])).pedidos[0]
    expect(resultado.compensacion.anulaciones).toMatchObject([{ tipo: 'ANULAR', efectoFisico: 'NO_ACREDITADO' }])
    expect(resultado.compensacion.devoluciones).toEqual([])
    expect(resultado.lineas[0]).toMatchObject({ totalIdentificado: 3, residualSinFecha: null })
  })
  it('descubre pedido antiguo por fecha efectiva de auditoría tardía y conserva previas', async () => {
    const p = await pedido(10)
    await evento(p.id, 4, lunes)
    await evento(p.id, 6, martes)
    const res = await consultarEntregasRango630(db, rango)
    const linea = res.pedidos.find(x => x.pedidoId === p.id)?.lineas[0]
    expect(linea?.enRango).toMatchObject({ verificadas: 6, fueraDelRango: 4, sinFechaGlobal: 0 })
    expect(linea?.enRango.detalle.find(x => x.posicionRango === 'DENTRO')).toMatchObject({ cantidadPrevia: 4 })
    expect(res.cobertura).toBe('RANGO_CANDIDATOS_ACOTADO_NO_CERTIFICADO')
  })
  it('auditoría legado sin desglose conserva indicios y no inventa entregas del rango', async () => {
    const p = await pedido(8)
    const a = await db.historial.create({ data: { entidad: 'Pedido', registroId: p.id, accion: 'UPDATE',
      datos: JSON.stringify({ accion: 'ENTREGA_OFICINA', fechaEntrega: martes.toISOString(), parcial: true }) } })
    const res = await consultarEntregasRango630(db, rango)
    expect(res.indiciosLegado).toContainEqual(expect.objectContaining({ auditoriaId: a.id, fechaDeclarada: martes.toISOString(), cantidad: null }))
    expect(res.pedidos.find(x => x.pedidoId === p.id)?.lineas[0].enRango.verificadas).toBe(0)
  })
  it('movimiento sin pedido, agregado de cierre y recuperación no se suman a cumplimiento', async () => {
    const trabajador = await db.trabajador.create({ data: { nombre: 'Rango ' + randomUUID(), rol: 'REPARTIDOR', usaMoto: true } })
    const e = await db.embarque.create({ data: { trabajadorId: trabajador.id, fecha: martes, estado: 'EN_RUTA', baseDinero: 0 } })
    const m = await db.embarqueMovimiento.create({ data: { embarqueId: e.id, tipo: 'RETORNO', cantidad: 9,
      producto: 'PACA_AGUA', origen: 'VEHICULO', destino: 'INSPECCION', createdAt: martes, metadata: { captura: 'CIERRE' } } })
    const recovery = await db.recoveryDecision.create({ data: { embarqueId: e.id, sourceEventId: m.id,
      cantidadDisponibleEnOrigen: 9, cantidad: 2, cantidadAplicada: 2, tipo: 'SOBRANTE', producto: 'PACA_AGUA',
      resultado: 'APLICADA', actorId: 'sintetico-630', reason: 'prueba', createdAt: martes } })
    const res = await consultarEntregasRango630(db, rango)
    expect(res.recoveryRegistrados).toContainEqual(expect.objectContaining({ id: recovery.id, sourceEventId: m.id, cantidadAplicada: 2 }))
    expect(res.custodia).toContainEqual(expect.objectContaining({ id: m.id, atribucion: 'SIN_PEDIDO_ATRIBUIBLE',
      efectoEnEntregasRango: 'NO_SUMAR', pedidosCandidatos: [] }))
    expect(res.pedidos.flatMap(p => p.fuentes).some(f => f.movimientos.includes(m.id))).toBe(false)
  })
  it('snapshot real: escritor concurrente confirma entrega y acumulado sin mezclarse con lectura anterior', async () => {
    const p = await pedido(4)
    await evento(p.id, 4, martes)
    await db.$transaction(async tx => {
      const anterior = await leerEntregasRango630(tx, rango)
      expect(anterior.pedidos.find(x => x.pedidoId === p.id)?.lineas[0].enRango.verificadas).toBe(4)
      await db.$transaction(async escritor => {
        await escritor.pedido.update({ where: { id: p.id }, data: { cPacaAguaEnt: 10 } })
        await escritor.historial.create({ data: { entidad: 'Pedido', registroId: p.id, accion: 'UPDATE',
          datos: JSON.stringify({ accion: 'ENTREGA', consultaEntrega: { version: 1, eventoEntregaId: randomUUID(),
            precisionFecha: 'INSTANTE', fecha: martes.toISOString(), cantidades: [{ producto: 'PACA_AGUA', cantidad: 6 }] } }) } })
      })
      const durante = await leerEntregasRango630(tx, rango)
      const l = durante.pedidos.find(x => x.pedidoId === p.id)?.lineas[0]
      expect(l).toMatchObject({ acumuladoActual: 4, totalIdentificado: 4, residualSinFecha: 0 })
      expect(l?.enRango.verificadas).toBe(4)
    }, { isolationLevel: 'RepeatableRead', timeout: 20_000 })
    const posterior = await consultarEntregasRango630(db, rango)
    expect(posterior.pedidos.find(x => x.pedidoId === p.id)?.lineas[0]).toMatchObject({ acumuladoActual: 10, totalIdentificado: 10, residualSinFecha: 0, enRango: { verificadas: 10 } })
  }, 30_000)
  it('no acepta alcance excesivo ni IDs vacíos', async () => {
    await expect(consultarProyeccionEntregas630(db, [' '])).rejects.toThrow('ALCANCE_PROYECCION_630_INVALIDO')
    await expect(consultarProyeccionEntregas630(db, Array.from({ length: 101 }, (_, i) => String(i)))).rejects.toThrow('ALCANCE_PROYECCION_630_INVALIDO')
  })
})
