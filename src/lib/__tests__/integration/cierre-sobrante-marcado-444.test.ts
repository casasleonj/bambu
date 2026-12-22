// @tests #444 (épica #447) — lo que sale de más no frena el cierre, pero queda marcado.
//
// Decisión de Ernei (21 dic): si entregadas + venta libre + retornos suman más de lo
// cargado, el cierre pasa («el trabajo no se puede frenar»), pero el sobrante queda como
// caso ABIERTO del repartidor hasta que alguien lo revise. Antes, con una justificación,
// el cierre pasaba sin caso y la justificación se perdía: no quedaba rastro.
// #1315 (decisión de Ernei, 22 dic: «Lista de revisión»): el faltante justificado ya no
// desaparece. El cierre pasa, y queda un caso ABIERTO con la justificación, quién la escribió
// y el monto estimado, para revisar en Casos por revisar.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { testPrisma, resetAndSeed, disconnect, getAdminUser, uniqueId } from './setup'
import { CerrarEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CerrarEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaGastoEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaGastoEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'

let adminId: string

const cerrarUC = () => new CerrarEmbarqueUseCase(
  new PrismaEmbarqueRepository(), new PrismaGastoEmbarqueRepository(), new PrismaEmbarqueProductoRepository(),
  new PrismaTransactionManager(), adminId, 'ADMIN',
)

/** Carga 5 pacas y 3 salen como promoción: con 3 devueltas sale 1 de más; con 1 devuelta falta 1. */
async function embarque() {
  const trabajador = await testPrisma.trabajador.create({ data: { nombre: `Sobrante 444 ${uniqueId('t')}`, rol: 'REPARTIDOR', usaMoto: true } })
  const e = await testPrisma.embarque.create({
    data: { trabajadorId: trabajador.id, fecha: new Date(), estado: 'EN_RUTA', baseDinero: 0, productos: { create: [{ producto: 'PACA_AGUA', cargadas: 5 }] } },
  })
  await testPrisma.embarqueMovimiento.create({
    data: { embarqueId: e.id, tipo: 'PROMOCION', producto: 'PACA_AGUA', cantidad: 3, origen: 'VEHICULO', destino: 'CLIENTE' },
  })
  return { e, trabajadorId: trabajador.id }
}

const retorno = (devueltas: number) => [{ producto: 'PACA_AGUA', devueltas, cambios: 0, rotas: 0 }]

describe('#444 — sobrante: cierra y queda marcado', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
  })
  afterAll(async () => { await disconnect() })

  it('sobrante con justificación → cierra y deja caso ABIERTO con la justificación', async () => {
    const { e, trabajadorId } = await embarque()
    const r = await cerrarUC().execute({
      id: e.id, pedidos: [], dineroEntregado: 0, productosRetorno: retorno(3),
      justificacionDiscrepancia: 'Se contó mal la carga',
    })
    expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: e.id } })).estado).toBe('CERRADO')
    const casos = await testPrisma.responsibilityCase.findMany({ where: { embarqueId: e.id } })
    expect(casos).toHaveLength(1)
    expect(casos[0]).toMatchObject({ tipo: 'DISCREPANCIA_INVENTARIO', estado: 'ABIERTA', trabajadorId })
    expect(casos[0].descripcion).toContain('Sobrante sin explicar: 1 Paca Agua')
    expect(casos[0].descripcion).toContain('Se contó mal la carga')
    const admin = await testPrisma.user.findUniqueOrThrow({ where: { id: adminId }, select: { nombre: true, username: true } })
    expect(casos[0].descripcion).toContain(`escrita por ${admin.nombre || admin.username}`)
    expect(Number(casos[0].montoEstimado)).toBe(0)
    expect(r.responsibilityCases).toHaveLength(1)
  })

  it('sobrante sin justificación → el caso dice que es un sobrante', async () => {
    const { e } = await embarque()
    await cerrarUC().execute({ id: e.id, pedidos: [], dineroEntregado: 0, productosRetorno: retorno(3) })
    const casos = await testPrisma.responsibilityCase.findMany({ where: { embarqueId: e.id } })
    expect(casos).toHaveLength(1)
    expect(casos[0].descripcion).toContain('Sobrante sin explicar: 1 Paca Agua')
  })

  it('#1315 faltante justificado → cierra y deja caso ABIERTO con justificación, autor y monto', async () => {
    const { e, trabajadorId } = await embarque()
    const r = await cerrarUC().execute({
      id: e.id, pedidos: [], dineroEntregado: 0, productosRetorno: retorno(1), justificacionDiscrepancia: 'Se rompió en el camino',
    })
    expect((await testPrisma.embarque.findUniqueOrThrow({ where: { id: e.id } })).estado).toBe('CERRADO')
    const casos = await testPrisma.responsibilityCase.findMany({ where: { embarqueId: e.id } })
    expect(casos).toHaveLength(1)
    expect(casos[0]).toMatchObject({ tipo: 'DISCREPANCIA_INVENTARIO', estado: 'ABIERTA', trabajadorId })
    expect(casos[0].descripcion).toMatch(/^Discrepancia conciliacion: 1 PACA_AGUA/)
    expect(casos[0].descripcion).toContain('Se rompió en el camino')
    const admin = await testPrisma.user.findUniqueOrThrow({ where: { id: adminId }, select: { nombre: true, username: true } })
    expect(casos[0].descripcion).toContain(`escrita por ${admin.nombre || admin.username}`)
    expect(casos[0].descripcion).not.toContain('Sobrante')
    expect(Number(casos[0].montoEstimado)).toBeGreaterThan(0)
    expect(r.responsibilityCases).toHaveLength(1)
  })

  it('faltante sin justificación sigue creando el caso con su monto', async () => {
    const { e } = await embarque()
    await cerrarUC().execute({ id: e.id, pedidos: [], dineroEntregado: 0, productosRetorno: retorno(1) })
    const casos = await testPrisma.responsibilityCase.findMany({ where: { embarqueId: e.id } })
    expect(casos).toHaveLength(1)
    expect(casos[0].descripcion).toMatch(/^Discrepancia conciliacion: 1 PACA_AGUA/)
    expect(Number(casos[0].montoEstimado)).toBeGreaterThan(0)
  })

  it('el preview no deja caso', async () => {
    const { e } = await embarque()
    await cerrarUC().execute({ id: e.id, pedidos: [], dineroEntregado: 0, dryRun: true, productosRetorno: retorno(3), justificacionDiscrepancia: 'x' })
    expect(await testPrisma.responsibilityCase.count({ where: { embarqueId: e.id } })).toBe(0)
  })
})
