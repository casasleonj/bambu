/**
 * Lint 0011 de Supabase sobre la función del trigger de #755. Ejecuta la migración real dos
 * veces (idempotencia) y prueba que, con search_path vacío, la función sigue bloqueando
 * UPDATE y DELETE con el mismo mensaje. Usa una tabla TEMPORAL dentro de una transacción
 * que se revierte: no toca "CorreccionGasto" ni registros de la empresa.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { testPrisma, disconnect } from './setup'

const migracion = readFileSync(resolve(
  process.cwd(), 'prisma/migrations/20261222_fijar_search_path_correccion_gasto_755/migration.sql',
), 'utf8')

const MENSAJE = 'Las correcciones de gastos son inmutables; registre una nueva revisión'
const REVERTIR = new Error('revertir-prueba')

describe('#755 · search_path fijo en correccion_gasto_inmutable_755', () => {
  afterAll(async () => { await disconnect() })

  it('la migración deja search_path vacío y el trigger sigue impidiendo cambios', async () => {
    const resultado = testPrisma.$transaction(async tx => {
      await tx.$executeRawUnsafe(migracion)
      await tx.$executeRawUnsafe(migracion) // idempotencia

      const [fn] = await tx.$queryRawUnsafe<Array<{ proconfig: string[] | null }>>(`
        SELECT p.proconfig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'correccion_gasto_inmutable_755'
      `)
      expect(fn.proconfig).toEqual(['search_path=""'])

      // El trigger real sigue conectado a la tabla real.
      const triggers = await tx.$queryRawUnsafe<Array<{ tgname: string }>>(`
        SELECT t.tgname FROM pg_trigger t
        WHERE t.tgrelid = 'public."CorreccionGasto"'::regclass
          AND t.tgfoid = 'public.correccion_gasto_inmutable_755'::regproc
      `)
      expect(triggers.map(t => t.tgname)).toEqual(['CorreccionGasto_inmutable'])

      // La misma función, invocada con el search_path ya fijado, sobre una tabla temporal.
      await tx.$executeRawUnsafe(`CREATE TEMP TABLE correccion_sp (id int PRIMARY KEY, v int) ON COMMIT DROP`)
      await tx.$executeRawUnsafe(`INSERT INTO correccion_sp VALUES (1, 1)`)
      await tx.$executeRawUnsafe(`
        CREATE TRIGGER correccion_sp_inmutable BEFORE UPDATE OR DELETE ON correccion_sp
        FOR EACH ROW EXECUTE FUNCTION public.correccion_gasto_inmutable_755()
      `)
      for (const sentencia of ['UPDATE correccion_sp SET v = 2', 'DELETE FROM correccion_sp']) {
        await tx.$executeRawUnsafe('SAVEPOINT intento')
        await expect(tx.$executeRawUnsafe(sentencia)).rejects.toThrow(MENSAJE)
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT intento')
      }
      const [fila] = await tx.$queryRawUnsafe<Array<{ v: number }>>(`SELECT v FROM correccion_sp WHERE id = 1`)
      expect(fila.v).toBe(1)

      throw REVERTIR // nada de esta transacción queda escrito
    }, { timeout: 30000 })
    await expect(resultado).rejects.toBe(REVERTIR)
  })
})
