/** #755: censo → revisión del archivo privado → comprobación → aplicación explícita. */
import { PrismaClient } from '@prisma/client'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import {
  ConciliacionGastosError, conciliarGastosHistoricos, identidadConexionGastos,
  prepararGastosHistoricos,
} from '../src/lib/gastos-historicos-755'

const ayuda = `Conciliación histórica de medios #755 (ejecutar desde el repositorio)
  --plan --corte ISO --out /ruta/privada/plan.json   Solo lectura; archivo privado nuevo
  --check /ruta/privada/plan.json --sha256 HASH --actor ID   Solo validación
  --apply /ruta/privada/plan.json --sha256 HASH --actor ID --autorizacion REFERENCIA
La aplicación requiere autorización de producción aparte. No modifica cierres ni importes.
El corte se refiere a createdAt, nunca a la fecha efectiva del gasto.`

function rutaPrivada(archivo: string, nuevo: boolean) {
  const raiz = realpathSync(resolve(__dirname, '..'))
  const destino = nuevo ? resolve(realpathSync(dirname(resolve(archivo))), basename(archivo)) : realpathSync(archivo)
  if (destino === raiz || destino.startsWith(raiz + sep)) {
    throw new ConciliacionGastosError('El archivo con IDs debe guardarse fuera del repositorio')
  }
  // También proteger otros checkouts: no basta con salir de este repositorio.
  for (let carpeta = dirname(destino); ; carpeta = dirname(carpeta)) {
    if (existsSync(resolve(carpeta, '.git'))) throw new ConciliacionGastosError('El archivo con IDs debe guardarse fuera del repositorio')
    if (dirname(carpeta) === carpeta) break
  }
  return destino
}

async function main() {
  const { values: v } = parseArgs({ options: {
    help: { type: 'boolean' }, plan: { type: 'boolean' }, corte: { type: 'string' }, out: { type: 'string' },
    check: { type: 'string' }, apply: { type: 'string' }, sha256: { type: 'string' },
    actor: { type: 'string' }, autorizacion: { type: 'string' },
  }, strict: true, allowPositionals: false })
  if (v.help) { console.log(ayuda); return }
  if ([v.plan, v.check, v.apply].filter(Boolean).length !== 1) throw new ConciliacionGastosError(ayuda)
  if (!process.env.DATABASE_URL) throw new ConciliacionGastosError('Falta configurar DATABASE_URL')
  const conexion = identidadConexionGastos(process.env.DATABASE_URL)
  if (v.plan && (!v.corte || !v.out || v.actor || v.sha256 || v.autorizacion)) throw new ConciliacionGastosError(ayuda)
  if (!v.plan && (v.corte || v.out || !v.actor || !v.sha256 || (v.apply && !v.autorizacion?.trim()))) throw new ConciliacionGastosError(ayuda)
  if (v.check && v.autorizacion) throw new ConciliacionGastosError('La comprobación no aplica una autorización de escritura')
  const db = new PrismaClient()
  try {
    if (v.plan) {
      const destino = rutaPrivada(v.out!, true)
      const { plan, excluidos } = await prepararGastosHistoricos(db, conexion, v.corte!)
      const contenido = JSON.stringify(plan, null, 2) + '\n'
      // No sobrescribir una lista que ya fue revisada. Nunca crearla en Git.
      writeFileSync(destino, contenido, { flag: 'wx', mode: 0o600 })
      console.log(JSON.stringify({ modo: 'CENSO_SIN_ESCRITURAS', candidatos: plan.gastos.length, excluidos,
        sha256: createHash('sha256').update(contenido).digest('hex') }))
      return
    }
    const contenido = readFileSync(rutaPrivada(v.check || v.apply!, false))
    if (createHash('sha256').update(contenido).digest('hex') !== v.sha256) throw new ConciliacionGastosError('El archivo no coincide con el hash revisado')
    const entrada: unknown = JSON.parse(contenido.toString('utf8'))
    const resultado = await conciliarGastosHistoricos(db, entrada, {
      conexion, usuarioId: v.actor!, soloValidar: !v.apply, autorizacion: v.autorizacion,
    })
    console.log(JSON.stringify(resultado))
  } finally {
    await db.$disconnect()
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof ConciliacionGastosError ? error.message
    : 'No se completó la operación. Revise el plan, sus parámetros y el acceso a PostgreSQL.')
  process.exitCode = 1
})
