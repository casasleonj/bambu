// @tests Asesor de seguridad de Supabase (lint 0011 function_search_path_mutable).
// Recorre las migraciones en orden y reconstruye, por función de `public`, si su última
// definición deja el search_path fijo (SET search_path en el CREATE o un ALTER FUNCTION
// posterior). CREATE OR REPLACE sin SET reinicia la configuración, como en PostgreSQL.
// Así un CREATE FUNCTION nuevo sin search_path falla aquí antes de llegar a producción.
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const RAIZ = resolve(__dirname, '../../..')
const DIR_MIGRACIONES = resolve(RAIZ, 'prisma/migrations')

function migracionesEnOrden(): Array<{ nombre: string; sql: string }> {
  return readdirSync(DIR_MIGRACIONES, { withFileTypes: true })
    .filter(d => d.isDirectory() && existsSync(resolve(DIR_MIGRACIONES, d.name, 'migration.sql')))
    .map(d => d.name)
    .sort()
    .map(nombre => ({ nombre, sql: readFileSync(resolve(DIR_MIGRACIONES, nombre, 'migration.sql'), 'utf8') }))
}

/** Quita comentarios de línea `--` (fuera de cuerpos no importa: solo afinamos cabeceras). */
function sinComentarios(sql: string): string {
  return sql.replace(/--[^\n]*/g, '')
}

/** Nombre de una función de `public` (sin esquema o con `public.`), o null si es de otro esquema. */
function nombrePublico(crudo: string): string | null {
  const limpio = crudo.replace(/"/g, '').trim().toLowerCase()
  const partes = limpio.split('.')
  if (partes.length === 1) return partes[0]
  return partes[0] === 'public' ? partes[1] : null
}

const NOMBRE = String.raw`((?:"[^"]+"|[A-Za-z_][\w$]*)(?:\s*\.\s*(?:"[^"]+"|[A-Za-z_][\w$]*))?)`

// Creadas por migraciones de 2026-05/06 pero ya no existen en producción ni en la base de CI
// (no están en scripts/migraciones-sql-crudas.txt). Se retiraron fuera del historial de Prisma;
// verificado en el catálogo de producción (solo lectura) el 2026-12-22. No reactivar.
const RETIRADAS_FUERA_DE_MIGRACIONES = new Set([
  'search_negocios',
  'search_facturas',
  'sync_embarque_legacy_columns',
  'sync_pedido_legacy_columns',
])

type Estado =Map<string, { fijo: boolean; migracion: string }>

function estadoSearchPath(migraciones: Array<{ nombre: string; sql: string }>): Estado {
  const estado: Estado = new Map()
  // Un solo recorrido ordenado por posición para respetar el orden dentro de cada archivo.
  const re = new RegExp(
    String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${NOMBRE}\s*\(` +
    String.raw`|ALTER\s+FUNCTION\s+${NOMBRE}\s*\([^)]*\)\s*(SET|RESET)\s+search_path` +
    String.raw`|DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?${NOMBRE}`,
    'gi',
  )
  for (const { nombre, sql } of migraciones) {
    const texto = sinComentarios(sql)
    for (const m of texto.matchAll(re)) {
      if (m[1]) {
        const fn = nombrePublico(m[1])
        if (!fn) continue
        // Cabecera: desde el nombre hasta el AS que abre el cuerpo ($tag$ o comilla).
        const resto = texto.slice((m.index ?? 0) + m[0].length)
        const fin = resto.search(/\bAS\s+(\$[\w]*\$|')/i)
        const cabecera = fin >= 0 ? resto.slice(0, fin) : resto
        // Atributos también pueden ir tras el cuerpo: `AS $$...$$ LANGUAGE x SET search_path = ...;`
        let cola = ''
        const tag = fin >= 0 ? resto.slice(fin).match(/^AS\s+(\$[\w]*\$)/i)?.[1] : undefined
        if (tag) {
          const despuesAs = resto.slice(fin).indexOf(tag) + tag.length
          const cierre = resto.slice(fin + despuesAs).indexOf(tag)
          if (cierre >= 0) {
            const trasCuerpo = resto.slice(fin + despuesAs + cierre + tag.length)
            cola = trasCuerpo.slice(0, Math.max(0, trasCuerpo.indexOf(';')))
          }
        }
        estado.set(fn, { fijo: /\bSET\s+search_path\b/i.test(cabecera + ' ' + cola), migracion: nombre })
      } else if (m[2]) {
        const fn = nombrePublico(m[2])
        if (!fn) continue
        const previo = estado.get(fn)
        if (previo) estado.set(fn, { fijo: m[3].toUpperCase() === 'SET', migracion: nombre })
      } else if (m[4]) {
        const fn = nombrePublico(m[4])
        if (fn) estado.delete(fn)
      }
    }
  }
  return estado
}

describe('search_path fijo en las funciones de public (lint 0011)', () => {
  it('el analizador entiende CREATE, ALTER posterior, CREATE OR REPLACE sin SET y DROP', () => {
    const estado = estadoSearchPath([
      { nombre: '1', sql: `CREATE FUNCTION "a"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN END $$;
        CREATE OR REPLACE FUNCTION public.b() RETURNS int LANGUAGE sql SET search_path = '' AS $q$ SELECT 1 $q$;
        CREATE FUNCTION c() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql SET search_path = pg_catalog;
        CREATE FUNCTION otro.d() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;
        CREATE FUNCTION e() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;` },
      { nombre: '2', sql: `ALTER FUNCTION public.a() SET search_path = '';
        CREATE OR REPLACE FUNCTION b() RETURNS int LANGUAGE sql AS $$ SELECT 2 $$;
        DROP FUNCTION IF EXISTS e();` },
    ])
    expect(estado.get('a')?.fijo).toBe(true)
    expect(estado.get('b')?.fijo).toBe(false) // CREATE OR REPLACE sin SET lo reinicia
    expect(estado.get('c')?.fijo).toBe(true)
    expect(estado.has('d')).toBe(false) // otro esquema: fuera del lint de public
    expect(estado.has('e')).toBe(false)
  })

  it('ninguna función de public queda con search_path mutable al final de las migraciones', () => {
    const mutables = [...estadoSearchPath(migracionesEnOrden())]
      .filter(([fn, v]) => !v.fijo && !RETIRADAS_FUERA_DE_MIGRACIONES.has(fn))
      .map(([fn, v]) => `${fn} (última definición en ${v.migracion})`)
    expect(mutables).toEqual([])
  })
})
