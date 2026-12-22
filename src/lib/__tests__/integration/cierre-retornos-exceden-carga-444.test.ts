// @tests #444 (épica #447) — devueltas + cambios + rotas no pueden superar lo cargado.
//
// Hallazgo (QA dirigida 2026-12-21, dev 2feed78): con 5 pacas cargadas, 4 devueltas
// y 3 rotas el cierre respondía 200 y cerraba el embarque; la conciliación inventaba
// un sobrante. Ahora se rechaza ANTES de procesar nada, con un mensaje que dice qué
// corregir, y el embarque sigue EN_RUTA.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { testPrisma, resetAndSeed, disconnect, getAdminUser, getSeededCliente, uniqueId } from './setup'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'
import { mapCierreError } from '@/modules/embarques/presentation/cierre-http'

let adminId: string
let clienteId: string

const cerrarUC = () => new CerrarEmbarqueUseCase(
  new PrismaEmbarqueRepository(), new PrismaGastoEmbarqueRepository(), new PrismaEmbarqueProductoRepository(),
  new PrismaTransactionManager(), adminId, 'ADMIN',
)

async function embarqueConPedido(cargadas: number) {
  const trabajador = await testPrisma.trabajador.create({ data: { nombre: `Ret 444 ${uniqueId('t')}`, rol: 'REPARTIDOR', usaMoto: true } })
  const e = await testPrisma.embarque.create({
    data: { trabajadorId: trabajador.id, fecha: new Date(), estado: 'EN_RUTA', baseDinero: 0, productos: { create: [{ producto: 'PACA_AGUA', cargadas }] } },
  })
  const p = await testPrisma.pedido.create({
    data: {
      clienteId, canal: 'DOMICILIO', origen: 'PEDIDO', estadoEntrega: 'EN_RUTA', estado: 'EN_RUTA', estadoPago: 'PENDIENTE',
      total: 4600, totalPagado: 0, saldo: 4600, cPacaAguaPed: 2, precioPacaAgua: 2300, embarqueId: e.id,
      items: { create: [{ producto: 'PACA_AGUA', cantPedido: 2, cantEntrega: 0, precio: 2300, subtotal: 4600 }] },
    },
  })
  return { e, p }
}

const linea = (pedidoId: string) => ({
  pedidoId, entregado: 'COMPLETO' as const,
  productosEntregados: { cPacaAguaEnt: 2, cPacaHieloEnt: 0, cBotellonFabEnt: 0, cBotellonDomEnt: 0, cBolsaAguaEnt: 0, cBolsaHieloEnt: 0 },
  pagos: [],
})

async function mensajeDe(p: Promise<unknown>): Promise<string> {
  try { await p; return 'NO_LANZO' } catch (e) { return e instanceof Error ? e.message : String(e) }
}

describe('#444 — devueltas + cambios + rotas no superan lo cargado', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    clienteId = (await getSeededCliente()).id
  })
  afterAll(async () => { await disconnect() })

  it('carga 5, devueltas 4 + rotas 3 = 7 → rechazo 400 con qué corregir, sin efectos', async () => {
    const { e, p } = await embarqueConPedido(5)
    const msg = await mensajeDe(cerrarUC().execute({
      id: e.id, pedidos: [linea(p.id)], dineroEntregado: 0,
      productosRetorno: [{ producto: 'PACA_AGUA', devueltas: 4, cambios: 0, rotas: 3 }],
    }))
    expect(msg).toMatch(/^RETORNOS_EXCEDEN_CARGA: /)
    const http = mapCierreError(msg)
    expect(http?.status).toBe(400)
    expect(http?.message).toContain('7')
    expect(http?.message).toContain('5')
    const emb = await testPrisma.embarque.findUniqueOrThrow({ where: { id: e.id } })
    expect(emb.estado).toBe('EN_RUTA')
    expect(await testPrisma.pago.count({ where: { pedidoId: p.id } })).toBe(0)
  })

  it('el preview rechaza igual', async () => {
    const { e, p } = await embarqueConPedido(5)
    const msg = await mensajeDe(cerrarUC().execute({
      id: e.id, pedidos: [linea(p.id)], dineroEntregado: 0, dryRun: true,
      productosRetorno: [{ producto: 'PACA_AGUA', devueltas: 6, cambios: 0, rotas: 0 }],
    }))
    expect(msg).toMatch(/^RETORNOS_EXCEDEN_CARGA: /)
  })

  it('justo lo cargado (devueltas 5 de 5) sigue pasando', async () => {
    const trabajador = await testPrisma.trabajador.create({ data: { nombre: `Ret 444 ${uniqueId('t')}`, rol: 'REPARTIDOR', usaMoto: true } })
    const e = await testPrisma.embarque.create({
      data: { trabajadorId: trabajador.id, fecha: new Date(), estado: 'EN_RUTA', baseDinero: 0, productos: { create: [{ producto: 'PACA_AGUA', cargadas: 5 }] } },
    })
    const r = await cerrarUC().execute({ id: e.id, pedidos: [], dineroEntregado: 0, productosRetorno: [{ producto: 'PACA_AGUA', devueltas: 5, cambios: 0, rotas: 0 }] })
    expect(r.discrepanciaTotal).toBe(0)
  })

  it('un producto que no se cargó no puede tener devueltas', async () => {
    const { e, p } = await embarqueConPedido(5)
    const msg = await mensajeDe(cerrarUC().execute({
      id: e.id, pedidos: [linea(p.id)], dineroEntregado: 0,
      productosRetorno: [{ producto: 'PACA_AGUA', devueltas: 3, cambios: 0, rotas: 0 }, { producto: 'PACA_HIELO', devueltas: 1, cambios: 0, rotas: 0 }],
    }))
    expect(msg).toMatch(/^RETORNOS_EXCEDEN_CARGA: /)
  })
})
