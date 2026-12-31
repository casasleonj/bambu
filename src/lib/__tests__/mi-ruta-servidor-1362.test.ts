import { describe, it, expect, vi, beforeEach } from 'vitest'
const { findFirst } = vi.hoisted(() => ({ findFirst: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { embarque: { findFirst } } }))
import { leerMiRuta, ordenActual } from '@/lib/mi-ruta-servidor'

const e = {
  id: 'embA', numero: 123, numeroDia: 7, numeroViajeDia: 2, jornadaDespacho: new Date('2026-12-26T00:00:00Z'), estado: 'EN_RUTA', ruta: { nombre: 'Ruta A' },
  pacasAgua: 10, pacasHielo: 2, codigoVisita: '1234', ordenVisita: null, optimizadoEn: null,
  trabajador: { salarioBase: 999, user: { password: 'NO-EXPOSICION' } }, stockSnapshot: { agua: 777 },
  pedidos: [{
    id: 'pedA', numero: 101, clienteId: 'cliA', negocioId: null,
    fecha: new Date('2026-12-26'), fechaEntrega: null, entregaNoAntesDe: '10:30', promesaPagoFecha: null,
    estado: 'EN_RUTA', estadoEntrega: 'EN_RUTA', estadoPago: 'PENDIENTE', origen: 'PEDIDO', recogerBotellon: false,
    total: 23000, totalPagado: 10000, saldo: 13000, totalTrasladado: 9000,
    cPacaAguaPed: 10, cPacaHieloPed: 0, cBotellonFabPed: 0, cBotellonDomPed: 0,
    cBolsaAguaPed: 0, cBolsaHieloPed: 0,
    direccionEntrega: 'Entrega calle 3', barrioEntrega: 'Centro', entregaLat: 10.04, entregaLng: -73.23,
    cliente: { id: 'cliA', nombre: 'Cliente A', apellido: 'QA', telefono: '3000000001',
      direccion: 'Casa QA', barrio: 'Otro', lat: 10.01, lng: -73.20, linkUbicacion: null, saldoFavor: 98765 },
    negocio: null, items: [{ producto: 'PACA_AGUA', cantPedido: 10, cantEntrega: 5, cantRegaloPedido: 1,
      cantRegaloEntrega: 0, precio: 2300, subtotal: 23000, costo: 999 }],
  }],
}
describe('#1362 Mi Ruta SSR + refresco', () => {
  beforeEach(() => { findFirst.mockReset(); findFirst.mockResolvedValue(e) })
  it('exige trabajador vinculado activo por usuario e ID en una sola lectura', async () => {
    await leerMiRuta('uA', false, 'embA')
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'embA', trabajador: { userId: 'uA', activo: true } } }))
    findFirst.mockResolvedValueOnce(null)
    expect(await leerMiRuta('uB', false, 'embA')).toBeNull()
  })
  it('sin id descubre solo ABIERTO/EN_RUTA del actor, o null si no hay activo', async () => {
    await leerMiRuta('uA', false)
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { trabajador: { userId: 'uA', activo: true }, estado: { in: ['ABIERTO', 'EN_RUTA'] } },
      orderBy: [{ estado: 'desc' }, { horaSalida: { sort: 'asc', nulls: 'last' } }, { numero: 'asc' }, { id: 'asc' }],
    }))
    findFirst.mockResolvedValueOnce(null)
    expect(await leerMiRuta('uA', false)).toBeNull()
  })
  it('proyecta solo campos de ruta, conserva cantidades, dirección y hora; excluye columnas ajenas', async () => {
    const result = await leerMiRuta('uA', false, 'embA')
    expect(result!.embarque).toMatchObject({ numero: 123, numeroDia: 7, numeroViajeDia: 2, jornadaDespacho: '2026-12-26' })
    const p = result!.embarque.pedidos[0]
    expect(p).toMatchObject({ direccionTexto: 'Entrega calle 3', barrioTexto: 'Centro', entregaNoAntesDe: '10:30',
      total: 23000, saldo: 13000, totalPagado: 10000, items: [{ cantEntrega: 5, cantRegaloPedido: 1, precio: 2300 }] })
    expect(result!.deudas).toHaveLength(1)
    const json = JSON.stringify(result!.embarque)
    for (const k of ['saldoFavor', 'totalTrasladado', 'salarioBase', 'password', 'stockSnapshot', 'costo']) expect(json).not.toContain(k)
  })
  it('bloqueo precios oculta montos y lecturas de deuda sin borrar cantidades', async () => {
    const result = await leerMiRuta('uA', true, 'embA')
    expect(result!.deudas).toEqual([])
    expect(result!.embarque.pedidos[0]).toMatchObject({ total: 0, totalPagado: 0, saldo: 0, items: [{ cantEntrega: 5, precio: 0, subtotal: 0 }] })
  })
  it('descarta un orden histórico que contiene IDs de pedidos reasignados', () => {
    const orden = { pedidoIds: ['pedA', 'pedB'], sinCoords: [], distanciaKm: 3, iteraciones: 1, generadoEn: '2026-12-26' }
    expect(ordenActual(orden, new Set(['pedA']))).toBeNull()
    expect(ordenActual(orden, new Set(['pedA','pedB']))).toEqual(orden)
  })
})
