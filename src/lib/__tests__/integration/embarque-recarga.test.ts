// @tests Preparaciones independientes y recargas cerradas — CrearEmbarqueUseCase.
// Decisión PO 28-dic: varios ABIERTO por repartidor; máximo una salida EN_RUTA.
// Crear sigue reservando la carga, no consume el número visible de viaje.
// El despacho POST/PUT se prueba en embarque-jornada-1347.test.ts.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { testPrisma, resetAndSeed, disconnect, getAdminUser } from './setup'
import { startOfDayBogota } from '@/lib/dates'
import { getStockDisponible, setStockEstimadoHoy } from '@/lib/stock'
import { randomUUID } from 'node:crypto'
import { CrearEmbarqueUseCase } from '@/modules/embarques/application/use-cases/CrearEmbarqueUseCase'
import { PrismaEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueRepository'
import { PrismaEmbarqueProductoRepository } from '@/modules/embarques/infrastructure/repositories/PrismaEmbarqueProductoRepository'
import { PrismaTrabajadorEmbarqueRepository } from '@/modules/embarques/infrastructure/repositories/PrismaTrabajadorEmbarqueRepository'
import { PrismaTransactionManager } from '@/modules/embarques/infrastructure/transactions/PrismaTransactionManager'
import { StockValidator } from '@/modules/embarques/infrastructure/stock/StockValidator'

describe('Preparaciones — CrearEmbarqueUseCase permite 2+ cargas independientes por día', () => {
  let useCase: CrearEmbarqueUseCase
  let embarqueRepo: PrismaEmbarqueRepository
  let adminId: string

  beforeAll(async () => {
    await resetAndSeed()
    const admin = await getAdminUser()
    adminId = admin.id
  })

  afterAll(async () => {
    await disconnect()
  })

  async function crearTrabajadorRepartidor(nombre: string) {
    const t = await testPrisma.trabajador.create({
      data: { nombre, rol: 'REPARTIDOR', usaMoto: true, capacidadKg: 500, activo: true },
    })
    return t.id
  }

  function nuevoUseCase() {
    return new CrearEmbarqueUseCase(
      new PrismaEmbarqueRepository(),
      new PrismaTrabajadorEmbarqueRepository(),
      new StockValidator(),
      new PrismaEmbarqueProductoRepository(),
      new PrismaTransactionManager(),
    )
  }

  async function crearEmbarque(trabajadorId: string, unidades = 5, verificarStock = false, offlineId?: string) {
    return useCase.execute({
      trabajadorId,
      carga: { PACA_AGUA: unidades, PACA_HIELO: 0, BOTELLON: 0, BOLSA_AGUA: 0, BOLSA_HIELO: 0 },
      baseDinero: 50000,
      horaSalida: new Date(),
      createdById: adminId,
      verificarStock,
      offlineId,
      ...(offlineId ? { versionAlta: 2 } : {}),
    })
  }

  beforeAll(() => {
    useCase = nuevoUseCase()
    embarqueRepo = new PrismaEmbarqueRepository()
  })

  it('permite crear simultáneamente dos preparaciones independientes y deduplica el replay', async () => {
    const trabajadorId = await crearTrabajadorRepartidor('Test Repartidor Abierto')
    const refA = randomUUID(), refB = randomUUID()
    const [primero, segundo] = await Promise.all([
      crearEmbarque(trabajadorId, 5, false, refA),
      crearEmbarque(trabajadorId, 5, false, refB),
    ])
    expect(primero.id).not.toBe(segundo.id)
    expect((await crearEmbarque(trabajadorId, 5, false, refA)).id).toBe(primero.id)
    const filas = await testPrisma.embarque.findMany({ where: { trabajadorId } })
    expect(filas).toHaveLength(2)
    expect(filas.every(e => e.estado === 'ABIERTO' && e.numeroViajeDia === null)).toBe(true)
    expect(await testPrisma.embarqueMovimiento.count({ where: { embarqueId: { in: filas.map(e=>e.id) }, tipo: 'CARGA' } })).toBe(2)
  })

  it('permite preparar el segundo mientras el primero está EN_RUTA, sin cambiar su estado ni número', async () => {
    const trabajadorId = await crearTrabajadorRepartidor('Test Repartidor EnRuta')
    const primero = await crearEmbarque(trabajadorId)
    await testPrisma.embarque.update({ where: { id: primero.id }, data: { estado: 'EN_RUTA' } })
    const segundo = await crearEmbarque(trabajadorId, 5, false, randomUUID())
    expect(segundo.id).not.toBe(primero.id)
    expect(await testPrisma.embarque.findUniqueOrThrow({ where: { id: primero.id } })).toMatchObject({ estado: 'EN_RUTA' })
    expect(await testPrisma.embarque.findUniqueOrThrow({ where: { id: segundo.id } })).toMatchObject({ estado: 'ABIERTO', numeroViajeDia: null })
  })

  it('dos cargas simultáneas de 3 del mismo repartidor no pueden tomar las mismas 4 unidades de bodega', async () => {
    const trabajadorId = await crearTrabajadorRepartidor('Test Repartidor Bodega')
    const original = await testPrisma.config.findUnique({ where: { clave: 'stock_estimado_hoy' } })
    try {
      // Ajusta el estimado sintético por las cargas de los casos anteriores.
      await setStockEstimadoHoy(100000, 0, 0)
      const alto = (await getStockDisponible()).stock.PACA_AGUA
      await setStockEstimadoHoy(100000 - alto + 4, 0, 0)
      expect((await getStockDisponible()).stock.PACA_AGUA).toBe(4)
      const r = await Promise.allSettled([
        crearEmbarque(trabajadorId, 3, true, randomUUID()),
        crearEmbarque(trabajadorId, 3, true, randomUUID()),
      ])
      expect(r.filter(x=>x.status === 'fulfilled')).toHaveLength(1)
      expect(r.find(x=>x.status === 'rejected')).toMatchObject({ reason: expect.objectContaining({ message: expect.stringContaining('STOCK_INSUFFICIENT') }) })
      expect((await getStockDisponible()).stock.PACA_AGUA).toBe(1)
      expect(await testPrisma.embarque.count({ where: { trabajadorId } })).toBe(1)
      expect(await testPrisma.embarqueMovimiento.count({ where: { embarque: { trabajadorId }, tipo:'CARGA' } })).toBe(1)
    } finally {
      if (original) await testPrisma.config.update({ where: { clave: original.clave }, data: { valor: original.valor } })
      else await testPrisma.config.deleteMany({ where: { clave: 'stock_estimado_hoy' } })
    }
  })

  it('FIX: permite una recarga (segundo embarque) si el primero ya está CERRADO', async () => {
    const trabajadorId = await crearTrabajadorRepartidor('Test Repartidor Cerrado')
    const primero = await crearEmbarque(trabajadorId)
    await testPrisma.embarque.update({ where: { id: primero.id }, data: { estado: 'CERRADO' } })

    const segundo = await crearEmbarque(trabajadorId)

    expect(segundo.id).not.toBe(primero.id)
    expect(segundo.numeroDia).toBeGreaterThan(primero.numeroDia)

    const countEmbarquesTrabajador = await testPrisma.embarque.count({ where: { trabajadorId } })
    expect(countEmbarquesTrabajador).toBe(2)
  })

  it('FIX: permite una recarga (segundo embarque) si el primero está CANCELADO', async () => {
    const trabajadorId = await crearTrabajadorRepartidor('Test Repartidor Cancelado')
    const primero = await crearEmbarque(trabajadorId)
    await testPrisma.embarque.update({ where: { id: primero.id }, data: { estado: 'CANCELADO' } })

    const segundo = await crearEmbarque(trabajadorId)

    expect(segundo.id).not.toBe(primero.id)
    expect(segundo.numeroDia).toBeGreaterThan(primero.numeroDia)
  })

  it('findByTrabajadorAndFecha: devuelve null cuando el único embarque del día está CERRADO', async () => {
    const trabajadorId = await crearTrabajadorRepartidor('Test Repartidor FindCerrado')
    const embarque = await crearEmbarque(trabajadorId)
    await testPrisma.embarque.update({ where: { id: embarque.id }, data: { estado: 'CERRADO' } })

    const found = await embarqueRepo.findByTrabajadorAndFecha(trabajadorId, startOfDayBogota())
    expect(found).toBeNull()
  })

  it('findByTrabajadorAndFecha: devuelve el embarque cuando está ABIERTO', async () => {
    const trabajadorId = await crearTrabajadorRepartidor('Test Repartidor FindAbierto')
    const embarque = await crearEmbarque(trabajadorId)

    const found = await embarqueRepo.findByTrabajadorAndFecha(trabajadorId, startOfDayBogota())
    expect(found).not.toBeNull()
    expect(found!.id.value).toBe(embarque.id)
  })

  it('findByTrabajadorAndFecha: devuelve el embarque cuando está EN_RUTA', async () => {
    const trabajadorId = await crearTrabajadorRepartidor('Test Repartidor FindEnRuta')
    const embarque = await crearEmbarque(trabajadorId)
    await testPrisma.embarque.update({ where: { id: embarque.id }, data: { estado: 'EN_RUTA' } })

    const found = await embarqueRepo.findByTrabajadorAndFecha(trabajadorId, startOfDayBogota())
    expect(found).not.toBeNull()
    expect(found!.id.value).toBe(embarque.id)
  })

  it('#427: el número global no se repite al cambiar de día (el del día sí vuelve a 1)', async () => {
    // Un embarque de "ayer": el primero del día de hoy vuelve a tener numeroDia 1,
    // pero su `numero` global tiene que ser otro (antes era una copia de numeroDia).
    const ayer = new Date(Date.now() - 24 * 60 * 60 * 1000)
    await testPrisma.embarque.updateMany({ data: { fecha: ayer } })
    const t1 = await crearTrabajadorRepartidor('Test 427 ayer')
    const deAyer = await crearEmbarque(t1)
    await testPrisma.embarque.update({ where: { id: deAyer.id }, data: { fecha: ayer } })

    const t2 = await crearTrabajadorRepartidor('Test 427 hoy')
    const deHoy = await crearEmbarque(t2)

    expect(deHoy.numeroDia).toBe(1)
    expect(deHoy.numero).not.toBe(deAyer.numero)
    const usados = await testPrisma.embarque.findMany({ where: { numeroColisionHistorica: false }, select: { numero: true } })
    expect(new Set(usados.map((e) => e.numero)).size).toBe(usados.length)
  })
})
