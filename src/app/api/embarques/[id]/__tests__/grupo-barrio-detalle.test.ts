import { describe, expect, it, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import type { PedidoResumen } from '@/app/(app)/embarques/[id]/types'

const mocks = vi.hoisted(() => ({
  embarque: vi.fn(), miRuta: vi.fn(), config: vi.fn(), negocios: vi.fn(), barrios: vi.fn(),
  deudas: vi.fn().mockResolvedValue([]), trabajadores: vi.fn().mockResolvedValue([]), rutas: vi.fn().mockResolvedValue([]),
  role: 'ADMIN',
}))
vi.mock('@/lib/prisma', () => ({ prisma: {
  embarque: { findUnique: mocks.embarque, findFirst: mocks.miRuta }, config: { findUnique: mocks.config }, negocio: { findMany: mocks.negocios }, barrio: { findMany: mocks.barrios },
  deudaTrabajador: { findMany: mocks.deudas }, trabajador: { findMany: mocks.trabajadores }, ruta: { findMany: mocks.rutas },
} }))
vi.mock('@/lib/auth-check', () => ({
  requireAuth: vi.fn(async()=>({user:{id:'actor',role:mocks.role}})),
  requireRole: vi.fn(async()=>({user:{id:'actor',role:mocks.role}})),
  requireOwnership: vi.fn(async()=>true),
}))
vi.mock('@/lib/embarque-casos', () => ({ cargarCasosEmbarque: vi.fn(async()=>({responsibilityCases:[],casosResueltos:[]})) }))
vi.mock('@/lib/fiados-anteriores-db', () => ({ leerAvisosCobroPendiente: vi.fn(async()=>({avisos:new Map(),fiadosPropios:new Map()})) }))
vi.mock('@/lib/embarque-pedido-enrich', () => ({ enrichPedidosWithNegocio: async (pedidos: Array<{cliente:{id:string;nombre:string};negocio?:{nombre:string}}>) =>
  pedidos.map(p=>({...p,clienteId:p.cliente.id,nombreCli:p.cliente.nombre,nombreNegocioCli:p.negocio?.nombre??null})),
}))
vi.mock('@/modules/embarques/domain/services/resumen-fisico.service', () => ({
  leerConResumenFisico: async (db: unknown, leer: (b:unknown)=>Promise<unknown>) => ({value:await leer(db),resumenes:new Map()}),
}))
vi.mock('@/app/(app)/embarques/[id]/embarque-client', () => ({ EmbarqueClient: () => null }))
vi.mock('next/navigation', () => ({ notFound:()=>{ throw new Error('Not found') } }))

const date = new Date('2026-12-28T12:00:00Z')
const cliente = { id:'c1',nombre:'Titular',apellido:'Prueba',direccion:'Calle titular',barrio:'Norte',telefono:null,linkUbicacion:null,lat:null,lng:null,barrioCanonico:{id:'n',nombre:'Norte'} }
const negocio = { id:'b1',nombre:'Tienda',direccion:'Calle negocio',barrio:'San Jose viejo',lat:null,lng:null,linkUbicacion:'https://maps.google.com/?q=9,1',barrioCanonico:null }
const pedido = (id:string, numero:number, cambios:Record<string,unknown>={}) => ({
  id,numero,fecha:date,createdAt:date,fechaEntrega:date,entregaNoAntesDe:'10:30',estado:'EN_RUTA',estadoEntrega:'EN_RUTA',estadoPago:'PENDIENTE',origen:'PEDIDO',
  cliente,negocioId:'b1',negocio,direccionEntrega:null,barrioEntrega:null,entregaLat:null,entregaLng:null,
  total:23000,totalPagado:0,saldo:23000,cPacaAguaPed:10,cPacaAguaEnt:0,items:[{producto:'PACA_AGUA',cantPedido:10,cantEntrega:0,cantRegaloPedido:0,cantRegaloEntrega:0,precio:2300,subtotal:23000}],
  ...cambios,
})
const embarque = {
  id:'e1',numero:99,numeroDia:1,numeroViajeDia:1,fecha:date,jornadaDespacho:date,despachadoAt:date,horaSalida:date,horaLlegada:null,
  estado:'EN_RUTA',baseDinero:0,dineroEntregado:0,productos:[{producto:'PACA_AGUA',cargadas:50}],trabajador:{id:'t1',nombre:'Prueba',capacidadKg:500},ruta:null,
  pedidos:[
    pedido('p1',1),
    pedido('p2',2,{direccionEntrega:'Otra dirección',barrioEntrega:'Norte',entregaLat:10,entregaLng:-73}),
    pedido('p3',3,{direccionEntrega:'Otra sin barrio'}),
  ],
}
const catalogo = [
  {id:'sj',nombre:'San José',nombreNormalizado:'san jose',aliases:[{textoNormalizado:'san jose viejo'}]},
  {id:'n',nombre:'Norte',nombreNormalizado:'norte',aliases:[]},
]
const lectura = (p: PedidoResumen[]) => p.map(x=>({
  grupoBarrio:x.grupoBarrio,direccionTexto:x.direccionTexto,barrioTexto:x.barrioTexto,linkUbicacionEfectivo:x.linkUbicacionEfectivo,
  createdAt:x.createdAt,fechaEntrega:x.fechaEntrega,entregaNoAntesDe:x.entregaNoAntesDe,
}))
beforeEach(() => {
  vi.clearAllMocks()
  mocks.role='ADMIN'
  mocks.embarque.mockResolvedValue(embarque)
  mocks.miRuta.mockResolvedValue(embarque)
  mocks.config.mockResolvedValue({valor:'false'})
  mocks.negocios.mockResolvedValue([negocio])
  mocks.barrios.mockResolvedValue(catalogo)
})

describe('Detalle inicial y GET de refresco conservan el mismo destino, barrio y antigüedad',()=>{
  it('usa alias del negocio, destino puntual prioritario, sin barrio si la nueva dirección no lo indica',async()=>{
    const {default:Page}=await import('@/app/(app)/embarques/[id]/page')
    const {GET}=await import('../route')
    const params=Promise.resolve({id:'e1'})
    const r=await Page({params})
    expect(r).not.toBeNull()
    const inicial=(r!.props as {embarque:{pedidos:PedidoResumen[]}}).embarque.pedidos
    const respuesta=await GET(new NextRequest('http://localhost/api/embarques/e1?full=true&resumenFisico=true'),{params})
    expect(respuesta.status).toBe(200)
    const actual=((await respuesta.json()).embarque.pedidos as PedidoResumen[])
    expect(lectura(actual)).toEqual(lectura(inicial))
    expect(actual.map(p=>p.grupoBarrio)).toEqual([
      {clave:'b:sj',etiqueta:'San José'}, {clave:'b:n',etiqueta:'Norte'}, {clave:'sin-barrio',etiqueta:'Sin barrio'},
    ])
    expect(actual[1].linkUbicacionEfectivo).toContain('10')
    expect(actual[2].linkUbicacionEfectivo).toBeNull()
    expect(mocks.embarque.mock.calls[0][0].include.pedidos).not.toHaveProperty('take')
    expect(mocks.embarque.mock.calls[1][0].include.pedidos).not.toHaveProperty('take')
  })
  it('no agrega metadatos de detalle territorial a lecturas no solicitadas',async()=>{
    const {GET}=await import('../route')
    const respuesta=await GET(new NextRequest('http://localhost/api/embarques/e1'),{params:Promise.resolve({id:'e1'})})
    expect(respuesta.status).toBe(200)
    expect(mocks.barrios).not.toHaveBeenCalled()
    expect((await respuesta.json()).embarque.pedidos[0]).not.toHaveProperty('grupoBarrio')
    expect(mocks.embarque.mock.calls[0][0].include.pedidos.take).toBe(50)
  })
  it.each([
    ['ADMIN',true,true],['ASISTENTE',true,true],['CONTADOR',true,false],
  ])('conserva permisos de agrupación y auditoría de venta para %s',async(role,territorio,auditoria)=>{
    mocks.role=role as string
    const {GET}=await import('../route')
    const respuesta=await GET(new NextRequest('http://localhost/api/embarques/e1?full=true'),{params:Promise.resolve({id:'e1'})})
    expect(respuesta.status).toBe(200)
    const select=mocks.embarque.mock.calls[0][0].include.pedidos.select
    expect(!!select.createdAt).toBe(territorio)
    expect(!!select.cliente.select.barrioCanonico).toBe(territorio)
    expect(!!select.createdBy).toBe(auditoria)
    expect(!!select.occurredAt).toBe(auditoria)
    expect(!!select.capturedAt).toBe(auditoria)
    expect(!!select.pagos).toBe(auditoria)
    expect(!!mocks.barrios.mock.calls.length).toBe(territorio)
  })


  it('repartidor usa su proyección territorial mínima, no el detalle administrativo',async()=>{
    mocks.role='REPARTIDOR'
    const {GET}=await import('../route')
    const respuesta=await GET(new NextRequest('http://localhost/api/embarques/e1?full=true'),{params:Promise.resolve({id:'e1'})})
    expect(respuesta.status).toBe(200)
    expect(respuesta.headers.get('Cache-Control')).toBe('private, no-store')
    expect(mocks.miRuta).toHaveBeenCalledWith(expect.objectContaining({where:{id:'e1',trabajador:{userId:'actor',activo:true}}}))
    expect(mocks.embarque).not.toHaveBeenCalled()
    expect(mocks.barrios).not.toHaveBeenCalled()
    const seleccion=mocks.miRuta.mock.calls[0][0].select.pedidos.select
    for(const campo of ['createdAt','createdBy','occurredAt','capturedAt','pagos'])expect(seleccion).not.toHaveProperty(campo)
    expect(seleccion.cliente.select).not.toHaveProperty('barrioCanonico')
    const body=await respuesta.json()
    expect(body.embarque.pedidos.map((p:{id:string})=>p.id)).toEqual(['p1','p2','p3'])
    expect(body.embarque.pedidos[0]).toMatchObject({direccionTexto:'Calle negocio',entregaNoAntesDe:'10:30'})
    for(const p of body.embarque.pedidos) {
      expect(p).not.toHaveProperty('grupoBarrio')
      expect(p).not.toHaveProperty('pagos')
      expect(p).not.toHaveProperty('createdBy')
    }
    mocks.miRuta.mockResolvedValueOnce(null)
    const ajeno=await GET(new NextRequest('http://localhost/api/embarques/e2?full=true'),{params:Promise.resolve({id:'e2'})})
    expect(ajeno.status).toBe(403)
  })
})
