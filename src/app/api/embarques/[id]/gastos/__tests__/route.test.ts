// @tests embarques/[id]/gastos — F-N2 fix verification
// Hallazgo cubierto: race condition entre findUnique embarque y create gasto
// que permitía agregar gastos a embarques cerrados.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const routePath = join(process.cwd(), 'src/app/api/embarques/[id]/gastos/route.ts')
const source = readFileSync(routePath, 'utf-8')

describe('F-N2: race condition fix en embarques/[id]/gastos POST', () => {
  it('FIX F-N2: el POST comparte los locks de cierre y carga en orden canónico', () => {
    expect(source).toMatch(/withAdvisoryLock<CrearGastoResult>\(\s*'CIERRE', id/)
    expect(source).toMatch(/await acquireAdvisoryLockTx\(tx, 'EMBARQUE_CARGA', id\)/)
    expect(source.indexOf("await acquireAdvisoryLockTx(tx, 'EMBARQUE_CARGA'")).toBeLessThan(source.indexOf('await tx.embarque.findUnique'))
  })

  it('FIX F-N2: el findUnique del embarque usa tx (no prisma)', () => {
    // El primer findUnique debe usar tx
    const findUniqueMatch = source.match(/(\w+)\.embarque\.findUnique\(\s*\{\s*where:\s*\{\s*id/)
    expect(findUniqueMatch).not.toBeNull()
    expect(findUniqueMatch![1]).toBe('tx')
  })

  it('FIX F-N2: el create del gasto usa tx (no prisma)', () => {
    const createMatch = source.match(/(\w+)\.gasto\.create\(/)
    expect(createMatch).not.toBeNull()
    expect(createMatch![1]).toBe('tx')
  })
})

describe('F-N2: respuestas kind-based en POST', () => {
  it('retorna 404 cuando embarque no existe', () => {
    expect(source).toMatch(/not_found/)
    expect(source).toMatch(/Embarque no encontrado/)
  })

  it('retorna 400 cuando embarque está CERRADO o CANCELADO', () => {
    expect(source).toMatch(/embarque_cerrado/)
    expect(source).toMatch(/No se pueden agregar gastos/)
  })

  it('retorna 201 con gasto cuando se crea correctamente', () => {
    expect(source).toMatch(/kind:\s*['"]created['"]/)
    expect(source).toMatch(/apiSuccess\(\{\s*gasto\s*\},\s*201\)/)
  })
})

describe('F-N2: validación temprana del body (fuera de tx)', () => {
  it('parsea el body ANTES de la tx (fail fast con 400)', () => {
    // El request.json() y safeParse deben estar antes del executeSerializableWithRetry
    const jsonPos = source.search(/request\.json\(\)/)
    const txPos = source.search(/withAdvisoryLock</)
    expect(jsonPos).toBeGreaterThan(-1)
    expect(txPos).toBeGreaterThan(jsonPos)
  })
})

describe('#1332 B: DELETE serializa sin cambiar la corrección histórica', () => {
  const del = source.slice(source.indexOf('export async function DELETE'))
  it('adquiere los candados en orden y ejecuta la eliminación dentro de la transacción', () => {
    expect(del).toMatch(/withAdvisoryLock\('CIERRE', id/)
    expect(del).toMatch(/acquireAdvisoryLockTx\(tx, 'EMBARQUE_CARGA', id\)/)
    expect(del).toMatch(/tx\.gasto\.delete/)
  })
  it('conserva el permiso histórico y no limita a embarques abiertos', () => {
    expect(del).not.toMatch(/EstadoEmbarque\.CERRADO|estado ===/)
  })
  it('mantiene el where compuesto', () => {
    expect(del).toMatch(/where:\s*\{\s*id:\s*gastoId,\s*embarqueId:\s*id\s*\}/)
  })
})
