// @tests #714 — la lista única de migraciones SQL crudas (CI y desarrollo local) no se desalinea.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const RAIZ = join(__dirname, '..', '..', '..')
const MIGRACIONES = join(RAIZ, 'prisma', 'migrations')

// Migraciones con objetos que `db push` no crea y que HOY no se aplican en CI ni en local.
// Registradas en #715; al aplicarlas, pasan a scripts/migraciones-sql-crudas.txt.
const EXCLUIDAS_715 = [
  '20260530_add_pg_trgm_search',
  '20260611_add_embarque_legacy_sync_trigger',
  '20260611_add_legacy_sync_trigger',
  '20260612_add_geo_coords',
  '20260614_add_demanda_scoring',
  '20260618_add_import_staging',
]

// #715: migraciones que no se aplican tal cual (no idempotente, o `db push` ya creó la tabla y su
// CHECK nunca se agrega) y cuyos CHECK aplica en su lugar un complemento de scripts/sql-crudas/.
const COMPLEMENTO_715 = 'scripts/sql-crudas/715-checks-dinero.sql'
const CUBIERTAS_POR_COMPLEMENTO = [
  '20260610_add_check_constraints',
  '20261101_pedido_saldo_favor_movimiento',
]

const normalizar = (sql: string) => sql.replace(/"/g, '').replace(/\s+/g, ' ').trim()

const lista = readFileSync(join(RAIZ, 'scripts', 'migraciones-sql-crudas.txt'), 'utf8')
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'))

const RAW = /CHECK|CREATE SEQUENCE|CREATE TRIGGER|CREATE EXTENSION|CREATE (UNIQUE )?INDEX .* WHERE/

describe('migraciones SQL crudas (#714)', () => {
  it('cada entrada existe y no hay duplicados', () => {
    expect(new Set(lista).size).toBe(lista.length)
    for (const n of lista) {
      const ruta = n.startsWith('scripts/sql-crudas/') ? join(RAIZ, n) : join(MIGRACIONES, n, 'migration.sql')
      expect(existsSync(ruta), n).toBe(true)
    }
  })

  it('toda migración con objetos crudos está en la lista o excluida con #715', () => {
    const pendientes = readdirSync(MIGRACIONES)
      .filter((n) => existsSync(join(MIGRACIONES, n, 'migration.sql')))
      .filter((n) => RAW.test(readFileSync(join(MIGRACIONES, n, 'migration.sql'), 'utf8')))
      .filter((n) => !lista.includes(n) && !EXCLUIDAS_715.includes(n) && !CUBIERTAS_POR_COMPLEMENTO.includes(n))
    expect(pendientes).toEqual([])
  })

  it('#715: el complemento está en la lista y repite cada CHECK de las migraciones que cubre, con la misma regla', () => {
    expect(lista).toContain(COMPLEMENTO_715)
    const complemento = normalizar(readFileSync(join(RAIZ, COMPLEMENTO_715), 'utf8'))
    for (const m of CUBIERTAS_POR_COMPLEMENTO) {
      expect(lista, m).not.toContain(m)
      const sql = readFileSync(join(MIGRACIONES, m, 'migration.sql'), 'utf8')
      const checks = [...sql.matchAll(/CONSTRAINT\s+"?(chk_\w+)"?\s+CHECK\s*\((.+?)\)\s*(?:NOT VALID)?\s*[,;\n]/g)]
      expect(checks.length, m).toBeGreaterThan(0)
      for (const [, nombre, expr] of checks) {
        expect(complemento, `${m}: ${nombre}`).toContain(`'${nombre}', '${normalizar(expr)}'`)
      }
    }
  })

  it('una excluida no está también en la lista', () => {
    expect(EXCLUIDAS_715.filter((n) => lista.includes(n))).toEqual([])
  })

  it('ci.yml usa el script y no copia psql de migraciones', () => {
    const ci = readFileSync(join(RAIZ, '.github', 'workflows', 'ci.yml'), 'utf8')
    expect(ci).toContain('bash scripts/aplicar-migraciones-sql-crudas.sh')
    expect(ci).not.toMatch(/psql .*prisma\/migrations\//)
  })
})
