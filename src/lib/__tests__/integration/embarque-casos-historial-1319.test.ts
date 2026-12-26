// @tests #1319 — «Mostrar historial»: el detalle del embarque (página y su refresco por API)
// recibe los casos abiertos y, aparte, los resueltos con quién, cuándo y cómo se resolvieron.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { testPrisma, resetAndSeed, disconnect, getAdminUser, uniqueId } from './setup'
import { cargarCasosEmbarque } from '@/lib/embarque-casos'
import { ResolverResponsibilityCaseUseCase } from '@/modules/embarques/application/use-cases/ResolverResponsibilityCaseUseCase'

let adminId: string

describe('#1319 — casos del embarque: abiertos y resueltos', () => {
  beforeAll(async () => {
    await resetAndSeed()
    adminId = (await getAdminUser()).id
  })
  afterAll(async () => { await disconnect() })

  it('separa abiertos de resueltos y trae quién, cuándo y el tipo de cargo', async () => {
    const t = await testPrisma.trabajador.create({ data: { nombre: `Historial 1319 ${uniqueId('t')}`, rol: 'REPARTIDOR', usaMoto: true } })
    const e = await testPrisma.embarque.create({ data: { trabajadorId: t.id, fecha: new Date(), estado: 'CERRADO', baseDinero: 0 } })
    const abierto = await testPrisma.responsibilityCase.create({
      data: { embarqueId: e.id, trabajadorId: t.id, tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Sobrante sin explicar: 1 Paca Agua', montoEstimado: 0 },
    })
    const descontado = await testPrisma.responsibilityCase.create({
      data: { embarqueId: e.id, trabajadorId: t.id, tipo: 'DISCREPANCIA_INVENTARIO', descripcion: 'Discrepancia conciliacion: 2 PACA_AGUA × $2.800 = $5.600', montoEstimado: 5600 },
    })
    await new ResolverResponsibilityCaseUseCase().execute({
      caseId: descontado.id, resolucion: 'CON_CARGO', resueltoPorId: adminId, autorizadoPorId: adminId,
    })

    const r = await cargarCasosEmbarque(testPrisma, e.id)

    expect(r.responsibilityCases.map((c) => c.id)).toEqual([abierto.id])
    expect(r.casosResueltos).toHaveLength(1)
    const admin = await testPrisma.user.findUniqueOrThrow({ where: { id: adminId }, select: { nombre: true, username: true } })
    expect(r.casosResueltos[0]).toMatchObject({
      id: descontado.id, estado: 'RESUELTA_CON_CARGO', montoEstimado: 5600, hechoEconomicoTipo: 'DESCUENTO',
      trabajadorNombre: t.nombre, resueltoPorNombre: admin.nombre || admin.username,
    })
    expect(r.casosResueltos[0].resueltoAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })
})
