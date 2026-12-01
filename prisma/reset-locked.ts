import { prisma, clean } from './reset-clean'
import { seedTest } from './seed-test'

// Playwright workers are separate OS processes; with workers>1, two
// different describe blocks' beforeAll/beforeEach hooks can both call
// resetDatabase()/resetTestDatabase() at close to the same instant. The clean
// runs unlocked TRUNCATEs across ~50 tables — an unlocked concurrent
// clean+seed from another process can interleave with this one (partial
// TRUNCATE from worker B landing between two of worker A's inserts, etc.).
//
// A Postgres session-level advisory lock, held for the *combined*
// clean+seed sequence, serializes these calls across workers/processes so
// only one reset runs against the shared DB at a time. This does NOT
// eliminate the (separate, larger) risk that any single reset invalidates
// every currently-active session cluster-wide by truncating `SesionActiva`
// — see AGENTS.md Known Issue #20 — it only prevents resets from corrupting
// each other.
const LOCK_KEY = 847362951

// #743: el reset corría como DOS procesos (`npx tsx clean.ts` y luego
// `npx tsx seed-test.ts`) mediante spawnSync. Medido en el CI (302 resets, run
// 46712234733): media 3912 ms por reset. El desglose local mostró que ~2,1 s de
// esos ~6,7 s locales eran puro arranque de procesos (1,0 s de `npx` + ~0,5 s de
// cargar Prisma, dos veces), no trabajo útil. Ahora las dos fases corren en
// ESTE proceso, con un solo PrismaClient y con la salida visible tal cual (antes
// se capturaba y se filtraba con RELEVANTE por el ruido, que sólo existía
// porque clean.ts imprimía una línea por tabla).
//
// Lo que NO cambia: el lock de sesión sigue cubriendo el par completo, cada
// fallo sigue saliendo ≠ 0 (#737), y el guard de base local del seed sigue
// ejecutándose antes de sembrar.
async function main() {
  const modo = process.argv[2] === 'full' ? 'full' : 'test'

  const inicio = Date.now()
  await prisma.$executeRawUnsafe(`SELECT pg_advisory_lock(${LOCK_KEY})`)
  const esperaLock = Date.now() - inicio
  try {
    await clean()
    if (modo === 'full') {
      // `full` siembra el seed de desarrollo. Se mantiene como proceso aparte a
      // propósito: seed.ts tiene su propio guard y su propio ciclo de vida, y
      // sólo lo usa resetDatabase() (unos pocos specs).
      const { spawnSync } = await import('child_process')
      const r = spawnSync('npx tsx prisma/seed.ts', { shell: true, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
      if (r.status !== 0) {
        process.stderr.write(`${r.stdout ?? ''}${r.stderr ?? ''}`)
        throw new Error(`[reset] seed terminó con código ${r.status ?? `señal ${r.signal}`}`)
      }
    } else {
      await seedTest()
    }
    console.log(`[reset] ${modo}: ${Date.now() - inicio} ms (espera del lock: ${esperaLock} ms)`)
  } finally {
    await prisma.$executeRawUnsafe(`SELECT pg_advisory_unlock(${LOCK_KEY})`)
  }
}

main()
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
