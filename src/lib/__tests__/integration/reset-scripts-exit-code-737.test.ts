// #737: los scripts de reset de tests (clean.ts, seed-test.ts y el envoltorio
// reset-locked.ts) salían con código 0 aunque fallaran, así que un reset a
// medias dejaba correr el E2E/integración sobre una base inconsistente.
//
// Esta prueba ejecuta los scripts REALES como procesos (mismo `npx tsx` que usa
// el repo) y comprueba el código de salida del proceso, no un mensaje: es el
// único nivel donde el defecto existía y donde el arreglo se puede medir.
//
// Vive en src/lib/__tests__/integration/ y no en prisma/__tests__/ porque ese
// árbol está excluido del runner por defecto Y del de integración: una prueba
// ahí sería un verde que nunca se ejecuta (ver vitest.config.ts `exclude`).
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const ROOT = resolve(__dirname, '../../../..')

/**
 * Ejecuta un script del repo con un DATABASE_URL explícito y devuelve su
 * código de salida real más la salida combinada, para poder afirmar sobre
 * ambos (el código es el contrato; la salida es el diagnóstico).
 */
function ejecutar(script: string, databaseUrl: string) {
  const r = spawnSync('npx', ['tsx', script], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120_000,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      DIRECT_URL: databaseUrl,
    },
  })
  return {
    status: r.status,
    signal: r.signal,
    salida: `${r.stdout ?? ''}${r.stderr ?? ''}`,
  }
}

// Un destino alcanzable-por-TCP-nadie-escucha hace fallar la conexión de forma
// determinista y rápida, sin depender de credenciales ni de datos de nadie.
// Es el mismo escenario con el que el issue #737 documentó el defecto.
const DSN_INALCANZABLE = 'postgresql://u:p@127.0.0.1:5999/base_que_no_existe'

describe('#737 · los scripts de reset propagan el fallo', () => {
  it('clean.ts sale ≠ 0 cuando no puede limpiar la base', () => {
    const r = ejecutar('prisma/clean.ts', DSN_INALCANZABLE)
    // El código de salida es la afirmación central: antes del arreglo era 0.
    expect(r.status).not.toBe(0)
    // Y no puede seguir afirmando que limpió lo que no limpió.
    expect(r.salida).not.toContain('Database cleaned')
  }, 150_000)

  it('seed-test.ts sale ≠ 0 cuando no puede sembrar la base', () => {
    const r = ejecutar('prisma/seed-test.ts', DSN_INALCANZABLE)
    expect(r.status).not.toBe(0)
    // El seed sólo anuncia el cierre cuando terminó de verdad.
    expect(r.salida).not.toContain('Test seed complete')
  }, 150_000)

  it('reset-locked.ts propaga el código de sus hijos', () => {
    const r = ejecutar('prisma/reset-locked.ts', DSN_INALCANZABLE)
    expect(r.status).not.toBe(0)
    // No debe reportar la duración del reset como si hubiera completado.
    expect(r.salida).not.toMatch(/\[reset\] test: \d+ ms/)
  }, 150_000)

  it('seed.ts (referencia ya correcta) sigue saliendo ≠ 0', () => {
    // Contraste: este script ya hacía `process.exit(1)` antes del arreglo.
    // Si esta prueba alguna vez falla, el patrón de referencia cambió y el
    // resto de las afirmaciones de arriba dejan de tener sentido.
    const r = ejecutar('prisma/seed.ts', DSN_INALCANZABLE)
    expect(r.status).not.toBe(0)
  }, 150_000)
})
