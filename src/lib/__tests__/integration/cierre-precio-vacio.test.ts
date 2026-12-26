// @tests #487 — un precio vacío o 0 NO es una corrección de precio en el cierre.
//
// La pantalla y la ruta convierten un campo vacío en `0`; el servidor lo guardaba como precio del
// pedido (`?? original` no se activa con 0) y dejaba el ítem, la columna legacy y la comisión en $0.
// Postgres real, caso de uso real (`CerrarEmbarqueUseCase`), COMPLETO y PARCIAL.
// Datos 100% sintéticos.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: () => {},
  revalidatePath: () => {},
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(async () => {}) }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn(async () => ({})) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn(async () => {}) }))

import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'
import { SolicitarCorreccionPrecioUseCase } from '@/modules/pedidos/application/use-cases/CorreccionPrecioUseCases'
import { calcularEstadoPago } from '@/modules/pedidos/domain/services/pagos-calculator.service'

const CANT = 10
const PRECIO = 1_000
const TOTAL = CANT * PRECIO // 10.000

let adminId: string
let clienteId: string

function casoDeUso(role: 'ADMIN' | 'ASISTENTE' = 'ADMIN') {
  return new CerrarEmbarqueUseCase(
    new PrismaEmbarqueRepository(),
    new PrismaGastoEmbarqueRepository(),
    new PrismaEmbarqueProductoRepository(),
    new PrismaTransactionManager(),
    adminId,
    role,
  )
}

const CEROS = { cPacaAguaEnt: 0, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 }
const PRECIOS_VACIOS = { pacaAgua: 0, pacaHielo: 0, botellonFab: 0, botellonDom: 0, bolsaAgua: 0, bolsaHielo: 0 }

async function crearEmbarque() {
  const trabajador = await testPrisma.trabajador.create({
    data: { nombre: `Precio ${Math.random().toString(36).slice(2, 8)}`, rol: 'REPARTIDOR', usaMoto: true },
  })
  const embarque = await testPrisma.embarque.create({
    data: { trabajadorId: trabajador.id, fecha: new Date(), estado: 'EN_RUTA', baseDinero: 0 },
  })
  await testPrisma.embarqueProducto.create({ data: { embarqueId: embarque.id, producto: 'PACA_AGUA', cargadas: CANT } })
  return embarque
}

/** Pedido de 10 pacas a $1.000 EN_RUTA con `pagado` ya cobrado (con su Pago y su Factura). */
async function crearPedido(embarqueId: string, pagado = 0) {
  const pedido = await testPrisma.pedido.create({
    data: {
      clienteId,
      canal: 'DOMICILIO',
      origen: 'PEDIDO',
      total: TOTAL,
      totalPagado: pagado,
      saldo: TOTAL - pagado,
      estadoEntrega: 'EN_RUTA',
      estado: 'EN_RUTA',
      estadoPago: calcularEstadoPago(TOTAL, pagado, 'EN_RUTA'),
      embarqueId,
      cPacaAguaPed: CANT,
      precioPacaAgua: PRECIO,
      items: { create: [{ producto: 'PACA_AGUA', cantPedido: CANT, cantEntrega: 0, precio: PRECIO, subtotal: TOTAL }] },
    },
  })
  if (pagado > 0) {
    await testPrisma.pago.create({ data: { pedidoId: pedido.id, metodo: 'EFECTIVO', monto: pagado, confirmacion: 'CONFIRMADO' } })
  }
  await testPrisma.factura.create({
    data: {
      numero: `FAC-${Math.random().toString(36).slice(2, 9)}`,
      clienteId, pedidoId: pedido.id, subtotal: TOTAL, total: TOTAL, saldo: TOTAL - pagado, montoPagado: pagado,
      estado: pagado >= TOTAL ? 'PAGADA' : pagado > 0 ? 'PARCIAL' : 'EMITIDA',
    },
  })
  return pedido
}

type Opciones = {
  entregado?: 'COMPLETO' | 'PARCIAL'
  entrega?: number
  precio?: number | null
  preciosReales?: Record<string, number>
  pagos?: Array<{ metodo: string; monto: number }>
  dryRun?: boolean
  revisionConciliacion?: string
  role?: 'ADMIN' | 'ASISTENTE'
}

function cerrar(embarqueId: string, pedidoId: string, o: Opciones = {}) {
  const entrega = o.entrega ?? CANT
  const pagoTotal = (o.pagos ?? []).reduce((s, p) => s + p.monto, 0)
  return casoDeUso(o.role).execute({
    id: embarqueId,
    pedidos: [{
      pedidoId,
      entregado: o.entregado ?? 'COMPLETO',
      productosEntregados: { ...CEROS, cPacaAguaEnt: entrega },
      pagos: o.pagos ?? [],
      preciosReales: o.preciosReales ?? (o.precio ? { ...PRECIOS_VACIOS, pacaAgua: o.precio } : undefined),
    }],
    gastos: [],
    dineroEntregado: pagoTotal,
    dryRun: o.dryRun,
    revisionConciliacion:o.revisionConciliacion,
  })
}

async function estado(pedidoId: string) {
  const [p, item, factura, hist] = await Promise.all([
    testPrisma.pedido.findUniqueOrThrow({ where: { id: pedidoId } }),
    testPrisma.pedidoItem.findFirstOrThrow({ where: { pedidoId, producto: 'PACA_AGUA' } }),
    testPrisma.factura.findUniqueOrThrow({ where: { pedidoId } }),
    testPrisma.historial.findMany({ where: { registroId: pedidoId, accion: 'PRECIO_CIERRE' } }),
  ])
  return { p, item, factura, hist }
}

describe('#487 — precio vacío/0 no sobrescribe el precio del pedido en el cierre', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    const c = await testPrisma.cliente.create({
      data: { nombre: 'Precio Cli', telefono: `3${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`, direccion: 'Calle 1', activo: true },
    })
    clienteId = c.id
  })
  afterAll(async () => { await disconnect() })

  it('COMPLETO con todos los precios en 0: conserva el precio del pedido y la comisión se calcula con él', async () => {
    const emb = await crearEmbarque()
    const ped = await crearPedido(emb.id)
    const r = await cerrar(emb.id, ped.id, { preciosReales: { ...PRECIOS_VACIOS } })

    const { p, item, hist } = await estado(ped.id)
    expect(Number(p.precioPacaAgua)).toBe(PRECIO)
    expect(Number(item.precio)).toBe(PRECIO)
    expect(Number(p.total)).toBe(TOTAL)
    expect(hist).toHaveLength(0)
    expect(r.totalVentas).toBe(TOTAL)
  })

  it('PARCIAL con todos los precios en 0: conserva el precio del pedido y la comisión usa el precio real', async () => {
    const emb = await crearEmbarque()
    const ped = await crearPedido(emb.id)
    const r = await cerrar(emb.id, ped.id, { entregado: 'PARCIAL', entrega: 6, preciosReales: { ...PRECIOS_VACIOS } })

    const { p, item, hist } = await estado(ped.id)
    expect(Number(p.precioPacaAgua)).toBe(PRECIO)
    expect(Number(item.precio)).toBe(PRECIO)
    expect(Number(p.total)).toBe(TOTAL)
    expect(hist).toHaveLength(0)
    expect(r.totalVentas).toBe(6 * PRECIO)
  })

  it('un precio negativo o inválido tampoco corrige', async () => {
    const emb = await crearEmbarque()
    const ped = await crearPedido(emb.id)
    await cerrar(emb.id, ped.id, { preciosReales: { ...PRECIOS_VACIOS, pacaAgua: -500 } })

    const { p, item } = await estado(ped.id)
    expect(Number(p.precioPacaAgua)).toBe(PRECIO)
    expect(Number(item.precio)).toBe(PRECIO)
  })

  it('#1057: un precio real distinto TAMPOCO se guarda: el cierre es de solo lectura y usa el precio del pedido', async () => {
    const emb = await crearEmbarque()
    const ped = await crearPedido(emb.id)
    await cerrar(emb.id, ped.id, { precio: 1_100 })

    const { p, item, hist } = await estado(ped.id)
    expect(Number(p.precioPacaAgua)).toBe(1_000)
    expect(Number(item.precio)).toBe(1_000)
    expect(hist).toHaveLength(0) // ya no hay PRECIO_CIERRE: no hay cambio de precio en el cierre
  })
})

describe('#1332 C1 corrección independiente y conciliación',()=>{
 beforeAll(async()=>{await resetAndSeed();adminId=(await getAdminUser()).id;clienteId=(await testPrisma.cliente.findFirstOrThrow({where:{activo:true,id:{not:'CONSUMIDOR_FINAL'}}})).id})
 afterAll(disconnect)
 it('precio corregido luego del preview invalida revisión previa, nuevo cierre no sobrescribe precio ni duplica pagos',async()=>{
  const emb=await crearEmbarque(); const ped=await crearPedido(emb.id,2000)
  const pago=await testPrisma.pago.findFirstOrThrow({where:{pedidoId:ped.id}})
  await testPrisma.pago.update({where:{id:pago.id},data:{metodo:'NEQUI',confirmacion:'REPORTADO'}})
  const o={pagos:[{metodo:'EFECTIVO',monto:7000}]}
  const previo=await cerrar(emb.id,ped.id,{...o,dryRun:true})
  const cmd={pedidoId:ped.id,producto:'PACA_AGUA',precioNuevo:900,motivo:'precio acordado',actorRol:'ADMIN',actorId:adminId,offlineId:'c1-qa-revision',esperado:{embarqueId:emb.id,precio:1000,cantidad:10,total:10000,totalPagado:2000}}
  const corregir=new SolicitarCorreccionPrecioUseCase()
  expect((await corregir.execute(cmd)).estado).toBe('APLICADA')
  await expect(cerrar(emb.id,ped.id,{...o,revisionConciliacion:previo.revisionConciliacion})).rejects.toThrow(/PREVIEW_CIERRE_OBSOLETO/)
  expect(await testPrisma.pago.count({where:{pedidoId:ped.id}})).toBe(1)
  expect((await testPrisma.embarque.findUniqueOrThrow({where:{id:emb.id}})).estado).toBe('EN_RUTA')
  const nuevo=await cerrar(emb.id,ped.id,{...o,dryRun:true})
  expect(nuevo.revisionConciliacion).not.toBe(previo.revisionConciliacion)
  await cerrar(emb.id,ped.id,{...o,revisionConciliacion:nuevo.revisionConciliacion})
  expect((await corregir.execute(cmd)).deduped).toBe(true)
  const {p,item,factura}=await estado(ped.id)
  expect([Number(p.total),Number(p.totalPagado),Number(p.saldo),Number(item.precio),Number(factura.total)]).toEqual([9000,9000,0,900,9000])
  expect(await testPrisma.pago.count({where:{pedidoId:ped.id}})).toBe(2)
  expect(await testPrisma.pago.findUniqueOrThrow({where:{id:pago.id}})).toMatchObject({metodo:'NEQUI',confirmacion:'REPORTADO'})
 })
 it('cierre que obtiene primero los candados bloquea la corrección en vuelo y esta no cambia un embarque cerrado',async()=>{
  const emb=await crearEmbarque();const ped=await crearPedido(emb.id)
  let reached!:()=>void,release!:()=>void
  const atUpdate=new Promise<void>(resolve=>{reached=resolve})
  const gate=new Promise<void>(resolve=>{release=resolve})
  class ControlledRepo extends PrismaEmbarqueRepository{
    override async update(...args:Parameters<PrismaEmbarqueRepository['update']>){reached();await gate;return super.update(...args)}
  }
  const uc=new CerrarEmbarqueUseCase(new ControlledRepo(),new PrismaGastoEmbarqueRepository(),new PrismaEmbarqueProductoRepository(),new PrismaTransactionManager(),adminId,'ADMIN')
  const input={id:emb.id,pedidos:[{pedidoId:ped.id,entregado:'COMPLETO' as const,productosEntregados:{...CEROS,cPacaAguaEnt:10},pagos:[{metodo:'EFECTIVO',monto:10000}]}],dineroEntregado:10000}
  const cierre=uc.execute(input)
  await Promise.race([atUpdate,cierre.then(()=>{throw Error('No alcanzó el punto concurrente')})])
  let termino=false
  const corregir=new SolicitarCorreccionPrecioUseCase().execute({pedidoId:ped.id,producto:'PACA_AGUA',precioNuevo:900,motivo:'precio tardío',actorId:adminId,actorRol:'ADMIN',offlineId:'qa-c1-tardio',esperado:{embarqueId:emb.id,precio:1000,cantidad:10,total:10000,totalPagado:0}})
    .then(()=>{termino=true;return 'APLICADA'},e=>{termino=true;return String(e)})
  await new Promise(resolve=>setTimeout(resolve,350))
  const antes=termino
  release()
  const [cerrado,res]=await Promise.all([cierre,corregir])
  expect(antes).toBe(false)
  expect(res).toContain('CORRECCION_OBSOLETA')
  expect(cerrado.caja.sobranteFaltante).toBe(0)
  expect(await testPrisma.pedidoCorreccionPrecio.count({where:{pedidoId:ped.id}})).toBe(0)
  expect(Number((await testPrisma.pedido.findUniqueOrThrow({where:{id:ped.id}})).total)).toBe(10000)
  expect(await testPrisma.pago.count({where:{pedidoId:ped.id}})).toBe(1)
 })

})
