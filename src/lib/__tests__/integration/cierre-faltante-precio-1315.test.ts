// @tests #1315 — precio del faltante. Regla de Ernei (22 dic): cada unidad faltante que no se
// resuelve se cobra al precio por unidad más caro del producto, nunca al precio por volumen
// (antifraude). El caso guarda el cálculo (cantidad × precio unitario) con el precio del día.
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

async function embarqueConCarga(cargadas: number) {
  const trabajador = await testPrisma.trabajador.create({ data: { nombre: `Faltante 1315 ${uniqueId('t')}`, rol: 'REPARTIDOR', usaMoto: true } })
  return testPrisma.embarque.create({
    data: { trabajadorId: trabajador.id, fecha: new Date(), estado: 'EN_RUTA', baseDinero: 0, productos: { create: [{ producto: 'PACA_AGUA', cargadas }] } },
  })
}

describe('#1315 — el faltante se cobra al precio por unidad más caro', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
    // La lista de la semilla tiene Paca Agua 1-4 a 2.800. Se sube el tramo 5-9 a 3.200 para que
    // el precio más caro NO sea el de 1 unidad: así la prueba distingue «precio de 1 unidad»
    // de «precio por unidad más caro».
    await testPrisma.precioVolumen.updateMany({
      where: { producto: { codigo: 'PACA_AGUA' }, cantMin: 5, cantMax: 9 },
      data: { precio: 3200 },
    })
  })
  afterAll(async () => { await disconnect() })

  it('3 pacas faltantes sin justificar → 3 × $3.200 = $9.600, con el cálculo en el caso', async () => {
    const e = await embarqueConCarga(5)
    await cerrarUC().execute({
      id: e.id, pedidos: [], dineroEntregado: 0,
      productosRetorno: [{ producto: 'PACA_AGUA', devueltas: 2, cambios: 0, rotas: 0 }],
    })
    const casos = await testPrisma.responsibilityCase.findMany({ where: { embarqueId: e.id } })
    expect(casos).toHaveLength(1)
    expect(Number(casos[0].montoEstimado)).toBe(9600)
    expect(casos[0].descripcion).toMatch(/^Discrepancia conciliacion: 3 PACA_AGUA × \$3\.200 = \$9\.600/)
  })

  it('faltante justificado usa el mismo precio y guarda la justificación', async () => {
    const e = await embarqueConCarga(5)
    await cerrarUC().execute({
      id: e.id, pedidos: [], dineroEntregado: 0,
      productosRetorno: [{ producto: 'PACA_AGUA', devueltas: 4, cambios: 0, rotas: 0 }],
      justificacionDiscrepancia: 'Una paca se cayó del camión',
    })
    const casos = await testPrisma.responsibilityCase.findMany({ where: { embarqueId: e.id } })
    expect(casos).toHaveLength(1)
    expect(Number(casos[0].montoEstimado)).toBe(3200)
    expect(casos[0].descripcion).toContain('1 PACA_AGUA × $3.200 = $3.200')
    expect(casos[0].descripcion).toContain('Una paca se cayó del camión')
  })
})
