// @tests #1029 HU-03-B — el cierre guarda el último conteo menos lo que salió después de contar; si no cuadra, cierra con
// justificación y abre un caso para revisar. Handlers y PostgreSQL reales; datos sintéticos.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { testPrisma, resetAndSeed, disconnect, getAdminUser, registrarBaseDia } from './setup'
import { todayInBogota, startOfDayInBogota } from '@/lib/date-helpers'

const actor = { id: 'placeholder', role: 'ADMIN' }
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async () => ({ user: actor })),
  requireRole: vi.fn(async () => ({ user: actor })),
}))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn(async () => {}) }))

import { GET as leerCierre, POST as cerrar } from '@/app/api/cierre/route'
import { cargasPorConciliar, conciliarCargaAdmin } from '@/lib/conciliar-carga-admin'
import { ENTIDAD_CONCILIACION_CARGA } from '@/lib/conciliacion-carga'
import { conConteosReporte } from './conteos-reporte-fixture'

// Las operaciones sintéticas solo necesitan orden temporal dentro de una misma jornada.
// Milisegundos desde medianoche: no cruzan de día ni inventan ventas futuras al ejecutar CI de madrugada.
let DIA: string
const instante = (ms: number) => new Date(+startOfDayInBogota(DIA) + ms)
const post = (body: unknown) => new NextRequest('http://localhost/api/cierre', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(conConteosReporte(body)),
})
const payload = (agua: number, extra: Record<string, unknown> = {}) => ({
  fecha: DIA, baseDia: 50000, salarios: 0, stockIniAgua: 50, prodAgua: 400, stockFinAgua: agua,
  stockIniHielo: 0, prodHielo: 0, stockFinHielo: 0, sinProduccion: false, reporte: JSON.stringify({ arqueo: { 50000: 1 } }), ...extra,
})

let selladorId: string
async function venta(agua: number, cuando: Date) {
  const cliente = await testPrisma.cliente.create({ data: { nombre: `Sintético ${randomUUID()}`, telefono: randomUUID(), direccion: 'Prueba', activo: true } })
  await testPrisma.pedido.create({ data: {
    clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', fecha: cuando, entregadoAt: cuando,
    estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE', total: 10000, saldo: 10000, totalPagado: 0, cPacaAguaEnt: agua,
  } })
}
async function produccion(conteo: number, conteoAt: Date) {
  await testPrisma.produccion.create({ data: {
    fecha: startOfDayInBogota(DIA), turno: 'MANANA', trabajadorId: selladorId, comSellTotal: 0, createdAt: conteoAt,
    items: { create: [
      { producto: 'PACA_AGUA', conteoA: 400, conteoB: 400, producido: 400, stockIni: 50, comSellador: 0, stockFinFisico: conteo, conteoFinalAt: conteoAt },
      { producto: 'PACA_HIELO', conteoA: 0, conteoB: 0, producido: 0, comSellador: 0, stockFinFisico: 0, conteoFinalAt: conteoAt },
    ] },
  } })
}

describe('#1029 HU-03-B — inventario calculado en el cierre', () => {
  beforeAll(async () => {
    await resetAndSeed(); actor.id = (await getAdminUser()).id
    selladorId = (await testPrisma.trabajador.create({ data: { nombre: `Sellador ${randomUUID()}`, rol: 'SELLADOR', tipoPago: 'COMISION', comPacaAgua: 330, comPacaHielo: 330, comBotellon: 330 } })).id
  })
  beforeEach(async () => {
    DIA = todayInBogota()
    await testPrisma.cierreDia.deleteMany({})
    await testPrisma.ajusteInventario.deleteMany({})
    await testPrisma.responsibilityCase.deleteMany({ where: { tipo: 'DISCREPANCIA_INVENTARIO' } })
    await testPrisma.produccionItem.deleteMany({})
    await testPrisma.produccion.deleteMany({})
    await testPrisma.pedido.deleteMany({})
    await testPrisma.config.upsert({ where: { clave: 'STOCK_INI_AGUA' }, update: { valor: '50' }, create: { clave: 'STOCK_INI_AGUA', valor: '50' } })
    await testPrisma.config.upsert({ where: { clave: 'STOCK_INI_HIELO' }, update: { valor: '0' }, create: { clave: 'STOCK_INI_HIELO', valor: '0' } })
    await registrarBaseDia(DIA, 50000)
  })
  afterAll(disconnect)

  it('conteo final DIA legado sin hora: no vuelve a descontar entregas de la misma jornada', async () => {
    await testPrisma.config.update({ where: { clave: 'STOCK_INI_AGUA' }, data: { valor: '200' } })
    await testPrisma.config.update({ where: { clave: 'STOCK_INI_HIELO' }, data: { valor: '10' } })
    await venta(162, instante(10))
    await venta(37, instante(12))
    for (const [hielo, ms] of [[8, 10], [2, 12]]) {
      const cliente = await testPrisma.cliente.create({ data: { nombre: 'Sintético hielo', telefono: randomUUID(), direccion: 'Prueba' } })
      await testPrisma.pedido.create({ data: {
        clienteId: cliente.id, canal: 'DOMICILIO', origen: 'PEDIDO', fecha: instante(ms), entregadoAt: instante(ms),
        estado: 'ENTREGADO', estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE', total: 1000, saldo: 1000, cPacaHieloEnt: hielo,
      } })
    }
    const p = await testPrisma.produccion.create({ data: {
      fecha: startOfDayInBogota(DIA), turno: 'MANANA', trabajadorId: selladorId, createdAt: instante(11),
      comSellTotal: 0, conteoFinalAlcance: 'DIA',
      items: { create: [
        { producto: 'PACA_AGUA', conteoA: 100, conteoB: 100, producido: 100, stockIni: 200, ventas: 199, stockFinEsperado: 101, consumoInterno: 1, comSellador: 0, stockFinFisico: 100, conteoFinalAt: null },
        { producto: 'PACA_HIELO', conteoA: 14, conteoB: 14, producido: 14, stockIni: 10, ventas: 10, stockFinEsperado: 14, comSellador: 0, stockFinFisico: 14, conteoFinalAt: null },
      ] },
    } })
    const res = await leerCierre(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`))
    expect(res.status).toBe(200)
    const json = await res.json()
    const inv = json.data?.cierre?.inventario ?? json.cierre?.inventario
    expect(inv.PACA_AGUA).toMatchObject({ conteo: 100, salidas: 0, entradas: 0, valor: 100, esCalculado: false })
    expect(inv.PACA_HIELO).toMatchObject({ conteo: 14, salidas: 0, entradas: 0, valor: 14, esCalculado: false })
    const guardado = await testPrisma.produccion.findUniqueOrThrow({ where: { id: p.id }, include: { items: true } })
    expect(guardado.items.every(i => i.conteoFinalAt === null)).toBe(true)
    expect(guardado.items.find(i => i.producto === 'PACA_AGUA')?.stockFinFisico).toBe(100)
    const cierre = await cerrar(post(payload(100, { stockIniAgua: 200, prodAgua: 100, stockIniHielo: 10, prodHielo: 14, stockFinHielo: 14 })))
    expect(cierre.status, JSON.stringify(await cierre.clone().json())).toBe(201)
    expect(await testPrisma.cierreDia.findFirstOrThrow()).toMatchObject({ stockFinAgua: 100, stockFinHielo: 14 })
    expect(await testPrisma.responsibilityCase.count({ where: { tipo: 'DISCREPANCIA_INVENTARIO' } })).toBe(0)
  })

  it.each(['TURNO', null] as const)('conteo legado %s mantiene cálculo posterior cuando no declara alcance DIA', async alcance => {
    await venta(350, instante(10))
    await produccion(100, instante(11))
    await testPrisma.produccion.updateMany({ data: { conteoFinalAlcance: alcance } })
    await testPrisma.produccionItem.updateMany({ data: { conteoFinalAt: null } })
    await venta(10, instante(12))
    const res = await leerCierre(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`))
    const json = await res.json()
    expect((json.data?.cierre?.inventario ?? json.cierre?.inventario).PACA_AGUA).toMatchObject({ conteo: 100, salidas: 10, valor: 90 })
  })

  it('el resumen muestra 100 contadas − 10 que salieron después = 90, y cierra cuadrado sin caso', async () => {
    await venta(350, instante(10))
    await produccion(100, instante(11))
    await venta(10, instante(12))
    const res = await leerCierre(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`))
    const json = await res.json()
    const prod = json.data?.cierre?.produccion ?? json.cierre?.produccion
    const inv = json.data?.cierre?.inventario ?? json.cierre?.inventario
    expect(prod.stockFinAgua).toBe(90)
    expect(prod.stockFinContadoAgua).toBe(100)
    expect(inv.PACA_AGUA).toMatchObject({ conteo: 100, salidas: 10, entradas: 0, calculado: 90, valor: 90, esCalculado: true })
    const r = await cerrar(post(payload(90)))
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
    const c = await testPrisma.cierreDia.findFirstOrThrow()
    expect(c.stockFinAgua).toBe(90)
    expect(await testPrisma.responsibilityCase.count({ where: { tipo: 'DISCREPANCIA_INVENTARIO' } })).toBe(0)
  })

  it.each([
    { nombre: 'confirmación tardía anterior al corte', incluido: 350, conteo: 100, horaVenta: 10, salidas: 10 },
    { nombre: 'entrega ya incluida con hora igual al corte', incluido: 360, conteo: 90, horaVenta: 11, salidas: 0 },
  ])('#630: usa la foto guardada también en el cierre ($nombre)', async caso => {
    await venta(350, instante(9))
    await produccion(caso.conteo, instante(11))
    await testPrisma.produccionItem.updateMany({ where: { producto: 'PACA_AGUA' }, data: { fotoBodega: { version: 1, corte: instante(11).toISOString(), salidas: caso.incluido, entradas: 0, ajustes: 0 } } })
    await venta(10, instante(caso.horaVenta))
    const res = await leerCierre(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`))
    expect(res.status).toBe(200)
    const json = await res.json()
    const inv = json.data?.cierre?.inventario ?? json.cierre?.inventario
    expect(inv.PACA_AGUA).toMatchObject({ conteo: caso.conteo, salidas: caso.salidas, entradas: 0, valor: 90 })
    const r = await cerrar(post(payload(90)))
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
    expect((await testPrisma.cierreDia.findFirstOrThrow()).stockFinAgua).toBe(90)
    expect(await testPrisma.responsibilityCase.count({ where: { tipo: 'DISCREPANCIA_INVENTARIO' } })).toBe(0)
  })

  it('#630: una carga cerrada contradictoria no fabrica un caso contra el sellador ni se consolida como inventario cierto', async () => {
    await venta(350, instante(9))
    await produccion(100, instante(11))
    await testPrisma.produccionItem.updateMany({ where: { producto: 'PACA_AGUA' }, data: { fotoBodega: { version: 1, corte: instante(11).toISOString(), salidas: 350, entradas: 0, ajustes: 0 } } })
    const rep = await testPrisma.trabajador.create({ data: { nombre: `Rep ${randomUUID()}`, rol: 'REPARTIDOR', tipoPago: 'COMISION' } })
    const e = await testPrisma.embarque.create({ data: { trabajadorId: rep.id, fecha: instante(12), estado: 'CERRADO', numeroDia: 995, horaSalida: instante(12), horaLlegada: instante(13), pacasAgua: 7, devueltasAgua: 5, productos: { create: [{ producto: 'PACA_AGUA', cargadas: 7, devueltas: 5 }] }, cargas: { create: [{ createdAt: instante(12), productos: { create: [{ producto: 'PACA_AGUA', cantidad: 5 }] } }] } } })
    try {
      const res = await leerCierre(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`))
      expect(res.status).toBe(200)
      const json = await res.json()
      expect((json.data?.cierre?.inventario ?? json.cierre?.inventario).PACA_AGUA.incierta).toBe(true)
      const r = await cerrar(post(payload(100, { justificacionInventario: 'No demuestra una pérdida' })))
      expect(r.status, JSON.stringify(await r.clone().json())).toBe(409)
      expect((await r.json()).error.code).toBe('INVENTARIO_SIN_EVIDENCIA')
      expect(await testPrisma.cierreDia.count()).toBe(0)
      expect(await testPrisma.responsibilityCase.count({ where: { tipo: 'DISCREPANCIA_INVENTARIO' } })).toBe(0)
      const candidata=(await cargasPorConciliar(testPrisma,DIA)).find(c=>c.embarqueId===e.id && c.producto==='PACA_AGUA')!
      expect(candidata).toMatchObject({historial:5,espejo:7})
      const input={embarqueId:e.id,producto:'PACA_AGUA' as const,eleccion:'HISTORIAL' as const,evidencia:'Comprobante sintético confirma 5 pacas cargadas.',huella:candidata.huella,referencia:randomUUID()}
      const asistente=await testPrisma.user.findUniqueOrThrow({where:{username:'asistente'}})
      await expect(testPrisma.$transaction(tx=>conciliarCargaAdmin(tx,asistente.id,input))).rejects.toMatchObject({status:403})
      expect(await testPrisma.$transaction(tx=>conciliarCargaAdmin(tx,actor.id,input))).toEqual({deduped:false})
      expect(await testPrisma.$transaction(tx=>conciliarCargaAdmin(tx,actor.id,input))).toEqual({deduped:true})
      await expect(testPrisma.$transaction(tx=>conciliarCargaAdmin(tx,actor.id,{...input,referencia:randomUUID()}))).rejects.toMatchObject({status:409})
      const audit=await testPrisma.historial.findMany({where:{entidad:ENTIDAD_CONCILIACION_CARGA,registroId:e.id}})
      expect(audit).toHaveLength(1)
      expect(audit[0].usuarioId).toBe(actor.id)
      expect(JSON.parse(audit[0].datos)).toMatchObject({totalAntes:5,espejoAntes:7,antes:5,despues:5})
      expect((await testPrisma.embarque.findUniqueOrThrow({where:{id:e.id}})).pacasAgua).toBe(7)
      expect((await cargasPorConciliar(testPrisma,DIA)).some(c=>c.embarqueId===e.id)).toBe(false)
      const nuevo=await leerCierre(new NextRequest(`http://localhost/api/cierre?fecha=${DIA}`))
      const conciliado=(await nuevo.json()).cierre.inventario.PACA_AGUA
      expect(conciliado.incierta).toBeUndefined()
      expect(conciliado.valor).toBe(100)
      const final=await cerrar(post(payload(100)))
      expect(final.status,JSON.stringify(await final.clone().json())).toBe(201)
      expect(await testPrisma.responsibilityCase.count({where:{tipo:'DISCREPANCIA_INVENTARIO'}})).toBe(0)
    } finally {
      await testPrisma.embarque.delete({ where: { id: e.id } })
    }
  })

  it('#630: la conciliación y el cierre concurrentes nunca sellan un faltante falso',async()=>{
    await venta(350,instante(9))
    await produccion(100,instante(11))
    await testPrisma.produccionItem.updateMany({where:{producto:'PACA_AGUA'},data:{fotoBodega:{version:1,corte:instante(11).toISOString(),salidas:350,entradas:0,ajustes:0}}})
    const rep=await testPrisma.trabajador.create({data:{nombre:`Rep ${randomUUID()}`,rol:'REPARTIDOR',tipoPago:'COMISION'}})
    const e=await testPrisma.embarque.create({data:{trabajadorId:rep.id,fecha:instante(12),estado:'CERRADO',numeroDia:996,horaSalida:instante(12),horaLlegada:instante(13),pacasAgua:7,devueltasAgua:5,productos:{create:[{producto:'PACA_AGUA',cargadas:7,devueltas:5}]},cargas:{create:[{createdAt:instante(12),productos:{create:[{producto:'PACA_AGUA',cantidad:5}]}}]}}})
    let liberar:()=>void=()=>undefined
    let avisar:()=>void=()=>undefined
    const lista=new Promise<void>(r=>{avisar=r})
    const liberada=new Promise<void>(r=>{liberar=r})
    const candidata=(await cargasPorConciliar(testPrisma,DIA)).find(c=>c.embarqueId===e.id&&c.producto==='PACA_AGUA')!
    const conciliar=testPrisma.$transaction(async tx=>{
      await conciliarCargaAdmin(tx,actor.id,{embarqueId:e.id,producto:'PACA_AGUA',eleccion:'HISTORIAL',evidencia:'Comprobante sintético 5 cargadas y 5 regresadas.',huella:candidata.huella,referencia:randomUUID()})
      avisar()
      await liberada
    },{timeout:15000})
    try{
      await lista
      const peticion=cerrar(post(payload(100)))
      await new Promise(r=>setTimeout(r,250))
      liberar()
      await conciliar
      let respuesta=await peticion
      if(respuesta.status===409){
        expect((await respuesta.json()).error.code).toBe('INVENTARIO_SIN_EVIDENCIA')
        expect(await testPrisma.cierreDia.count()).toBe(0)
        respuesta=await cerrar(post(payload(100)))
      }
      expect(respuesta.status,JSON.stringify(await respuesta.clone().json())).toBe(201)
      expect(await testPrisma.cierreDia.count()).toBe(1)
      expect((await testPrisma.cierreDia.findFirstOrThrow()).stockFinAgua).toBe(100)
      expect(await testPrisma.responsibilityCase.count({where:{tipo:'DISCREPANCIA_INVENTARIO'}})).toBe(0)
      expect(await testPrisma.historial.count({where:{entidad:ENTIDAD_CONCILIACION_CARGA,registroId:e.id}})).toBe(1)
    }finally{
      liberar()
      await conciliar.catch(()=>undefined)
      await testPrisma.embarque.delete({where:{id:e.id}})
    }
  })

  it('la pantalla manda el conteo viejo (100): 409 y no cierra', async () => {
    await venta(350, instante(10))
    await produccion(100, instante(11))
    await venta(10, instante(12))
    const r = await cerrar(post(payload(100)))
    expect(r.status).toBe(409)
    expect((await r.json()).error.code).toBe('INVENTARIO_CAMBIO')
    expect(await testPrisma.cierreDia.count()).toBe(0)
  })

  it('no cuadra: sin justificación 422; con justificación cierra y abre un caso a nombre del sellador', async () => {
    await venta(348, instante(10)) // esperado 92, calculado 90: faltan 2
    await produccion(100, instante(11))
    await venta(10, instante(12))
    const sin = await cerrar(post(payload(90)))
    expect(sin.status).toBe(422)
    expect((await sin.json()).error.code).toBe('JUSTIFICACION_INVENTARIO_REQUERIDA')
    const con = await cerrar(post(payload(90, { justificacionInventario: 'Dos rotas al cargar' })))
    expect(con.status, JSON.stringify(await con.clone().json())).toBe(201)
    const casos = await testPrisma.responsibilityCase.findMany({ where: { tipo: 'DISCREPANCIA_INVENTARIO' } })
    expect(casos).toHaveLength(1)
    expect(casos[0].trabajadorId).toBe(selladorId)
    expect(casos[0].estado).toBe('ABIERTA')
    expect(casos[0].descripcion).toContain('faltan 2')
    const c = await testPrisma.cierreDia.findFirstOrThrow()
    expect(c.stockFinAgua).toBe(90)
    expect(JSON.stringify(c.reporte)).toContain('Dos rotas al cargar')
  })

  it('da menos de cero: guarda 0, exige justificación y el caso guarda cuánto faltó', async () => {
    await produccion(5, instante(11))
    await venta(8, instante(12))
    // esperado: 50 + 400 − 8 = 442; calculado 5 − 8 = −3 → 0
    const r = await cerrar(post(payload(0, { justificacionInventario: 'No sabemos' })))
    expect(r.status, JSON.stringify(await r.clone().json())).toBe(201)
    expect((await testPrisma.cierreDia.findFirstOrThrow()).stockFinAgua).toBe(0)
    const caso = await testPrisma.responsibilityCase.findFirstOrThrow({ where: { tipo: 'DISCREPANCIA_INVENTARIO' } })
    expect(caso.descripcion).toContain('−3')
  })
})
