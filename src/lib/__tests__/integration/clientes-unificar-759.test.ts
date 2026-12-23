// Legado sintético creado ANTES de activar la protección, en una base aislada.
import { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { unificarClientesAdmin, finalizarTelefonoUnicoAdmin, type ManifestoUnificacion } from '@/lib/clientes-unificar-admin'
import { clienteIdDeLectura, exigirClienteNoUnificado, clienteDeClaveAnterior } from '@/lib/clientes-unificacion'
import { prepararBase759, urlBase759 } from './clientes-759-db'
const db = new PrismaClient({ datasources: { db: { url: urlBase759('unificacion') } } })
vi.mock('@/lib/prisma', () => ({ get prisma() { return db } }))
vi.mock('@/lib/auth-check', () => ({ requireRole: async () => ({ user: { id: 'sintetico759-admin', role: 'ADMIN' } }) }))
vi.mock('@/lib/realtime', () => ({ publishRealtimeEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/notifications/notify-event', () => ({ notifyEvent: vi.fn().mockResolvedValue(undefined) }))
function manifiesto(n: number): ManifestoUnificacion {
  return { operacionId: randomUUID(), autorId: 'sintetico759-admin', motivo: 'Unificación de prueba con evidencia sintética',
    pares: [{ origenId: `sintetico759-${n}-a`, destinoId: `sintetico759-${n}-b`, conservarDestino: [] }] }
}
async function aprobado(n: number) {
  const m = manifiesto(n)
  const [r] = await unificarClientesAdmin(db, m)
  m.pares[0].huella = r.huella ?? undefined
  return m
}
beforeAll(async () => {
  await prepararBase759('unificacion', async legacy => {
    await legacy.user.createMany({ data: [
      { id: 'sintetico759-admin', username: 'sintetico759-admin', password: 'NO-LOGIN', rol: 'ADMIN' },
      { id: 'sintetico759-aux', username: 'sintetico759-aux', password: 'NO-LOGIN', rol: 'ASISTENTE' },
    ] })
    for (let i = 1; i <= 8; i++) for (const lado of ['a', 'b']) {
      await legacy.cliente.create({ data: { id: `sintetico759-${i}-${lado}`, nombre: `Cliente sintético ${i} ${lado}`,
        telefono: lado === 'a' ? `30075990${String(i).padStart(2, '0')}` : `5730075990${String(i).padStart(2, '0')}`,
        offlineId: `sintetico759-key-${i}-${lado}`, direccion: 'Dirección sintética', barrio: 'Barrio sintético' } })
    }
  })
}, 90000)

afterAll(() => db.$disconnect())
describe('#759 unificación administrativa', () => {
  it('simular no escribe perfiles, equivalencias ni hechos financieros', async () => {
    const m = manifiesto(1)
    const antes = await db.cliente.findMany({ where: { id: { in: [m.pares[0].origenId, m.pares[0].destinoId] } } })
    const [r] = await unificarClientesAdmin(db, m)
    expect(r.estado).toBe('SIMULADO')
    expect(r.huella).toMatch(/^[a-f0-9]{64}$/)
    expect(await db.clienteUnificacion.count()).toBe(0)
    expect(await db.cliente.findMany({ where: { id: { in: antes.map(c => c.id) } } })).toEqual(antes)
  })
  it('conserva pedidos parciales, factura, pagos, crédito y las claves antiguas', async () => {
    const m = manifiesto(1), { origenId, destinoId } = m.pares[0]
    await db.cliente.update({ where: { id: origenId }, data: { saldoFavor: '1250.25' } })
    await db.cliente.update({ where: { id: destinoId }, data: { saldoFavor: '249.75' } })
    const pedido = await db.pedido.create({ data: { clienteId: origenId, total: 12500, saldo: 7500, estadoEntrega: 'EN_RUTA', direccionEntrega: 'Destino propio que se preserva' } })
    const factura = await db.factura.create({ data: { numero: `FAC-759-${randomUUID()}`, clienteId: origenId, pedidoId: pedido.id, subtotal: 12500, total: 12500, saldo: 7500, montoPagado: 5000 } })
    const pago = await db.pago.create({ data: { pedidoId: pedido.id, monto: 5000, metodo: 'NEQUI', offlineId: randomUUID() } })
    const [r] = await unificarClientesAdmin(db, m)
    m.pares[0].huella = r.huella ?? undefined
    await unificarClientesAdmin(db, m, true)
    expect(await db.pedido.findUnique({ where: { id: pedido.id } })).toMatchObject({ clienteId: destinoId, total: pedido.total, saldo: pedido.saldo, estadoEntrega: pedido.estadoEntrega, direccionEntrega: pedido.direccionEntrega })
    expect(await db.factura.findUnique({ where: { id: factura.id } })).toMatchObject({ clienteId: destinoId, total: factura.total, saldo: factura.saldo, montoPagado: factura.montoPagado })
    expect(await db.pago.findUnique({ where: { id: pago.id } })).toEqual(pago)
    expect(String((await db.cliente.findUniqueOrThrow({ where: { id: destinoId } })).saldoFavor)).toBe('1500')
    expect(await db.cliente.findUnique({ where: { id: origenId } })).toMatchObject({ activo: false, telefono: '' })
    expect(await clienteIdDeLectura(db, origenId)).toBe(destinoId)
    expect(await clienteDeClaveAnterior(db, 'sintetico759-key-1-a')).toBe(destinoId)
    await expect(exigirClienteNoUnificado(db, origenId)).rejects.toMatchObject({ code: 'CLIENTE_UNIFICADO', destinoId })
    await expect(db.pedido.create({ data: { clienteId: origenId } })).rejects.toThrow(/CLIENTE_UNIFICADO/)
    const [replay] = await unificarClientesAdmin(db, m, true)
    expect(replay.estado).toBe('YA_APLICADO')
    expect(await db.pago.count({ where: { pedidoId: pedido.id } })).toBe(1)
    await expect(db.clienteUnificacion.delete({ where: { origenId } })).rejects.toThrow(/no se modifica/)
  })
  it('sin ADMIN no puede simular ni aplicar', async () => {
    const m = manifiesto(2); m.autorId = 'sintetico759-aux'
    await expect(unificarClientesAdmin(db, m)).rejects.toThrow(/administrador activo/)
  })
  it('una nueva operación hija invalida el corte aunque updatedAt de Cliente no cambie', async () => {
    const m = await aprobado(2)
    await db.pedido.create({ data: { clienteId: m.pares[0].origenId, total: 2500, saldo: 2500 } })
    await expect(unificarClientesAdmin(db, m, true)).rejects.toThrow(/corte cambió/)
    expect(await db.clienteUnificacion.findUnique({ where: { origenId: m.pares[0].origenId } })).toBeNull()
  })
  it('las diferencias de perfil requieren decisión explícita y conservan el original', async () => {
    const m = manifiesto(3)
    await db.cliente.update({ where: { id: m.pares[0].origenId }, data: { direccion: 'Otra dirección sintética' } })
    const [r] = await unificarClientesAdmin(db, m)
    expect(r.conflictos).toContain('direccion')
    m.pares[0].huella = r.huella ?? undefined
    await expect(unificarClientesAdmin(db, m, true)).rejects.toThrow(/decisiones de perfil/)
    m.pares[0].conservarDestino = ['direccion']
    await unificarClientesAdmin(db, m, true)
    const registro = await db.clienteUnificacion.findUniqueOrThrow({ where: { origenId: m.pares[0].origenId } })
    expect(registro.perfilOrigen).toMatchObject({ direccion: 'Otra dirección sintética' })
  })
  it('un conflicto en la última relación revierte también pedidos y perfiles previos', async () => {
    const m = manifiesto(4)
    for (const clienteId of [m.pares[0].origenId, m.pares[0].destinoId]) await db.contactoCliente.create({ data: { clienteId, nombre: 'Contacto compartido sintético', telefono: '573007598888' } })
    const p = await db.pedido.create({ data: { clienteId: m.pares[0].origenId, total: 7500, saldo: 7500 } })
    const [r] = await unificarClientesAdmin(db, m); m.pares[0].huella = r.huella ?? undefined
    await expect(unificarClientesAdmin(db, m, true)).rejects.toBeDefined()
    expect(await db.pedido.findUnique({ where: { id: p.id } })).toEqual(p)
    expect(await db.clienteUnificacion.findUnique({ where: { origenId: m.pares[0].origenId } })).toBeNull()
  })
  it('un recibo previo por negocio se recupera tras unir; un comando pendiente exige revisión', async () => {
    const m = manifiesto(6), { origenId, destinoId } = m.pares[0]
    const negocio = await db.negocio.create({ data: { clienteId: origenId, nombre: 'Negocio sintético de replay' } })
    const p = await db.pedido.create({ data: { clienteId: origenId, negocioId: negocio.id, total: 3000, totalPagado: 1000, saldo: 2000, estadoEntrega: 'ENTREGADO', estadoPago: 'PARCIAL' } })
    const offlineId = randomUUID()
    const pago = await db.pago.create({ data: { pedidoId: p.id, monto: 1000, metodo: 'EFECTIVO', offlineId } })
    const { PagarFiadoSchema } = await import('@/lib/validators')
    const { huellaCobroFiado, idResultadoFiado } = await import('@/lib/fiados-cobro-server')
    const { POST, GET } = await import('@/app/api/pedidos/pagar-fiado/route')
    const body = { clienteId: origenId, negocioId: negocio.id, monto: 1000, metodo: 'EFECTIVO', offlineId }
    const parsed = PagarFiadoSchema.parse(body)
    const resultado = { referencia: offlineId, clienteId: origenId, clienteNombre: 'Cliente sintético', registradoAt: pago.createdAt.toISOString(),
      pagosAplicados: [{ pedidoId: p.id, numero: p.numero, facturaId: null, facturaNumero: null, montoAplicado: 1000, saldoRestante: 2000 }],
      montoRecibido: 1000, montoAplicado: 1000, montoSobrante: 0, saldoFavorAcreditado: 0,
      medios: [{ metodo: 'EFECTIVO', monto: 1000, montoAplicado: 1000, saldoFavor: 0, confirmacion: null }], grupo: { negocioId: negocio.id, nombre: negocio.nombre } }
    const huella = huellaCobroFiado({ clienteId: origenId, negocioId: negocio.id, pagos: parsed.pagos, recibioDinero: null, repartidorId: null, fechaRecepcion: null })
    await db.historial.create({ data: { id: idResultadoFiado(offlineId), entidad: 'Pedido', registroId: origenId, accion: 'UPDATE', datos: JSON.stringify({ operacion: 'COBRO_FIADO_V2', huella, resultado }) } })
    const req = (valor: unknown) => new NextRequest('http://localhost/api/pedidos/pagar-fiado', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(valor) })
    expect((await POST(req(body))).status).toBe(200)
    const [simulado] = await unificarClientesAdmin(db, m); m.pares[0].huella = simulado.huella ?? undefined
    await unificarClientesAdmin(db, m, true)
    const replay = await POST(req(body))
    expect(replay.status).toBe(200)
    expect(await replay.json()).toMatchObject({ clienteId: origenId, registradoAt: resultado.registradoAt, montoAplicado: 1000, deduped: true })
    const consulta = await GET(new NextRequest(`http://localhost/api/pedidos/pagar-fiado?${new URLSearchParams({ clienteId: origenId, offlineId })}`))
    expect(consulta.status).toBe(200)
    const malTraducido = await POST(req({ ...body, clienteId: destinoId }))
    expect(malTraducido.status).toBe(409)
    expect((await malTraducido.json()).error.code).toBe('REFERENCIA_COBRO_DISTINTA')
    const pendiente = await POST(req({ ...body, offlineId: randomUUID() }))
    expect(pendiente.status).toBe(409)
    expect((await pendiente.json()).error.code).toBe('CLIENTE_UNIFICADO')
    expect(await db.pago.findMany({ where: { pedidoId: p.id } })).toEqual([pago])
  })

  it('mantiene tres pacas fiadas exigibles y el orden de cobro después de unir', async () => {
    vi.stubEnv('FIADO_ENTREGA_PARCIAL', 'true')
    try {
      const m = manifiesto(7), { origenId, destinoId } = m.pares[0]
      const antiguo = await db.pedido.create({ data: { clienteId: destinoId, fecha: new Date('2026-10-01T15:00:00-05:00'),
        total: 5000, saldo: 5000, estadoEntrega: 'ENTREGADO', items: { create: { producto: 'PACA_AGUA', cantPedido: 2, cantEntrega: 2, precio: 2500, subtotal: 5000 } } } })
      const fecha = new Date('2026-10-02T15:00:00-05:00')
      const parcial = await db.pedido.create({ data: { clienteId: origenId, fecha,
        total: 12500, saldo: 12500, estadoEntrega: 'PENDIENTE', items: { create: { producto: 'PACA_AGUA', cantPedido: 5, cantEntrega: 3, precio: 2500, subtotal: 12500 } } } })
      const factura = await db.factura.create({ data: { numero: `FAC-759-${randomUUID()}`, clienteId: origenId, pedidoId: parcial.id, subtotal: 12500, total: 12500, saldo: 12500 } })
      await db.entregaExigible.create({ data: { pedidoId: parcial.id, entregadoAt: fecha, valorEntregado: 7500, lineas: [{ producto: 'PACA_AGUA', cantidad: 3, precioCents: 250000 }] } })
      const { prepararCobroFiado } = await import('@/lib/fiados-cobro-server')
      const { leerExigibles } = await import('@/lib/entregas-exigibles-db')
      const antes = await prepararCobroFiado(origenId, db)
      expect(antes?.deudaTotal).toBe(7500)
      const entregado = await leerExigibles(db, { id: { in: [antiguo.id, parcial.id] } })
      const [corte] = await unificarClientesAdmin(db, m); m.pares[0].huella = corte.huella ?? undefined
      await unificarClientesAdmin(db, m, true)
      const despues = await prepararCobroFiado(destinoId, db)
      expect(despues?.deudaTotal).toBe(12500)
      expect(despues?.pedidos[0].id).toBe(antiguo.id)
      expect(await leerExigibles(db, { id: { in: [antiguo.id, parcial.id] } })).toEqual(entregado)
      expect(await db.factura.findUnique({ where: { id: factura.id } })).toMatchObject({ total: factura.total, saldo: factura.saldo, montoPagado: factura.montoPagado })
      expect(await db.pago.count({ where: { pedidoId: { in: [antiguo.id, parcial.id] } } })).toBe(0)
    } finally { vi.unstubAllEnvs() }
  })

  it('no mezcla coordenadas incompletas ni añade una dirección a un negocio identificado solo por barrio', async () => {
    const m = manifiesto(8), { origenId, destinoId } = m.pares[0]
    await db.cliente.update({ where: { id: origenId }, data: { lat: 4.6, lng: -74.1, direccion: 'Dirección original' } })
    await db.cliente.update({ where: { id: destinoId }, data: { lat: 5.6, lng: -75.1, direccion: 'Dirección distinta' } })
    const n = await db.negocio.create({ data: { clienteId: origenId, nombre: 'Tienda sintética con barrio', barrio: 'Barrio propio', lat: 9.1 } })
    const p = await db.pedido.create({ data: { clienteId: origenId, negocioId: n.id } })
    const [simulacion] = await unificarClientesAdmin(db, m)
    m.pares[0].huella = simulacion.huella ?? undefined; m.pares[0].conservarDestino = simulacion.conflictos
    await unificarClientesAdmin(db, m, true)
    const final = await db.negocio.findUniqueOrThrow({ where: { id: n.id } })
    expect(Number(final.lat)).toBe(4.6); expect(Number(final.lng)).toBe(-74.1)
    expect(final.direccion).toBeNull(); expect(final.barrio).toBe('Barrio propio')
    const pedido = await db.pedido.findUniqueOrThrow({ where: { id: p.id } })
    expect(Number(pedido.entregaLat)).toBe(4.6); expect(Number(pedido.entregaLng)).toBe(-74.1)
    expect(pedido.direccionEntrega).toBeNull()
  })

  it('no convierte una tarifa heredada en un override ni cambia el precio del negocio silenciosamente', async () => {
    const m = manifiesto(5), { origenId, destinoId } = m.pares[0]
    await db.cliente.update({ where: { id: origenId }, data: { preciosEspeciales: '{"PUNTO":{"PACA_AGUA":2000}}' } })
    await db.cliente.update({ where: { id: destinoId }, data: { preciosEspeciales: '{"PUNTO":{"PACA_AGUA":2100}}' } })
    const n = await db.negocio.create({ data: { clienteId: origenId, nombre: 'Negocio sintético con precio heredado' } })
    const [r] = await unificarClientesAdmin(db, m); m.pares[0].huella = r.huella ?? undefined; m.pares[0].conservarDestino = r.conflictos
    await expect(unificarClientesAdmin(db, m, true)).rejects.toThrow(/herencia de precios/)
    expect(await db.negocio.findUnique({ where: { id: n.id } })).toEqual(n)
    expect(await db.clienteUnificacion.findUnique({ where: { origenId } })).toBeNull()
  })

  it('no crea el índice final mientras siga habiendo un grupo legado', async () => {
    await expect(finalizarTelefonoUnicoAdmin(db, 'sintetico759-admin')).rejects.toThrow(/Todavía hay teléfonos duplicados/)
  })
  it('rechaza ciclos y cadenas antes de escribir', async () => {
    const m = manifiesto(5); m.pares[0].destinoId = m.pares[0].origenId
    await expect(unificarClientesAdmin(db, m, true)).rejects.toThrow(/ciclos/)
  })
})
