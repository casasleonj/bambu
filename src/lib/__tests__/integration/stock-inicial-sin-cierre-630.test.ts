// @tests #630 F2-C — stock inicial cuando el día anterior no tiene cierre de caja. PostgreSQL y handlers reales;
// datos sintéticos (sin cantidades ni identificadores reales del incidente 24-nov).
//
// Decisión PO 13-dic-2026 (opción B): conteo final «del día» de Producción y, si no hay, cálculo teórico
// (último cierre + producción neta − entregas de los días sin cierre).
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
const mockAuth = vi.fn()
vi.mock('@/lib/auth', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { GET as leerProduccion, POST as crearProduccion } from '@/app/api/produccion/route'
import { PUT as editarProduccion } from '@/app/api/produccion/[id]/route'
import { GET as previewProduccion } from '@/app/api/produccion/preview/route'
import { resolverStockInicial, resolverStockInicialDetallado } from '@/lib/stock-inicial'
import { calcularInventarioCierre } from '@/lib/inventario-cierre'
import { dayInBogota, startOfDayInBogota } from '@/lib/date-helpers'

const dia = (atras: number) => dayInBogota(new Date(Date.now() - atras * 86_400_000))
let adminId: string

const post = (body: unknown) => new NextRequest('http://localhost/api/produccion', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const sellador = () => testPrisma.trabajador.create({
  data: { nombre: `Sellador ${randomUUID()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 },
})
const item = (producto: 'PACA_AGUA' | 'PACA_HIELO', n: number, fisico: number | null, extra: Record<string, number> = {}) =>
  ({ producto, conteoA: n, conteoB: n, stockFinFisico: fisico, ...extra })

async function producir(fecha: string, agua: number, fisicoAgua: number | null, alcance: 'DIA' | 'TURNO' | null, extra: Record<string, number> = {}) {
  const s = await sellador()
  const res = await crearProduccion(post({
    fecha, turno: 'MANANA', trabajadorId: s.id, obs: 'Prueba sintética #630 F2-C',
    items: [item('PACA_AGUA', agua, fisicoAgua, extra), item('PACA_HIELO', 0, fisicoAgua === null ? null : 0)],
    ...(alcance ? { conteoFinalAlcance: alcance } : {}),
  }))
  if (![200, 201].includes(res.status)) console.error('POST falló:', res.status, JSON.stringify(await res.json()).slice(0, 400))
  expect([200, 201]).toContain(res.status)
  const j = await res.json()
  return (j.produccion ?? j.data?.produccion) as { id: string }
}

async function cerrar(fecha: string, stockFinAgua: number) {
  await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(fecha), cerradoPor: adminId, stockFinAgua, stockFinHielo: 0 } })
}

/** Entrega real de pacas de agua (pedido ENTREGADO + evento con instante): la fuente de `unidadesEntregadasDelDia`. */
async function entregarAgua(fecha: string, cantidad: number) {
  const cliente = await testPrisma.cliente.findFirst({ select: { id: true } })
  const instante = new Date(startOfDayInBogota(fecha).getTime() + 10 * 3_600_000)
  const p = await testPrisma.pedido.create({
    data: {
      clienteId: cliente!.id, canal: 'DOMICILIO', origen: 'PEDIDO', estado: 'ENTREGADO',
      estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE',
      total: 1000, saldo: 1000, totalPagado: 0, fecha: startOfDayInBogota(fecha), entregadoAt: instante, cPacaAguaEnt: cantidad,
    },
  })
  await testPrisma.historial.create({
    data: {
      entidad: 'Pedido', registroId: p.id, accion: 'UPDATE', usuarioId: 'sistema', fecha: instante,
      datos: JSON.stringify({ accion: 'ENTREGA', consultaEntrega: {
        version: 1, fecha: instante.toISOString(), eventoEntregaId: randomUUID(), repartidorId: null,
        precisionFecha: 'INSTANTE', cantidades: [{ producto: 'PACA_AGUA', cantidad }],
      } }),
    },
  })
}

async function limpiar() {
  await testPrisma.embarqueMovimiento.deleteMany({})
  await testPrisma.embarqueProducto.deleteMany({})
  await testPrisma.embarque.deleteMany({})
  await testPrisma.produccionItem.deleteMany({})
  await testPrisma.produccion.deleteMany({})
  await testPrisma.cierreDia.deleteMany({})
  await testPrisma.historial.deleteMany({ where: { entidad: 'Pedido' } })
  await testPrisma.pedidoItem.deleteMany({})
  await testPrisma.pedido.deleteMany({})
  await testPrisma.config.deleteMany({ where: { clave: { in: ['STOCK_INI_AGUA', 'STOCK_INI_HIELO', 'STOCK_INI_BOTELLON', 'STOCK_ESTIMADO_HOY'] } } })
}

const inicialAgua = async (fecha: string) => (await resolverStockInicial(testPrisma, startOfDayInBogota(fecha))).stockIniAgua

describe('#630 F2-C — stock inicial sin cierre del día anterior (opción B)', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
  })
  afterAll(disconnect)
  beforeEach(async () => {
    await limpiar()
    mockAuth.mockResolvedValue({
      user: { id: adminId, role: 'ADMIN', rol: 'ADMIN', email: 'admin@bambu.com' },
      expires: '2099-01-01T00:00:00.000Z',
    })
  })

  it('incidente 24-nov: D−1 con conteo «del día» y sin cierre ⇒ el inicial de D es ese conteo, no el cierre de D−2', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    await entregarAgua(d1, 10)
    await producir(d1, 30, 115, 'DIA') // teórico sería 100 + 30 − 10 = 120; el conteo dice 115
    expect(await inicialAgua(d)).toBe(115)
    const det = await resolverStockInicialDetallado(testPrisma, startOfDayInBogota(d))
    expect(det.fuente.PACA_AGUA).toBe('CONTEO_DIA')
  })

  it('sin conteo «del día» (solo de turno o sin conteo) ⇒ cálculo teórico: cierre + producción neta − entregas', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    await entregarAgua(d1, 10)
    await producir(d1, 30, 999, 'TURNO', { rotas: 2 }) // un conteo de turno no es ancla
    expect(await inicialAgua(d)).toBe(100 + (30 - 2) - 10)
    expect((await resolverStockInicialDetallado(testPrisma, startOfDayInBogota(d))).fuente.PACA_AGUA).toBe('TEORICO')
  })

  it('día sin producción pero con entregas ⇒ cierre − entregas (antes se heredaba el cierre entero)', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    await entregarAgua(d1, 7)
    expect(await inicialAgua(d)).toBe(93)
  })

  it('conteo «del día» de un día anterior + movimientos de los días siguientes sin cierre', async () => {
    const [d3, d2, d1, d] = [dia(4), dia(3), dia(2), dia(1)]
    await cerrar(d3, 100)
    await producir(d2, 10, 80, 'DIA') // conteo 80 cierra d2
    await entregarAgua(d2, 50) // ya está dentro del conteo de d2: no se vuelve a restar
    await producir(d1, 20, null, null)
    await entregarAgua(d1, 5)
    expect(await inicialAgua(d)).toBe(80 + 20 - 5)
    expect((await resolverStockInicialDetallado(testPrisma, startOfDayInBogota(d))).fuente.PACA_AGUA).toBe('CONTEO_DIA_MAS_TEORICO')
  })

  it('con cierre del día anterior manda el cierre, aunque haya conteo «del día» (regla #545 intacta)', async () => {
    const [d1, d] = [dia(2), dia(1)]
    await producir(d1, 30, 115, 'DIA')
    await cerrar(d1, 118)
    expect(await inicialAgua(d)).toBe(118)
    expect((await resolverStockInicialDetallado(testPrisma, startOfDayInBogota(d))).fuente.PACA_AGUA).toBe('CIERRE_PREVIO')
  })

  it('cero contado «del día» es un conteo real (no se confunde con «sin dato»)', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    await producir(d1, 5, 0, 'DIA')
    expect(await inicialAgua(d)).toBe(0)
  })

  it('la vista previa y el alta de Producción de D usan el mismo inicial (ancla + neto previo del día, #645)', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    await producir(d1, 30, 115, 'DIA')

    const prev = await previewProduccion(new NextRequest(`http://localhost/api/produccion/preview?fecha=${d}`))
    expect(prev.status).toBe(200)
    const pj = await prev.json()
    const datos = pj.data ?? pj
    expect(datos.stockIniAgua ?? datos.stockInicial?.stockIniAgua).toBe(115)

    const prod = await producir(d, 20, 135, 'DIA')
    const guardado = await testPrisma.produccionItem.findFirst({ where: { produccionId: prod.id, producto: 'PACA_AGUA' }, select: { stockIni: true } })
    expect(guardado?.stockIni).toBe(115)
  })

  it('BODEGA-3 · el arrastre de un cierre físico no vuelve a restar la entrega de la carga de ayer', async () => {
    const [d3, d2, d1, d] = [dia(4), dia(3), dia(2), dia(1)]
    await testPrisma.cierreDia.create({ data: { fecha: startOfDayInBogota(d3), createdAt: new Date(startOfDayInBogota(d3).getTime()+18*3600000), cerradoPor: adminId, stockFinAgua: 100, stockFinHielo: 0, stockFinBotellon: 0, reporte: { inventarioCalculadoV1: true } } })
    const rep = await testPrisma.trabajador.create({ data: { nombre: `Rep ${randomUUID()}`, rol: 'REPARTIDOR', tipoPago: 'COMISION' } })
    const carga = new Date(startOfDayInBogota(d2).getTime()+10*3600000)
    const e = await testPrisma.embarque.create({ data: { trabajadorId: rep.id, fecha: carga, estado: 'EN_RUTA', numeroDia: 990, horaSalida: carga, pacasAgua: 20, productos: { create: [{ producto: 'PACA_AGUA', cargadas: 20 }] }, cargas: { create: [{ createdAt: carga, productos: { create: [{ producto: 'PACA_AGUA', cantidad: 20 }] } }] } } })
    expect(await inicialAgua(d1)).toBe(80)
    const entrega = new Date(startOfDayInBogota(d1).getTime()+10*3600000)
    const cliente = await testPrisma.cliente.findFirstOrThrow()
    await testPrisma.pedido.create({ data: { clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE', total: 1000, saldo: 1000, totalPagado: 0, fecha: carga, entregadoAt: entrega, cPacaAguaEnt: 15, embarqueId: e.id } })
    const llegada = new Date(startOfDayInBogota(d1).getTime()+14*3600000)
    await testPrisma.embarque.update({ where: { id: e.id }, data: { estado: 'CERRADO', horaLlegada: llegada, devueltasAgua: 5, productos: { update: { where: { embarqueId_producto: { embarqueId: e.id, producto: 'PACA_AGUA' } }, data: { devueltas: 5 } } } } })
    expect(await inicialAgua(d)).toBe(85)
  })

  it('BODEGA-4 · conteo de bodega del día 100 y carga 20 posterior al conteo, inicial siguiente 80', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    const prod = await producir(d1, 0, 100, 'DIA')
    const corte = new Date(startOfDayInBogota(d1).getTime()+12*3600000)
    await testPrisma.produccionItem.update({ where: { produccionId_producto: { produccionId: prod.id, producto: 'PACA_AGUA' } }, data: { conteoFinalAt: corte, fotoBodega: { version: 1, corte: corte.toISOString(), salidas: 0, entradas: 0, ajustes: 0 } } })
    const rep = await testPrisma.trabajador.create({ data: { nombre: `Rep ${randomUUID()}`, rol: 'REPARTIDOR', tipoPago: 'COMISION' } })
    const carga = new Date(+corte+3600000)
    await testPrisma.embarque.create({ data: { trabajadorId: rep.id, fecha: carga, estado: 'EN_RUTA', numeroDia: 991, horaSalida: carga, pacasAgua: 20, productos: { create: [{ producto: 'PACA_AGUA', cargadas: 20 }] }, cargas: { create: [{ createdAt: carga, productos: { create: [{ producto: 'PACA_AGUA', cantidad: 20 }] } }] } } })
    expect(await inicialAgua(d)).toBe(80)
  })

  it('BODEGA-7 · conserva el conteo y suma la producción y los movimientos posteriores del mismo día', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    const prod = await producir(d1, 0, 100, 'DIA')
    const corte = new Date(+startOfDayInBogota(d1)+10*3600000)
    await testPrisma.produccion.update({ where: { id: prod.id }, data: { createdAt: new Date(+corte-1) } })
    await testPrisma.produccionItem.update({ where: { produccionId_producto: { produccionId: prod.id, producto: 'PACA_AGUA' } }, data: { conteoFinalAt: corte, fotoBodega: { version: 1, corte: corte.toISOString(), salidas: 0, entradas: 0, ajustes: 0 } } })
    const tarde = await producir(d1, 50, null, null)
    await testPrisma.produccion.update({ where: { id: tarde.id }, data: { turno: 'TARDE', createdAt: new Date(+corte+2*3600000) } })
    const rep = await testPrisma.trabajador.create({ data: { nombre: `Rep ${randomUUID()}`, rol: 'REPARTIDOR', tipoPago: 'COMISION' } })
    const carga = new Date(+corte+3*3600000)
    await testPrisma.embarque.create({ data: { trabajadorId: rep.id, fecha: carga, estado: 'EN_RUTA', numeroDia: 992, horaSalida: carga, pacasAgua: 30, productos: { create: [{ producto: 'PACA_AGUA', cargadas: 30 }] }, cargas: { create: [{ createdAt: carga, productos: { create: [{ producto: 'PACA_AGUA', cantidad: 30 }] } }] } } })
    expect(await inicialAgua(d)).toBe(120)
  })

  it('BODEGA-8 · un movimiento confirmado tarde con hora anterior al corte no desaparece ni repite lo ya incluido', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    const prod = await producir(d1, 0, 90, 'DIA')
    const corte = new Date(+startOfDayInBogota(d1)+10*3600000)
    await testPrisma.produccion.update({ where: { id: prod.id }, data: { createdAt: new Date(+corte-1) } })
    await testPrisma.produccionItem.update({ where: { produccionId_producto: { produccionId: prod.id, producto: 'PACA_AGUA' } }, data: { conteoFinalAt: corte, fotoBodega: { version: 1, corte: corte.toISOString(), salidas: 10, entradas: 0, ajustes: 0 } } })
    // El evento 1 estaba en la foto. El 2 se confirma luego, aunque su marca horaria quedó antes.
    for (const [numeroDia, cantidad, hora] of [[993,10,2],[994,20,1]]) {
      const rep = await testPrisma.trabajador.create({ data: { nombre: `Rep ${randomUUID()}`, rol: 'REPARTIDOR', tipoPago: 'COMISION' } })
      const carga = new Date(+corte-hora*3600000)
      await testPrisma.embarque.create({ data: { trabajadorId: rep.id, fecha: carga, estado: 'EN_RUTA', numeroDia, horaSalida: carga, pacasAgua: cantidad, productos: { create: [{ producto: 'PACA_AGUA', cargadas: cantidad }] }, cargas: { create: [{ createdAt: carga, productos: { create: [{ producto: 'PACA_AGUA', cantidad }] } }] } } })
    }
    expect(await inicialAgua(d)).toBe(70)
  })

  it('BODEGA-9 · producción de ese día registrada tarde después de un conteo preciso no se infiere como producción físicamente posterior', async () => {
    const [d2, d1, d] = [dia(3), dia(2), dia(1)]
    await cerrar(d2, 100)
    const prod = await producir(d1, 0, 100, 'DIA')
    const corte = new Date(+startOfDayInBogota(d1)+10*3600000)
    await testPrisma.produccion.update({ where: { id: prod.id }, data: { createdAt: new Date(+corte-1) } })
    await testPrisma.produccionItem.update({ where: { produccionId_producto: { produccionId: prod.id, producto: 'PACA_AGUA' } }, data: { conteoFinalAt: corte, fotoBodega: { version: 1, corte: corte.toISOString(), salidas: 0, entradas: 0, ajustes: 0 } } })
    const tarde = await producir(d1, 50, null, null)
    await testPrisma.produccion.update({ where: { id: tarde.id }, data: { turno: 'TARDE', createdAt: new Date(+startOfDayInBogota(d)+3600000) } })
    const ini = await resolverStockInicialDetallado(testPrisma, startOfDayInBogota(d))
    expect(ini.stockIniAgua).toBe(100)
    expect(ini.incertidumbreProduccion?.PACA_AGUA).toBe(d1)
    expect(ini.incertidumbreFisica??[]).not.toContain('PACA_AGUA')
  })

  it('BODEGA-10 H1 · una MAÑANA registrada a las 17h no se suma otra vez al conteo DIA de TARDE',async()=>{
    const [d2,d1,d]=[dia(3),dia(2),dia(1)]
    await cerrar(d2,100)
    const prod=await producir(d1,0,150,'DIA')
    const corte=new Date(+startOfDayInBogota(d1)+15*3600000)
    await testPrisma.produccion.update({where:{id:prod.id},data:{turno:'TARDE',createdAt:new Date(+corte-1)}})
    await testPrisma.produccionItem.update({where:{produccionId_producto:{produccionId:prod.id,producto:'PACA_AGUA'}},data:{conteoFinalAt:corte,fotoBodega:{version:1,corte:corte.toISOString(),salidas:0,entradas:0,ajustes:0}}})
    const anterior=await producir(d1,50,null,null)
    await testPrisma.produccion.update({where:{id:anterior.id},data:{turno:'MANANA',createdAt:new Date(+corte+2*3600000)}})
    expect(await inicialAgua(d)).toBe(150)
    const siguiente=await producir(d,0,150,'DIA')
    expect((await testPrisma.produccionItem.findUniqueOrThrow({where:{produccionId_producto:{produccionId:siguiente.id,producto:'PACA_AGUA'}}})).diferencia).toBe(0)
    // La recuperación del día pendiente tampoco debe atribuir al último
    // sellador la diferencia del conteo anterior que incluyó producción
    // todavía no registrada.
    const previa=await previewProduccion(new NextRequest(`http://localhost/api/produccion/preview?registroId=${anterior.id}`))
    const datos=await previa.json()
    const previo=await testPrisma.produccion.findUniqueOrThrow({where:{id:anterior.id}})
    const r=await editarProduccion(new NextRequest(`http://localhost/api/produccion/${anterior.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      expectedUpdatedAt:previo.updatedAt.toISOString(),conteoFinalAlcance:'DIA',items:[{producto:'PACA_AGUA',stockFinFisico:150},{producto:'PACA_HIELO',stockFinFisico:0}],
      stockInicialEsperado:{stockIniAgua:datos.stockIniAgua,stockIniHielo:datos.stockIniHielo},huellaBodegaEsperada:datos.bodega.huella,
    })}),{params:Promise.resolve({id:anterior.id})})
    expect(r.status,JSON.stringify(await r.clone().json())).toBe(200)
    const registros=await testPrisma.produccion.findMany({where:{fecha:startOfDayInBogota(d1)},include:{items:true},orderBy:{createdAt:'asc'}})
    const inv=(await calcularInventarioCierre(testPrisma,registros,startOfDayInBogota(d))).PACA_AGUA!
    expect(inv.conteosDelDia.map(c=>c.diferenciaPropia)).toEqual([0,0])
    const historial=await leerProduccion(new NextRequest(`http://localhost/api/produccion?fecha=${d1}&turno=TARDE`))
    expect(historial.status).toBe(200)
    const visible=(await historial.json()).produccion
    expect(visible).toHaveLength(1)
    expect(visible[0].items.find((i:{producto:string})=>i.producto==='PACA_AGUA')).toMatchObject({
      diferencia:-50,diferenciaRevision:{diferencia:0,corregida:true,produccionTardia:true}
    })
    expect((await testPrisma.produccionItem.findUniqueOrThrow({where:{produccionId_producto:{produccionId:prod.id,producto:'PACA_AGUA'}}})).diferencia).toBe(-50)

  })

  it.each(['TARDE','JORNADA'] as const)('BODEGA-11 H2 · registro tardío %s sin orden fiable: no suma ni inventa carga; se recupera con un recuento real',async turno=>{
    const [d2,d1,d]=[dia(3),dia(2),dia(1)]
    await cerrar(d2,100)
    const prod=await producir(d1,0,100,'DIA')
    const corte=new Date(+startOfDayInBogota(d1)+15*3600000)
    await testPrisma.produccion.update({where:{id:prod.id},data:{turno:'TARDE',createdAt:new Date(+corte-1)}})
    await testPrisma.produccionItem.update({where:{produccionId_producto:{produccionId:prod.id,producto:'PACA_AGUA'}},data:{conteoFinalAt:corte,fotoBodega:{version:1,corte:corte.toISOString(),salidas:0,entradas:0,ajustes:0}}})
    const tarde=await producir(d1,50,null,null)
    await testPrisma.produccion.update({where:{id:tarde.id},data:{turno,createdAt:new Date(+corte+2*3600000)}})
    const inicial=await resolverStockInicialDetallado(testPrisma,startOfDayInBogota(d))
    expect(inicial.stockIniAgua).toBe(100)
    expect(inicial.incertidumbreProduccion?.PACA_AGUA).toBe(d1)
    expect(inicial.incertidumbreFisica??[]).not.toContain('PACA_AGUA')
    const prev=await previewProduccion(new NextRequest(`http://localhost/api/produccion/preview?fecha=${d}`))
    const b=(await prev.json()).bodega.movimientos.agua
    expect(b).toMatchObject({incierta:true,produccionInciertaDesde:d1})
    const s=await sellador()
    const bloqueado=await crearProduccion(post({fecha:d,turno:'MANANA',trabajadorId:s.id,items:[item('PACA_AGUA',0,150),item('PACA_HIELO',0,0)],conteoFinalAlcance:'DIA'}))
    expect(bloqueado.status).toBe(409)
    expect((await bloqueado.json()).error.code).toBe('BODEGA_PRODUCCION_INCIERTA')
    expect(await testPrisma.produccion.count({where:{fecha:startOfDayInBogota(d)}})).toBe(0)
    const previa=await previewProduccion(new NextRequest(`http://localhost/api/produccion/preview?registroId=${tarde.id}`))
    const datos=await previa.json()
    const previo=await testPrisma.produccion.findUniqueOrThrow({where:{id:tarde.id}})
    const r=await editarProduccion(new NextRequest(`http://localhost/api/produccion/${tarde.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      expectedUpdatedAt:previo.updatedAt.toISOString(),conteoFinalAlcance:'DIA',items:[{producto:'PACA_AGUA',stockFinFisico:150},{producto:'PACA_HIELO',stockFinFisico:0}],
      stockInicialEsperado:{stockIniAgua:datos.stockIniAgua,stockIniHielo:datos.stockIniHielo},huellaBodegaEsperada:datos.bodega.huella,
    })}),{params:Promise.resolve({id:tarde.id})})
    expect(r.status,JSON.stringify(await r.clone().json())).toBe(200)
    expect((await testPrisma.produccionItem.findUniqueOrThrow({where:{produccionId_producto:{produccionId:tarde.id,producto:'PACA_AGUA'}}})).diferencia).toBe(0)
    const recuperado=await resolverStockInicialDetallado(testPrisma,startOfDayInBogota(d))
    expect(recuperado.stockIniAgua).toBe(150)
    expect(recuperado.incertidumbreProduccion?.PACA_AGUA).toBeUndefined()
    const siguiente=await producir(d,0,150,'DIA')
    expect((await testPrisma.produccionItem.findUniqueOrThrow({where:{produccionId_producto:{produccionId:siguiente.id,producto:'PACA_AGUA'}}})).diferencia).toBe(0)
  })

  it('sin cierre alguno se conserva el empalme por Config (no se inventa ancla)', async () => {
    await testPrisma.config.create({ data: { clave: 'STOCK_INI_AGUA', valor: '55' } })
    const d1 = dia(2)
    await producir(d1, 30, 70, 'DIA')
    const det = await resolverStockInicialDetallado(testPrisma, startOfDayInBogota(dia(1)))
    expect(det.stockIniAgua).toBe(55)
    expect(det.fuente.PACA_AGUA).toBe('CONFIG')
  })
})
