// #896 — feedback de borrador separado de una certificación de CI.
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// #896/#1023 — Un borrador diferido nunca certifica nada: el E2E completo corre SIEMPRE al
// pasar a «Ready for review» (planCI no difiere ese evento) y el gate falla a propósito en
// borrador. Por eso el borrador puede diferir el E2E largo para cualquier diff de archivos
// normales (decisión del PO, 2026-11-25; patrón habitual de la comunidad: comprobaciones
// rápidas en borrador y suite completa al salir de él).
// Se mantiene el E2E completo en borrador cuando el diff es estructuralmente dudoso (renombres,
// copias, symlinks, cambios de modo) o toca la maquinaria que define qué significa «pasar»:
// un error ahí debe verse antes de pasar a listo.
const MAQUINARIA_DEL_GATE = ['.github/workflows/ci.yml', 'scripts/ci/', 'scripts/__tests__/clasificar-cambios.test.ts']

function esMaquinariaDelGate(ruta) {
  const p = ruta.toLowerCase() // insensible a mayúsculas: en un FS case-insensitive es el mismo archivo
  return MAQUINARIA_DEL_GATE.some(m => (m.endsWith('/') ? p.startsWith(m) : p === m))
}

export function diffAptoBorrador(entradas) {
  if (!Array.isArray(entradas) || entradas.length === 0) return false
  return entradas.every(e => {
    if (!e || e.invalida || typeof e.ruta !== 'string' || !['A', 'M', 'D'].includes(e.estado)) return false
    const modos = { A: ['000000', '100644'], M: ['100644', '100644'], D: ['100644', '000000'] }[e.estado]
    return e.modoAnterior === modos[0] && e.modoNuevo === modos[1] &&
      e.ruta.length > 0 && !e.ruta.startsWith('/') && !/[\u0000-\u001f\u007f]/.test(e.ruta) &&
      !esMaquinariaDelGate(e.ruta)
  })
}

export function planCI({ event, action, draft, fastDraft, required, diffOk, nightlyFull, baseRef, cosmeticEnabled, cosmeticProof, sameRepo }) {
  if (!['true', 'false'].includes(required)) throw new Error('e2e_required inválido o ausente')
  if (required === 'false' && event !== 'pull_request') throw new Error('Solo un PR puede ser declarativo')
  let cosmetico = false
  if (cosmeticProof) {
    cosmetico = cosmeticProof === 'passed' && cosmeticEnabled === 'true' && event === 'pull_request' &&
      ['opened', 'synchronize', 'reopened', 'ready_for_review'].includes(action) &&
      baseRef === 'dev' && draft === 'false' && sameRepo === 'true' && nightlyFull !== 'true' &&
      required === 'true' && diffOk === 'true'
    if (!cosmetico) throw new Error('Prueba cosmética incompatible con el contexto: no certifica merge')
  }
  const candidato = required === 'true' && diffOk === 'true' && event === 'pull_request' && draft === 'true' &&
    ['opened', 'synchronize', 'reopened'].includes(action)
  const diferido = candidato && fastDraft === 'true'
  return {
    e2e_run: String(required === 'true' && !diferido && !cosmetico),
    draft_deferred: String(diferido),
    draft_candidate: String(candidato),
  }
}

// #896: comparte únicamente el artefacto del mismo run; no omite pruebas.
export function planBuildCompartido({ event, baseRef, sameRepo, ref, refType, nightlyFull, shareDev, manualReuse, e2eRun }) {
  if (!['true', 'false'].includes(e2eRun)) throw new Error('Plan E2E no comprobado')
  if (event === 'workflow_dispatch' && manualReuse === 'true') {
    if (refType !== 'branch' || !ref?.startsWith('refs/heads/') || ref === 'refs/heads/main' ||
        nightlyFull === 'true' || e2eRun !== 'true') throw new Error('Piloto manual fuera de alcance')
    return 'true'
  }
  // Solo vacío/true activan el rollout; valor desconocido conserva ruta independiente.
  const habilitado = shareDev === '' || shareDev === undefined || shareDev === 'true'
  const interno = event === 'pull_request' && baseRef === 'dev' && sameRepo === 'true'
  const pushDev = event === 'push' && ref === 'refs/heads/dev' && refType === 'branch'
  return String(habilitado && nightlyFull !== 'true' && e2eRun === 'true' && (interno || pushDev))
}

export function revisarBuildCompartido(contexto, resultados) {
  const esperado = planBuildCompartido(contexto)
  if (resultados.plan !== esperado) throw new Error('Plan build compartido ausente o incompatible')
  if (resultados.producer !== (esperado === 'true' ? 'success' : 'skipped')) throw new Error('Productor build compartido: resultado incompatible')
  if (esperado === 'true' && (resultados.shards !== 'success' || resultados.hub !== 'success')) throw new Error('Build compartido: E2E completo y Hub exigidos')
  return esperado
}

export function revisarGate(contexto, resultados) {
  const errores = []
  let plan
  try { plan = planCI(contexto) } catch (e) { errores.push(e.message) }
  for (const key of ['detect', 'quality', 'integration']) {
    if (resultados[key] !== 'success') errores.push(`${key}: ${resultados[key] || 'ausente'}`)
  }
  if (resultados.integrationOk !== 'true') errores.push('Integración sin evidencia explícita de éxito')
  // En regresión suplementaria nocturna lint también es obligatorio; no
  // confundir el estado nominal del job con la salida de sus pasos.
  if (contexto.nightlyFull === 'true' && resultados.lint !== 'success') errores.push('Lint nocturno no aprobado')
  if (contexto.nightlyFull === 'true' && contexto.required !== 'true') errores.push('La regresión nocturna exige E2E completo')
  if (plan) {
    if (resultados.run !== plan.e2e_run || resultados.deferred !== plan.draft_deferred) {
      errores.push('Plan E2E ausente o no coincide con el contexto')
    }
    const esperado = plan.e2e_run === 'true' ? 'success' : 'skipped'
    // El Hub (V2 ON) NO es un check requerido en el ruleset: lo que se exige para fusionar es
    // este gate. En `main` (push, no PR) Vercel lo lee como Deployment Check y lo usa para
    // decidir si mueve el alias de producción; exigirlo ahí daba a una suite E2E el poder de
    // congelar el portal (issue #1022: el Hub quedó en rojo y `portal.aguabambu.com` siguió
    // sirviendo el deployment anterior durante horas).
    // En PR sigue siendo obligatorio: ahí es retroalimentación accionable ANTES de fusionar,
    // que es justo donde un rojo debe detener el cambio. Fuera de PR corre igual y deja su
    // resultado en el run como diagnóstico, pero no veta la publicación.
    if (resultados.e2e !== esperado) {
      errores.push(`e2e: ${resultados.e2e || 'ausente'}; esperado ${esperado}`)
    }
    if (contexto.event === 'pull_request' && resultados.hub !== esperado) {
      errores.push(`hub: ${resultados.hub || 'ausente'}; esperado ${esperado}`)
    }
    if (plan.draft_deferred === 'true') errores.push('Borrador: E2E diferido; al pasar a revisión se exige CI completo. NO certifica merge.')
  }
  return { ok: errores.length === 0, errores }
}

function contexto(env) {
  return { event: env.CI_EVENT, action: env.CI_ACTION, draft: env.CI_DRAFT,
    fastDraft: env.CI_FAST_DRAFT, required: env.E2E_REQUIRED, diffOk: env.CI_DIFF_OK,
    nightlyFull: env.NIGHTLY_FULL, baseRef: env.CI_BASE_REF, cosmeticEnabled: env.CI_COSMETIC_ENABLED,
    cosmeticProof: env.CI_COSMETIC_PROOF, sameRepo: env.CI_SAME_REPO }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const env = process.env
    if (process.argv[2] === 'diff') {
      const { parsearRawDiff } = await import('./clasificar-cambios.mjs')
      const raw = readFileSync(process.argv[3], 'utf8')
      if (!raw.endsWith('\0') || !diffAptoBorrador(parsearRawDiff(raw))) process.exitCode = 1
    } else if (process.argv[2] === 'plan') {
      const plan = planCI(contexto(env))
      if (!env.GITHUB_OUTPUT) throw new Error('Falta GITHUB_OUTPUT')
      appendFileSync(env.GITHUB_OUTPUT, Object.entries(plan).map(([k, v]) => `${k}=${v}\n`).join(''))
      console.log(JSON.stringify(plan))
    } else if (['shared', 'shared-gate'].includes(process.argv[2])) {
      const c = { ...contexto(env), ref: env.CI_REF, refType: env.CI_REF_TYPE,
        shareDev: env.CI_SHARE_DEV, manualReuse: env.CI_MANUAL_REUSE, e2eRun: env.E2E_RUN }
      if (process.argv[2] === 'shared') {
        if (!env.GITHUB_OUTPUT) throw new Error('Falta GITHUB_OUTPUT')
        const value = planBuildCompartido(c)
        appendFileSync(env.GITHUB_OUTPUT, 'reuse=' + value + '\n')
        console.log('Build compartido: ' + value)
      } else {
        console.log('Build compartido comprobado: ' + revisarBuildCompartido(c, {
          plan: env.CI_SHARED_PLAN, producer: env.R_SHARED, shards: env.R_E2E, hub: env.R_HUB }))
      }
    } else if (process.argv[2] === 'gate') {
      const r = revisarGate(contexto(env), { detect: env.R_DETECT, quality: env.R_QUALITY,
        integration: env.R_INTEGRATION, integrationOk: env.INTEGRATION_OK,
        e2e: env.R_E2E, hub: env.R_HUB, run: env.E2E_RUN, deferred: env.DRAFT_DEFERRED,
        lint: env.R_LINT })
      if (env.NIGHTLY_FULL !== 'true') console.log(`INFO lint (informativo): ${env.R_LINT || 'ausente'}`)
      for (const error of r.errores) console.error(error)
      if (r.ok) console.log('CI gate: validaciones exigidas aprobadas')
      else process.exitCode = 1
    } else throw new Error('Uso: politica-ci.mjs diff <ruta>|plan|gate|shared|shared-gate')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
