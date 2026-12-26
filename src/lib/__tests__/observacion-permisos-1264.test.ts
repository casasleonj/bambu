// @tests #1264 — permisos y fugas de la nota/referencia: comprobaciones de ruta/fuente (sin PostgreSQL) al estilo de
// cierre-dia/__tests__/route.test.ts, más funciones puras de permiso y proyección. La verificación con la API/servidor
// real (rol no autorizado no recibe `observacion`, notas de pago ni `nominaId`; `POST /api/cierre` 201 sin
// `observacion`; `GET /api/nomina` con/403; comisiones lista/detalle; `reporte` JSON sin `nominaId` ni notas) es la
// matriz de QA; estas pruebas fijan la forma del código y la lógica pura.
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { gastosConReferencia, gastosDeReporte, gastosSinReferencia, idsGastosReporte, leerObservacionesComisionCaja, leerObservacionesNominaCaja, puedeLeerObservaciones } from '@/lib/observacion-pago'

const fuente = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf-8')

describe('#1264 · helpers puros de permiso y proyección', () => {
  it('solo ADMIN y CONTADOR leen observaciones', () => {
    expect(puedeLeerObservaciones('ADMIN')).toBe(true)
    expect(puedeLeerObservaciones('CONTADOR')).toBe(true)
    expect(puedeLeerObservaciones('ASISTENTE')).toBe(false)
    expect(puedeLeerObservaciones('REPARTIDOR')).toBe(false)
    expect(puedeLeerObservaciones('SELLADOR')).toBe(false)
    expect(puedeLeerObservaciones(undefined)).toBe(false)
    expect(puedeLeerObservaciones('')).toBe(false)
  })

  it('solicita exclusivamente los IDs canónicos y mantiene dos notas del mismo trabajador como pagos distintos', async () => {
    const findMany = vi.fn().mockResolvedValue([
      { id: 'pago-b', observacion: 'Pago de otra jornada' },
      { id: 'pago-a', observacion: 'Pago de esta jornada' },
      { id: 'pago-vacio', observacion: '  ' },
    ])
    const prisma = { pagoComisionRepartidor: { findMany } as unknown as Parameters<typeof leerObservacionesComisionCaja>[0]['pagoComisionRepartidor'] }
    expect(await leerObservacionesComisionCaja(prisma, [{ id: 'pago-a' }, { id: 'pago-b' }, { id: 'pago-a' }, { id: 'pago-vacio' }])).toEqual([
      { pagoId: 'pago-b', observacion: 'Pago de otra jornada' },
      { pagoId: 'pago-a', observacion: 'Pago de esta jornada' },
    ])
    expect(findMany).toHaveBeenCalledWith({
      where: { id: { in: ['pago-a', 'pago-b', 'pago-vacio'] }, observacion: { not: null } },
      select: { id: true, observacion: true },
    })
    expect(await leerObservacionesComisionCaja(prisma, [])).toEqual([])
    expect(findMany).toHaveBeenCalledTimes(1)
  })

  it('gastosSinReferencia quita `nominaId` sin alterar el resto de la fila', () => {
    const filas = gastosSinReferencia([
      { id: 'g1', descripcion: 'Pago nómina', monto: 100, nominaId: 'n1' },
      { id: 'g2', descripcion: 'Gasolina', monto: 50 },
    ])
    expect(filas[0]).toEqual({ id: 'g1', descripcion: 'Pago nómina', monto: 100, nominaId: undefined })
    expect(filas[1].nominaId).toBeUndefined()
    expect(filas).toHaveLength(2)
  })
})

describe('#1264 · /api/cierre/last no expone la observación ni el reporte', () => {
  const src = fuente('src/app/api/cierre/last/route.ts')
  it('consulta CierreDia con select de solo fecha', () => {
    expect(src).toMatch(/cierreDia\.findFirst\(\{[\s\S]*?select:\s*\{\s*fecha:\s*true\s*\}/)
    expect(src).not.toMatch(/cierreDia\.findFirst\(\{\s*orderBy:[^}]*\}\)/)
  })
})

describe('#1264 · /api/cierre-dia no expone la observación ni el reporte', () => {
  const src = fuente('src/app/api/cierre-dia/route.ts')
  it('el GET sigue sin escribir y usa select explícito sin observacion ni reporte', () => {
    expect(src).toMatch(/requireAuth\(\)/)
    expect(src).not.toMatch(/cierreDia\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/)
    expect(src).toMatch(/cierreDia\.findMany\(\{[\s\S]*?select:\s*\{/)
    const select = src.match(/cierreDia\.findMany\(\{[\s\S]*?select:\s*\{([\s\S]*?)\},\s*\}\)/)![1]
    expect(select).not.toMatch(/\bobservacion\b/)
    expect(select).not.toMatch(/\breporte\b/)
  })
})

describe('#1264 · GET /api/cierre filtra por rol en ambas ramas (sin 403 nuevo)', () => {
  const src = fuente('src/app/api/cierre/route.ts')
  it('solo ADMIN/CONTADOR reciben la nota general y las lecturas aparte', () => {
    expect(src).toMatch(/puedeLeerObservaciones\(/)
    expect(src).toMatch(/leeNotas/)
    // Rama CERRADO: la observación general solo con leeNotas.
    expect(src).toMatch(/leeNotas && cierreExistente\.observacion \? \{ observacion: cierreExistente\.observacion \}/)
    // Rama día abierto: lectura aparte solo con leeNotas, fuera de comisionesAuto/pagosCaja.
    expect(src).toMatch(/leeNotas \? \{ observacionesComision, observacionesNomina \} : \{\}/)
    // Día abierto: gastosDelDia sin nominaId para roles no autorizados.
    expect(src).toMatch(/leeNotas\s*\?\s*resumen\.cierre\s*:\s*\{[\s\S]*?gastosSinReferencia\(/)
    // GET no añade un 403 nuevo: sigue con requireAuth y el filtro es por campos.
    expect(src).not.toMatch(/requireRole\(\['ADMIN', 'CONTADOR'\]\)[\s\S]{0,200}export async function GET/)
  })

  it('las notas de pago no viajan en PagoComisionCaja/comisionesDelCierre (insumo del imprimible)', () => {
    const comision = fuente('src/lib/comision-pagada.ts')
    expect(comision).not.toMatch(/observacion/)
    // La lectura de comisión en `GET /api/cierre` se hace en una consulta aparte.
    expect(src).toMatch(/leeNotas \? await leerObservacionesComisionCaja\(prisma, pagosComisionActuales\.pagos\)/)
    expect(src).toMatch(/leeNotas \? await leerObservacionesComisionCaja\(prisma, resumen\.cierre\.comisionesAuto\?\.pagosCaja \?\? \[\]\)/)
    expect(fuente('src/app/(app)/cierre/reporte/page.tsx')).not.toMatch(/observacionesComision/)
    expect(fuente('src/app/api/cierre/reporte-jefes/pdf/route.ts')).not.toMatch(/leerObservacionesComisionCaja/)
  })
})

describe('#1264 · POST /api/cierre: 201 sin observación y snapshot `reporte` sin nominaId ni nota', () => {
  const src = fuente('src/app/api/cierre/route.ts')
  it('la respuesta del POST omite la observación', () => {
    expect(src).toMatch(/apiSuccess\(\{ cierre: \{ \.\.\.cierre, observacion: undefined \} \}, 201\)/)
  })
  it('el snapshot `reporte` usa gastosDelDia sin nominaId y la nota va en columna, no en el JSON', () => {
    expect(src).toMatch(/const resumenParaReporte = \{[\s\S]*?gastosDelDia: gastosSinReferencia\(resumen\.gastosDelDia\)/)
    expect(src).toMatch(/reporte: JSON\.parse\(JSON\.stringify\(reporteData\)\)[\s\S]{0,200}?observacion: parsed\.data\.observacion \?\? null/)
    // La nota no se inyecta dentro de reporteData.
    const reporteData = src.match(/const reporteData = \{[\s\S]*?\n        \}/)![0]
    expect(reporteData).not.toMatch(/observacion/)
  })
  it('la auditoría del cierre solo registra presencia, no el texto', () => {
    expect(src).toMatch(/observacionPresente: nuevoCierre\.observacion !== null/)
  })
})

describe('#1264 · GET /api/nomina (opción b) y comisiones: lista sin nota, detalle con nota', () => {
  it('/api/nomina exige ADMIN/CONTADOR y no filtra la columna (opción b)', () => {
    const src = fuente('src/app/api/nomina/route.ts')
    expect(src).toMatch(/export async function GET[\s\S]{0,300}requireRole\(\['ADMIN', 'CONTADOR'\]\)/)
    expect(src).toMatch(/include: \{ trabajador: true \}/)
    expect(src).toMatch(/nominas\.map\(\(n\) => \(\{ \.\.\.n,/)
  })
  it('/api/nomina/comisiones exige ADMIN/CONTADOR (403 al resto vía requireRole real)', () => {
    const src = fuente('src/app/api/nomina/comisiones/route.ts')
    expect(src).toMatch(/requireRole\(\['ADMIN', 'CONTADOR'\], session\)/)
  })
  it('la observación solo se lee en el detalle de comisiones, no en la lista paginada', () => {
    const src = fuente('src/lib/nomina-historial-comisiones.ts')
    expect(src).toMatch(/leerPagos\(tx: Tx, where: Prisma\.PagoComisionRepartidorWhereInput, conObservacion = false\)/)
    expect(src).toMatch(/\.\.\.\(conObservacion \? \{ observacion: p\.observacion \?\? null \} : \{\}\)/)
    // La lista llama con el valor por defecto (sin observación); el detalle pasa `true`.
    expect(src).toMatch(/leerHistorialComisiones[\s\S]*?leerPagos\(tx, \{[\s\S]*?\}\)/m)
    expect(src).not.toMatch(/leerHistorialComisiones[\s\S]{0,400}leerPagos\(tx, \{[^}]*\},\s*true\)/)
    expect(src).toMatch(/leerDetalleHistorialComision[\s\S]*?leerPagos\(tx, whereJornada\(grupo\), true\)/)
  })
})

describe('#1264 · comisión y sueldo: auditoría solo con presencia y dedupe compatible', () => {
  it('el pago de comisión registra observacionPresente y no el texto', () => {
    const src = fuente('src/app/api/nomina/dia/pagar/route.ts')
    expect(src).toMatch(/observacionPresente: pago\.observacion !== null/)
    const audit = src.match(/logAudit\(\{[\s\S]*?\}, tx\)/)![0]
    expect(audit).not.toMatch(/observacion:\s*(pago|observacion|parsed)/)
  })
  it('la rama `previo` compara la observación solo si viene definida y canonizada', () => {
    const src = fuente('src/app/api/nomina/dia/pagar/route.ts')
    expect(src).toMatch(/observacion !== undefined && \(previo\.observacion \?\? null\) !== observacion/)
  })
  it('el sueldo escribe la observación en el updateMany atómico PENDIENTE→PAGADA', () => {
    const src = fuente('src/app/api/nomina/[id]/route.ts')
    expect(src).toMatch(/updateMany\(\{\s*where: \{ id, estado: 'PENDIENTE' \},[\s\S]{0,400}?observacion: observacion \?\? null/)
    expect(src).toMatch(/observacionPresente: result\.nomina\.observacion !== null/)
  })
})

describe('#1264 · cierre CERRADO (H1): nota del sueldo reconstruida en la respuesta de Gastos', () => {
  it('leerObservacionesNominaCaja solo lee gastos con nominaId y nóminas con nota; no toca reversión ni otros', async () => {
    const gastoFind = vi.fn().mockResolvedValue([
      { id: 'g1', nominaId: 'n1' },
      { id: 'g-rev', nominaId: null },
    ])
    const nominaFind = vi.fn().mockResolvedValue([
      { id: 'n1', observacion: '  Nota de sueldo QA  ' },
      { id: 'n2', observacion: '   ' },
    ])
    const prisma = {
      gasto: { findMany: gastoFind } as unknown as Parameters<typeof leerObservacionesNominaCaja>[0]['gasto'],
      nomina: { findMany: nominaFind } as unknown as Parameters<typeof leerObservacionesNominaCaja>[0]['nomina'],
    }
    const r = await leerObservacionesNominaCaja(prisma, [{ id: 'g1' }, { id: 'g-rev' }, { id: 'g1' }])
    expect(gastoFind).toHaveBeenCalledWith({
      where: { id: { in: ['g1', 'g-rev'] }, nominaId: { not: null } },
      select: { id: true, nominaId: true },
    })
    expect(nominaFind).toHaveBeenCalledWith({
      where: { id: { in: ['n1'] }, observacion: { not: null } },
      select: { id: true, observacion: true },
    })
    expect(r.observaciones).toEqual([{ nominaId: 'n1', observacion: '  Nota de sueldo QA  ' }])
    expect(r.porGasto).toEqual({ g1: 'n1' })
    expect(r.porGasto['g-rev']).toBeUndefined()
    // Sin gastos no consulta nada.
    gastoFind.mockClear(); nominaFind.mockClear()
    expect(await leerObservacionesNominaCaja(prisma, [])).toEqual({ observaciones: [], porGasto: {} })
    expect(gastoFind).not.toHaveBeenCalled()
  })

  it('gastosConReferencia reinyecta nominaId solo en la copia de respuesta y deja intacto el resto e histórico', () => {
    const snapshot = [
      { id: 'g1', descripcion: 'Pago nómina', monto: 100, categoria: 'NOMINA' },
      { id: 'g-rev', descripcion: 'Reversión nómina anulada', monto: -100, categoria: 'OTRO' },
    ]
    const copia = gastosConReferencia(snapshot, { g1: 'n1' })
    expect(copia[0]).toEqual({ id: 'g1', descripcion: 'Pago nómina', monto: 100, categoria: 'NOMINA', nominaId: 'n1' })
    expect(copia[1]).toEqual(snapshot[1])
    expect('nominaId' in snapshot[0]).toBe(false)
  })

  it('adversarial: gasto válido + legado sin `id`/sin nota -> ambos visibles para privilegiados y no privilegiados; snapshot e importes intactos', () => {
    const snapshot = [
      { id: 'g1', descripcion: 'Pago nómina', monto: 100, categoria: 'NOMINA' },
      { monto: 200, descripcion: 'histórico' },
    ]
    // Lookup solo por filas con id string; el legado sin id no entra a la consulta ni se borra de la respuesta.
    expect(idsGastosReporte(snapshot)).toEqual([{ id: 'g1' }])
    expect(gastosDeReporte({ gastosDelDia: snapshot })).toEqual(snapshot)
    const priv = gastosConReferencia(snapshot, { g1: 'n1' })
    expect(priv).toHaveLength(2)
    expect(priv[0]).toEqual({ id: 'g1', descripcion: 'Pago nómina', monto: 100, categoria: 'NOMINA', nominaId: 'n1' })
    expect(priv[1]).toEqual(snapshot[1])
    const noPriv = gastosConReferencia(snapshot, {})
    expect(noPriv).toEqual(snapshot)
    // El snapshot original no cambia (ni nominaId ni filas).
    expect(snapshot).toEqual([
      { id: 'g1', descripcion: 'Pago nómina', monto: 100, categoria: 'NOMINA' },
      { monto: 200, descripcion: 'histórico' },
    ])
  })

  it('GET /api/cierre rama CERRADO reconstruye la nota solo para ADMIN/CONTADOR y no escribe el snapshot', () => {
    const src = fuente('src/app/api/cierre/route.ts')
    const cerrado = src.slice(src.indexOf("if (cierreExistente?.reporte)"), src.indexOf('const resumen = await prisma.$transaction'))
    expect(cerrado).toMatch(/leeNotas && gastosGuardados[\s\S]{0,160}leerObservacionesNominaCaja\(prisma, idsGastosReporte\(gastosGuardados\)\)/)
    expect(cerrado).toMatch(/leeNotas && notasNominaCerrado && gastosGuardados[\s\S]{0,200}gastosConReferencia\(gastosGuardados, notasNominaCerrado\.porGasto\), observacionesNomina: notasNominaCerrado\.observaciones/)
    expect(cerrado).not.toMatch(/cierreDia\.(update|updateMany|upsert)\(/)
    expect(cerrado).not.toMatch(/observacion:\s*parsed/)
  })

  it('gastosDeReporte devuelve la lista completa tal cual (no filtra filas sin id) y null si no hay lista', () => {
    expect(gastosDeReporte({ gastosDelDia: [{ id: 'g1' }, { sin: 'id' }] })).toEqual([{ id: 'g1' }, { sin: 'id' }])
    expect(gastosDeReporte({ gastosPorCategoria: [] })).toBeNull()
    expect(gastosDeReporte(null)).toBeNull()
    expect(gastosDeReporte({ gastosDelDia: 'x' })).toBeNull()
  })

  it('el snapshot `reporte` sigue guardando gastosDelDia sin nominaId (no se escribe la referencia ni la nota)', () => {
    const src = fuente('src/app/api/cierre/route.ts')
    expect(src).toMatch(/const resumenParaReporte = \{[\s\S]*?gastosDelDia: gastosSinReferencia\(resumen\.gastosDelDia\)/)
    expect(src).toMatch(/reporte: JSON\.parse\(JSON\.stringify\(reporteData\)\)/)
  })
})
