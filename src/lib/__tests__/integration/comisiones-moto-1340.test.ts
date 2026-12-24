// @tests #1340 — tarifas reales y doble comisión sin doble pago, PostgreSQL sintético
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
import { POST as crearProduccion } from '@/app/api/produccion/route'
import { POST as pagarComision } from '@/app/api/nomina/dia/pagar/route'
import { POST as crearNomina } from '@/app/api/nomina/route'
import { GET as resumenCierre } from '@/app/api/cierre/route'
import { crearPedidoUseCase } from '@/modules/pedidos'
import { todayStringBogota } from '@/lib/dates'
import { POST as crearTrabajador } from '@/app/api/trabajadores/route'
import { PUT as editarTrabajador } from '@/app/api/trabajadores/[id]/route'
import { POST as entregarOficina } from '@/app/api/pedidos/[id]/gestion-admin/entrega/route'
import { CLAVE_GESTION_ADMIN_SIN_EMBARQUE } from '@/lib/gestion-admin'


const HOY = todayStringBogota()
let adminId: string
const post = (url: string, body: unknown) => new NextRequest(`http://localhost${url}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const cierre = async () => (await (await resumenCierre(new NextRequest(`http://localhost/api/cierre?fecha=${HOY}`))).json()).cierre
const item = (producto: 'PACA_AGUA' | 'PACA_HIELO', n: number) => ({ producto, conteoA:n, conteoB:n })

describe('#1340 — roles de producción y reparto eventual', () => {
  beforeAll(async () => { await resetAndSeed(); adminId = (await getAdminUser()).id; await testPrisma.config.upsert({ where:{ clave:CLAVE_GESTION_ADMIN_SIN_EMBARQUE }, create:{clave:CLAVE_GESTION_ADMIN_SIN_EMBARQUE,valor:'true'}, update:{valor:'true'} }) })
  beforeEach(() => mockAuth.mockResolvedValue({ user: { id:adminId, role:'ADMIN' }, expires:'2099-01-01T00:00:00.000Z' }))
  afterAll(disconnect)
  it.each(['EMPACADOR','ENTUBADOR'] as const)('%s: altas, tarifas vigentes, producción + reparto, caja y nómina', async (rol) => {
    const tipoPago = rol === 'EMPACADOR' ? 'COMISION' : 'MIXTO'
    const res = await crearTrabajador(post('/api/trabajadores', {
      nombre:`QA ${rol} ${randomUUID()}`, rol, tipoPago, usaMoto:true, capacidadKg:500,
      comPacaAgua:120, comPacaHielo:120, comBotellon:120,
      comRepartAgua:400, comRepartHielo:450, comRepartBotellon:500,
      salarioFijo: tipoPago === 'MIXTO' ? 10000 : 0,
    }))
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
    const { trabajador } = await res.json()
    const dual = await testPrisma.trabajador.findUniqueOrThrow({where:{id:trabajador.id}})
    expect(dual).toMatchObject({rol, tipoPago, usaMoto:true})
    expect(Number(dual.comPacaAgua)).toBe(120)
    expect(Number(dual.comRepartAgua)).toBe(400)
    const edit = await editarTrabajador(new NextRequest(`http://localhost/api/trabajadores/${dual.id}`, {
      method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({comRepartAgua:500}),
    }), {params:Promise.resolve({id:dual.id})})
    expect(edit.status, JSON.stringify(await edit.clone().json())).toBe(200)
    const nuevo = await testPrisma.trabajador.findUniqueOrThrow({where:{id:dual.id}})
    expect(Number(nuevo.comRepartAgua)).toBe(500)
    expect(Number(nuevo.comPacaAgua)).toBe(120)

    const s = await testPrisma.trabajador.create({data:{nombre:`Sellador QA ${randomUUID()}`, rol:'SELLADOR', tipoPago:'COMISION', comPacaAgua:330, comPacaHielo:330}})
    const prod = await crearProduccion(post('/api/produccion', {
      turno: rol === 'EMPACADOR' ? 'MANANA' : 'TARDE', trabajadorId:s.id,
      items:[item('PACA_AGUA',20), item('PACA_HIELO',10)], botellonesLlenados:0,
      equipo:{formaPago:'OFICINA', participantes:[{trabajadorId:dual.id,empaco:rol==='EMPACADOR',entubo:rol==='ENTUBADOR',montoPorPaca:120}]},
    }))
    expect(prod.status, JSON.stringify(await prod.clone().json())).toBe(201)
    const c = await testPrisma.cliente.create({data:{nombre:`Sintético ${randomUUID()}`,telefono:randomUUID(),direccion:'Prueba',activo:true}})
    const { pedido } = await crearPedidoUseCase.execute({clienteId:c.id,canal:'DOMICILIO',origen:'PEDIDO',
      items:[{producto:'PACA_AGUA',cantidad:2}],pagos:[],createdById:adminId,createdByRole:'ADMIN',offlineId:`dual-${randomUUID()}`})
    // Recorrido canónico moderno: oficina registra entrega a domicilio y quién la hizo.
    const entrega = await entregarOficina(post(`/api/pedidos/${pedido.id}/gestion-admin/entrega`, {
      offlineId:`entrega-${randomUUID()}`, itemsEntregados:[{producto:'PACA_AGUA',cantidad:2}],
      repartidorId:dual.id, promesaPagoFecha:HOY,
    }), {params:Promise.resolve({id:pedido.id})})
    expect(entrega.status, JSON.stringify(await entrega.clone().json())).toBe(200)
    expect(await testPrisma.historial.count({where:{entidad:'Pedido',registroId:pedido.id,accion:'UPDATE'}})).toBeGreaterThan(0)
    const antes = await cierre()
    expect(antes.comisionesAuto.selladores.find((x:{trabajadorId:string})=>x.trabajadorId===dual.id)).toMatchObject({total:3600,pagado:0})
    expect(antes.comisionesAuto.repartidores.find((x:{trabajadorId:string})=>x.trabajadorId===dual.id)).toMatchObject({total:1000,pagado:0})
    for (const [concepto,montoEsperado] of [['PRODUCCION',3600],['REPARTO',1000]] as const) {
      const pago = await pagarComision(post('/api/nomina/dia/pagar',{fechaPagoReal:HOY,trabajadorId:dual.id,fecha:HOY,offlineId:`pc-${randomUUID()}`,concepto,montoEsperado}))
      expect(pago.status,JSON.stringify(await pago.clone().json())).toBe(201)
    }
    const fin=await cierre()
    expect(fin.comisionesAuto.selladores.find((x:{trabajadorId:string})=>x.trabajadorId===dual.id)).toMatchObject({pagado:3600,pendiente:0})
    expect(fin.comisionesAuto.repartidores.find((x:{trabajadorId:string})=>x.trabajadorId===dual.id)).toMatchObject({pagado:1000,pendiente:0})
    expect((await testPrisma.pagoComisionRepartidor.findMany({where:{trabajadorId:dual.id},orderBy:{createdAt:'asc'}})).map(p=>[p.concepto,Number(p.monto)])).toEqual([['PRODUCCION',3600],['REPARTO',1000]])
    const nomina=await crearNomina(post('/api/nomina',{trabajadorId:dual.id,fechaInicio:HOY,fechaFin:HOY,tipoCalculo:'AUTO'}))
    expect(nomina.status,JSON.stringify(await nomina.clone().json())).toBe(200)
    const n=await testPrisma.nomina.findFirstOrThrow({where:{trabajadorId:dual.id}})
    expect(Number(n.totalComisiones)).toBe(4600)
    expect(Number(n.comisionPagadaCaja)).toBe(4600)
    expect(Number(n.total)).toBe(tipoPago==='MIXTO'?10000:0)
  })
})
