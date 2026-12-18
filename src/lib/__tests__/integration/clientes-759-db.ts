/** Bases desechables exclusivas de #759; nunca resetea la base de la app. */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PrismaClient } from '@prisma/client'

export function urlBase759(tipo: 'implementacion' | 'unificacion') {
  const u = new URL(process.env.DATABASE_URL ?? '')
  if (process.env.NODE_ENV !== 'test' || !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) throw new Error('Pruebas #759: se requiere PostgreSQL local.')
  u.pathname = `/bambu759${tipo}`
  return u.toString()
}
export async function prepararBase759(tipo: 'implementacion' | 'unificacion', sembrar?: (db: PrismaClient) => Promise<void>) {
  const url = urlBase759(tipo)
  const u = new URL(url), nombre = u.pathname.slice(1)
  const adminUrl = new URL(url); adminUrl.pathname = '/postgres'
  const admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } })
  try {
    if (!(await admin.$queryRaw<Array<{ datname: string }>>`SELECT datname FROM pg_database WHERE datname=${nombre}`).length) {
      await admin.$executeRawUnsafe(`CREATE DATABASE "${nombre}"`)
    }
  } finally { await admin.$disconnect() }
  const raiz = resolve(__dirname, '../../../..')
  execFileSync(process.execPath, [resolve(raiz, 'node_modules/prisma/build/index.js'), 'db', 'push', '--force-reset', '--skip-generate'], {
    cwd: raiz, env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe', timeout: 60000,
  })
  const db = new PrismaClient({ datasources: { db: { url } } })
  try { if (sembrar) await sembrar(db) } finally { await db.$disconnect() }
  const sql = readFileSync(resolve(raiz, 'prisma/migrations/20261218_cliente_telefono_unico_759/migration.sql'))
  try {
    execFileSync('psql', [url, '-v', 'ON_ERROR_STOP=1'], { input: sql, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 })
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error
    const contenedor = (u.port || '5432') === '5433' ? 'bambu1029-postgres-1' : 'postgres'
    const puerto = execFileSync('docker', ['port', contenedor, '5432/tcp'], { encoding: 'utf8' })
    if (!puerto.includes(`:${u.port || '5432'}`)) throw new Error('El contenedor no coincide con el puerto de pruebas.')
    execFileSync('docker', ['exec', '-i', contenedor, 'psql', '-U', decodeURIComponent(u.username), '-d', nombre, '-v', 'ON_ERROR_STOP=1'], { input: sql, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 })
  }
}
