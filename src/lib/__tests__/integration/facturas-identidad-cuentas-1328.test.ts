// PostgreSQL real: identidad comercial, facturas históricas, cuentas separadas.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma, resetAndSeed, disconnect, createTestCliente, numeroUnico } from './setup'
import { PrismaFacturaRepository } from '@/modules/pedidos/infrastructure/repositories/PrismaFacturaRepository'
import { whereFacturaCuentas } from '@/lib/factura-cuentas-where'
import { GET as resumen } from '@/app/api/clientes/[id]/resumen-facturas/route'
import { GET as listar } from '@/app/api/facturas/route'
import { GET as buscar } from '@/app/api/facturas/buscar/route'
vi.mock('@/lib/auth-check', () => ({
  requireRole: vi.fn(async () => ({ user: { id: 'synthetic-admin', role: 'ADMIN' } })),
  requireAuth: vi.fn(async () => ({ user: { id: 'synthetic-admin', role: 'ADMIN' } })),
}))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))

let titular: string, otro: string, pinos: string, sol: string, homonimo: string
const ids: Record<string, string> = {}
async function factura(clave: string, clienteId: string, negocioPedido: string | null, negocioFactura: string | null, monto: number) {
  const pedido = await testPrisma.pedido.create({ data: {
    clienteId, negocioId: negocioPedido, estadoEntrega: 'ENTREGADO', estadoPago: 'PENDIENTE',
    total: monto, saldo: monto, totalPagado: 0, entregadoAt: new Date(),
    items: { create: [{ producto: 'PACA_AGUA', cantPedido: 1, cantEntrega: 1, precio: monto, subtotal: monto }] },
  } })
  const f = await testPrisma.factura.create({ data: {
    numero: numeroUnico('FAC'), clienteId, negocioId: negocioFactura, pedidoId: pedido.id,
    total: monto, saldo: monto, subtotal: monto, estado: 'EMITIDA',
  } })
  ids[clave] = f.id
  return pedido
}

const apiResumen = (q: string) => resumen(new NextRequest(`http://localhost/api/clientes/${titular}/resumen-facturas?${q}`), { params: Promise.resolve({ id: titular }) })
const apiListar = (q: string) => listar(new NextRequest(`http://localhost/api/facturas?${q}`))
const apiBuscar = (q: string) => buscar(new NextRequest(`http://localhost/api/facturas/buscar?q=${encodeURIComponent(q)}`))

describe('#1328 identidad y alcance por cuenta, PostgreSQL', () => {
  beforeAll(async () => {
    await resetAndSeed()
    titular = (await createTestCliente('Titular QA1328')).id
    otro = (await createTestCliente('Ajeno QA1328')).id
    pinos = (await testPrisma.negocio.create({ data: { clienteId: titular, nombre: 'Tienda Pinos', barrio: 'Centro' } })).id
    sol = (await testPrisma.negocio.create({ data: { clienteId: titular, nombre: 'Minimercado Sol', barrio: 'Norte', activo: false } })).id
    homonimo = (await testPrisma.negocio.create({ data: { clienteId: otro, nombre: 'Tienda Pinos', barrio: 'Sur' } })).id
    await factura('pinos', titular, pinos, pinos, 12500)
    await factura('legado', titular, pinos, null, 12500)
    await factura('sol', titular, sol, sol, 40000)
    await factura('personal', titular, null, null, 5000)
    await factura('conflicto', titular, pinos, sol, 7000)
    await factura('ajeno', otro, homonimo, homonimo, 9000)
  })
  afterAll(async () => { await disconnect() })

  it('conserva negocio verificado en nueva factura creada por el repositorio real', async () => {
    const c = await createTestCliente('Nuevo QA1328')
    const n = await testPrisma.negocio.create({data: {clienteId: c.id, nombre: 'Tienda nueva'}})
    const pedido = await testPrisma.pedido.create({data: {clienteId: c.id, negocioId: n.id, total: 5000, saldo: 5000}})
    await testPrisma.$transaction(tx => new PrismaFacturaRepository().create({numero:numeroUnico('FAC'),subtotal:5000,total:5000,saldo:5000,estado:'EMITIDA',montoPagado:0}, pedido.id, c.id, tx))
    expect((await testPrisma.factura.findUniqueOrThrow({where:{pedidoId:pedido.id}})).negocioId).toBe(n.id)
  })
  it('una tienda incluye sus facturas verificadas y legado, pero no la mismatched', async () => {
    const res = await apiListar(`negocioId=${pinos}`)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.map((f: {id:string})=>f.id).sort()).toEqual([ids.pinos,ids.legado].sort())
    expect(body.totales.totalFacturado).toBe(25000)
    expect(body.data.every((f:{identidadComercial:{estado:string}})=>f.identidadComercial.estado==='NEGOCIO')).toBe(true)
  })
  it('conserva filtro por factura, estado, saldo y titular además de la tienda', async () => {
    const uno = await (await apiListar(`negocioId=${pinos}&clienteId=${titular}&facturaId=${ids.pinos}&estado=EMITIDA&pendiente=true`)).json()
    expect(uno.data.map((f: {id:string}) => f.id)).toEqual([ids.pinos])
    const otroEstado = await (await apiListar(`negocioId=${pinos}&estado=PAGADA`)).json()
    expect(otroEstado.data).toEqual([])
    const fueraFecha = await (await apiListar(`negocioId=${pinos}&desde=2020-01-01&hasta=2020-01-02`)).json()
    expect(fueraFecha.data).toEqual([])
    expect((await apiListar(`negocioId=${pinos}&clienteId=${otro}`)).status).toBe(404)
  })
  it('búsqueda por nombre entrega las tiendas homónimas por separado, sin las otras cuentas del titular', async () => {
    const res=await apiBuscar('Tienda Pinos')
    expect(res.status).toBe(200)
    const body=await res.json()
    expect(body.negocios.map((n:{id:string})=>n.id).sort()).toEqual([pinos,homonimo].sort())
    expect(body.facturas.map((f:{id:string})=>f.id).sort()).toEqual([ids.pinos,ids.legado,ids.ajeno].sort())
  })
  it('seleccionar dos negocios excluye personal, conflictos y otros titulares; sumar exigible en pantalla', async () => {
    const res=await apiResumen(`alcance=seleccion&negocioId=${pinos}&negocioId=${sol}&personal=false`)
    expect(res.status).toBe(200)
    const body=await res.json()
    expect(body.facturas.map((f:{id:string})=>f.id).sort()).toEqual([ids.pinos,ids.legado,ids.sol].sort())
    expect(body.totales.saldo).toBe(65000)
    expect(body.cuentas.personal.debe).toBe(5000)
    expect(body.cuentas.revisar.debe).toBe(7000)
  })
  it('solo personal o personal y una tienda, sin cruzar facturas', async () => {
    const solo=await (await apiResumen('alcance=seleccion&personal=true')).json()
    expect(solo.facturas.map((f:{id:string})=>f.id)).toEqual([ids.personal])
    expect(solo.totales.saldo).toBe(5000)
    const mixto=await (await apiResumen(`alcance=seleccion&negocioId=${pinos}&personal=true`)).json()
    expect(mixto.totales.saldo).toBe(30000)
  })
  it('rechaza negocio ajeno y selector vacío, sin mutar filas',async()=>{
    expect((await apiResumen(`alcance=seleccion&negocioId=${homonimo}`)).status).toBe(400)
    expect((await apiResumen('alcance=seleccion')).status).toBe(400)
    const filas=await testPrisma.factura.findMany({where:whereFacturaCuentas(titular,{tipo:'TODAS'})})
    expect(filas).toHaveLength(5)
    expect(filas.reduce((s,f)=>s+Number(f.saldo),0)).toBe(77000)
  })
})
