// @tests #1057 (F3 de #1060) — permiso «puede modificar precios» contra PostgreSQL real y rutas reales
import { randomUUID } from 'node:crypto'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { testPrisma as db, resetAndSeed, disconnect } from './setup'

const auth = vi.hoisted(() => ({ user: { id: '', role: 'ADMIN' } }))
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => ({ ...auth, expires: '2099-01-01T00:00:00Z' })) }))
vi.mock('next/cache', () => ({ unstable_cache: <A extends unknown[], R>(fn: (...a: A) => R) => fn, revalidateTag: vi.fn() }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/push', () => ({ sendPushToUser: vi.fn().mockResolvedValue(undefined) }))

import { POST as crear } from '@/app/api/pedidos/route'
import { PUT as editar } from '@/app/api/pedidos/[id]/route'
import { GET as historialCorrecciones } from '@/app/api/pedidos/[id]/correcciones-precio/route'
import { correccionHistoricaExacta } from '@/app/(app)/embarques/[id]/cerrar/cerrar-client/precio-inline'
import { POST as corregirPrecio } from '@/app/api/pedidos/[id]/corregir-precio/route'
import { PUT as editarUsuario } from '@/app/api/users/[id]/route'

const req = (path: string, body: unknown, method = 'POST') =>
  new NextRequest(`http://localhost/api/${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const como = (u: { id: string; role: string }) => { auth.user.id = u.id; auth.user.role = u.role }
const mensaje = (j: { error?: unknown }) => (typeof j.error === 'string' ? j.error : String((j.error as { message?: string } | undefined)?.message ?? ''))

describe('#1057 · permiso para modificar precios (rutas reales)', () => {
  let admin: { id: string; role: string }, asistente: { id: string; role: string }, clienteId: string

  async function pedidoDe(usuario: { id: string; role: string }, items: object[]) {
    como(usuario)
    return crear(req('pedidos', { clienteId, canal: 'PUNTO', items, offlineId: randomUUID() }))
  }

  beforeAll(async () => {
    await resetAndSeed()
    const a = await db.user.findUniqueOrThrow({ where: { username: 'admin' } })
    const s = await db.user.findUniqueOrThrow({ where: { username: 'asistente' } })
    expect(a.puedeModificarPrecios).toBe(true) // titular inicial de los datos de prueba
    expect(s.puedeModificarPrecios).toBe(false)
    admin = { id: a.id, role: 'ADMIN' }
    asistente = { id: s.id, role: 'ASISTENTE' }
    clienteId = (await db.cliente.create({ data: { nombre: 'Prueba permiso precios', telefono: randomUUID() } })).id
  })
  afterAll(disconnect)

  describe('crear un pedido con precio a mano', () => {
    it('quien NO tiene el permiso recibe 403 y no se crea nada', async () => {
      const antes = await db.pedido.count()
      const res = await pedidoDe(asistente, [{ producto: 'PACA_AGUA', cantidad: 5, precioManual: 2000 }])
      expect(res.status).toBe(403)
      expect(JSON.stringify(await res.json())).toContain('PRECIO_SIN_PERMISO')
      expect(await db.pedido.count()).toBe(antes)
    })

    it('quien tiene el permiso lo guarda como precio a mano', async () => {
      const res = await pedidoDe(admin, [{ producto: 'PACA_AGUA', cantidad: 5, precioManual: 2000 }])
      expect(res.status).toBe(201)
      const { pedido } = await res.json() as { pedido: { id: string } }
      const item = await db.pedidoItem.findFirstOrThrow({ where: { pedidoId: pedido.id } })
      expect({ origen: item.precioOrigen, precio: Number(item.precio) }).toEqual({ origen: 'manual', precio: 2000 })
    })

    it('el precio a mano de quien tiene el permiso queda MARCADO como autorizado (con su autor y fecha)', async () => {
      const res = await pedidoDe(admin, [{ producto: 'PACA_AGUA', cantidad: 5, precioManual: 2050 }])
      const { pedido } = await res.json() as { pedido: { id: string } }
      const item = await db.pedidoItem.findFirstOrThrow({ where: { pedidoId: pedido.id } })
      expect(item.autorizadoPorAdmin).toBe(true)
      expect(item.autorizadoPorId).toBe(admin.id)
      expect(item.autorizadoEn).not.toBeNull()
    })

    it('sin precio a mano, el asistente crea pedidos como siempre (precio de la tabla)', async () => {
      const res = await pedidoDe(asistente, [{ producto: 'PACA_AGUA', cantidad: 5 }])
      expect(res.status).toBe(201)
    })
  })

  describe('editar un pedido existente', () => {
    it('reenviar el MISMO precio a mano que ya tiene no exige permiso; uno distinto sí', async () => {
      const creado = await pedidoDe(admin, [{ producto: 'PACA_AGUA', cantidad: 5, precioManual: 2100 }])
      const { pedido } = await creado.json() as { pedido: { id: string } }

      como(asistente)
      const igual = await editar(req(`pedidos/${pedido.id}`, { items: [{ producto: 'PACA_AGUA', cantidad: 6, precioManual: 2100 }] }, 'PUT'), ctx(pedido.id))
      expect(igual.status).toBe(200)

      const distinto = await editar(req(`pedidos/${pedido.id}`, { items: [{ producto: 'PACA_AGUA', cantidad: 6, precioManual: 1500 }] }, 'PUT'), ctx(pedido.id))
      expect(distinto.status).toBe(403)
      const fila = await db.pedidoItem.findFirstOrThrow({ where: { pedidoId: pedido.id } })
      expect(Number(fila.precio)).toBe(2100)
    })

    it('quien tiene el permiso cambia el precio a mano de una línea y esa línea queda autorizada por él', async () => {
      const creado = await pedidoDe(admin, [{ producto: 'PACA_AGUA', cantidad: 5, precioManual: 2200 }])
      const { pedido } = await creado.json() as { pedido: { id: string } }
      como(admin)
      const r = await editar(req(`pedidos/${pedido.id}`, { items: [{ producto: 'PACA_AGUA', cantidad: 5, precioManual: 2300 }] }, 'PUT'), ctx(pedido.id))
      expect(r.status).toBe(200)
      const fila = await db.pedidoItem.findFirstOrThrow({ where: { pedidoId: pedido.id } })
      expect({ precio: Number(fila.precio), autorizado: fila.autorizadoPorAdmin, por: fila.autorizadoPorId }).toEqual({ precio: 2300, autorizado: true, por: admin.id })
    })
  })

  it('exige ADMIN con permiso vigente para cruzar el mínimo en alta y edición', async () => {
    const agua = await db.producto.findUniqueOrThrow({ where: { codigo: 'PACA_AGUA' } })
    const tramos = await db.precioVolumen.findMany({
      where: { productoId: agua.id, activo: true },
      select: { id: true, precioMinimo: true },
    })
    expect(tramos.length).toBeGreaterThan(0)
    await db.precioVolumen.updateMany({ where: { id: { in: tramos.map(t => t.id) } }, data: { precioMinimo: 2500 } })
    const linea = (precioManual: number) => ({ producto: 'PACA_AGUA', cantidad: 5, precioManual })
    try {
      const alta = await pedidoDe(admin, [linea(2300)])
      expect(alta.status).toBe(201)
      const { pedido } = await alta.json() as { pedido: { id: string } }
      const cambio = await editar(req(`pedidos/${pedido.id}`, { items: [linea(2250)] }, 'PUT'), ctx(pedido.id))
      expect(cambio.status).toBe(200)
      const fila = await db.pedidoItem.findFirstOrThrow({ where: { pedidoId: pedido.id } })
      expect({ precio: Number(fila.precio), autorizado: fila.autorizadoPorAdmin, por: fila.autorizadoPorId })
        .toEqual({ precio: 2250, autorizado: true, por: admin.id })

      // Con permiso ordinario se puede escribir, pero no cruzar el umbral sin rol ADMIN.
      await db.user.update({ where: { id: asistente.id }, data: { puedeModificarPrecios: true } })
      const sinRol = await pedidoDe(asistente, [linea(2300)])
      expect(sinRol.status).toBe(422)
      expect(JSON.stringify(await sinRol.json())).toContain('PRECIO_BAJO_MINIMO')

      await db.user.update({ where: { id: admin.id }, data: { puedeModificarPrecios: false } })
      const revocado = await pedidoDe(admin, [linea(2300)])
      expect(revocado.status).toBe(403)
    } finally {
      await db.user.update({ where: { id: admin.id }, data: { puedeModificarPrecios: true } })
      await db.user.update({ where: { id: asistente.id }, data: { puedeModificarPrecios: false } })
      await Promise.all(tramos.map(t => db.precioVolumen.update({ where: { id: t.id }, data: { precioMinimo: t.precioMinimo } })))
    }
  })

  describe('corregir el precio de una línea', () => {
    it('exige el rol ADMIN Y el permiso, y revocarlo surte efecto en la siguiente petición', async () => {
      const creado = await pedidoDe(admin, [{ producto: 'PACA_AGUA', cantidad: 4 }])
      const { pedido } = await creado.json() as { pedido: { id: string } }
      const cuerpo = (precio: number) => ({ producto: 'PACA_AGUA', precioNuevo: precio, motivo: 'Corrección acordada con el cliente' })

      como(admin)
      expect((await corregirPrecio(req(`pedidos/${pedido.id}/corregir-precio`, cuerpo(2600)), ctx(pedido.id))).status).toBeLessThan(300)

      await db.user.update({ where: { id: admin.id }, data: { puedeModificarPrecios: false } })
      const sinPermiso = await corregirPrecio(req(`pedidos/${pedido.id}/corregir-precio`, cuerpo(2500)), ctx(pedido.id))
      expect(sinPermiso.status).toBe(403)
      expect(JSON.stringify(await sinPermiso.json())).toContain('PRECIO_SIN_PERMISO')
      await db.user.update({ where: { id: admin.id }, data: { puedeModificarPrecios: true } })
    })
  })

  it('#1332: permiso revocado antes/después de guardar; solo acredita el historial exacto, no aplica otro cambio',async()=>{
    const trabajador=await db.trabajador.findFirstOrThrow({where:{rol:'REPARTIDOR'}})
    const viaje=await db.embarque.create({data:{trabajadorId:trabajador.id,estado:'EN_RUTA'}})
    const p=await db.pedido.create({data:{clienteId,embarqueId:viaje.id,canal:'DOMICILIO',origen:'PEDIDO',estado:'EN_RUTA',estadoEntrega:'EN_RUTA',estadoPago:'PENDIENTE',cPacaAguaPed:5,precioPacaAgua:2500,total:12500,totalPagado:0,saldo:12500,items:{create:[{producto:'PACA_AGUA',cantPedido:5,cantEntrega:0,precio:2500,subtotal:12500}]}}})
    const cmd={producto:'PACA_AGUA',precioNuevo:2300,motivo:'acuerdo de precio',offlineId:randomUUID(),esperado:{embarqueId:viaje.id,precio:2500,cantidad:5,total:12500,totalPagado:0}}
    const registro={ownerId:admin.id,offlineId:cmd.offlineId,body:JSON.stringify(cmd)}
    const enviar=()=>corregirPrecio(new NextRequest('http://localhost/api/pedidos/'+p.id+'/corregir-precio',{method:'POST',headers:{'X-Bambu-Owner-Id':admin.id},body:JSON.stringify(cmd)}),ctx(p.id))
    const historia=async()=> (await (await historialCorrecciones(new NextRequest('http://localhost/api/pedidos/'+p.id+'/correcciones-precio'),ctx(p.id))).json()).correcciones
    como(admin)
    try {
      await db.user.update({where:{id:admin.id},data:{puedeModificarPrecios:false}})
      expect((await enviar()).status).toBe(403)
      expect(correccionHistoricaExacta(registro,p.id,await historia())).toBe(false)
      expect(await db.pedidoCorreccionPrecio.count({where:{pedidoId:p.id}})).toBe(0)
      await db.user.update({where:{id:admin.id},data:{puedeModificarPrecios:true}})
      expect((await enviar()).status).toBe(201) // respuesta perdida por el operador
      await db.user.update({where:{id:admin.id},data:{puedeModificarPrecios:false}})
      expect((await enviar()).status).toBe(403)
      expect(correccionHistoricaExacta(registro,p.id,await historia())).toBe(true)
      como(asistente)
      expect((await enviar()).status).toBe(403)
      expect(correccionHistoricaExacta({...registro,ownerId:asistente.id},p.id,await historia())).toBe(false)
      expect(await db.pedidoCorreccionPrecio.count({where:{pedidoId:p.id}})).toBe(1)
      expect(Number((await db.pedido.findUniqueOrThrow({where:{id:p.id}})).total)).toBe(11500)
    }finally{await db.user.update({where:{id:admin.id},data:{puedeModificarPrecios:true}});como(admin)}
  })

  describe('quién puede dar o quitar el permiso', () => {
    let b: { id: string; role: string }, c: { id: string; role: string }, repartidor: string
    const cambiar = (actor: { id: string; role: string }, objetivo: string, body: object) => {
      como(actor)
      return editarUsuario(req(`users/${objetivo}`, body, 'PUT'), ctx(objetivo))
    }
    beforeAll(async () => {
      const crearAdmin = async (username: string) => db.user.create({ data: { username, password: 'x', rol: 'ADMIN', nombre: username, apellido: '', activo: true } })
      b = { id: (await crearAdmin(`b-${randomUUID().slice(0, 6)}`)).id, role: 'ADMIN' }
      c = { id: (await crearAdmin(`c-${randomUUID().slice(0, 6)}`)).id, role: 'ADMIN' }
      repartidor = (await db.user.findUniqueOrThrow({ where: { username: 'repartidor' } })).id
    })

    it('quien no es titular no puede dar el permiso (ni siquiera a sí mismo)', async () => {
      expect((await cambiar(b, c.id, { puedeModificarPrecios: true })).status).toBe(403)
      expect((await cambiar(b, b.id, { puedeModificarPrecios: true })).status).toBe(403)
      expect((await db.user.findUniqueOrThrow({ where: { id: b.id } })).puedeModificarPrecios).toBe(false)
    })

    it('solo un Admin o un Asistente puede recibirlo', async () => {
      const r = await cambiar(admin, repartidor, { puedeModificarPrecios: true })
      expect(r.status).toBe(409)
    })

    it('un titular lo da a otra persona y esa persona ya puede darlo', async () => {
      expect((await cambiar(admin, b.id, { puedeModificarPrecios: true })).status).toBe(200)
      expect((await cambiar(b, c.id, { puedeModificarPrecios: true })).status).toBe(200)
    })

    it('no se puede dejar al sistema sin titular: ni quitando el permiso ni desactivando al último', async () => {
      // quedan admin, b y c: se quita a b y c; luego el último no se puede quitar ni desactivar
      expect((await cambiar(admin, b.id, { puedeModificarPrecios: false })).status).toBe(200)
      expect((await cambiar(admin, c.id, { puedeModificarPrecios: false })).status).toBe(200)
      const quitar = await cambiar(admin, admin.id, { puedeModificarPrecios: false })
      expect(quitar.status).toBe(409)
      expect(mensaje(await quitar.json())).toMatch(/última persona/i)
      const desactivar = await cambiar(admin, admin.id, { activo: false })
      expect(desactivar.status).toBe(409)
      expect((await db.user.findUniqueOrThrow({ where: { id: admin.id } })).puedeModificarPrecios).toBe(true)
    })
  })
})
