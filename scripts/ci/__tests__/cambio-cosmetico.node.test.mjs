import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { evidenciaGit, probarEncabezado } from '../cambio-cosmetico.mjs'

const { default: ts } = await import(process.env.BAMBU_COSMETIC_TS ?
  pathToFileURL(process.env.BAMBU_COSMETIC_TS).href : 'typescript')
const ruta = 'src/app/not-found.tsx'
const rutaCritica = 'src/app/(app)/sugerencias/sugerencias-client/index.tsx'
const styles = 'text-6xl font-bold text-blue-600'
const h = (nivel, props = `className="${styles}"`, text = '404') =>
  `<h${nivel} ${props}>${text}</h${nivel}>`
const pagina = node => `export default function P() { return (<div><div>${node}<p>Detalle</p></div></div>) }`
const old = pagina(h(3)), next = pagina(h(1))
const probar = (a, b) => probarEncabezado(ts, a, b)

test('smoke: cambia solo un título estático h3 → h1, preserva contenido y estilos', () => {
  assert.deepEqual(probar(old, next), { anterior: 3, nuevo: 1 })
  assert.equal(probarEncabezado({ ...ts, version: '9.0.0' }, old, next), null)
})

test('check sobre la pantalla 404 real: solo las etiquetas cambian', () => {
  const actual = readFileSync(new URL('../../../src/app/not-found.tsx', import.meta.url), 'utf8')
  const level = [1, 2, 3, 4, 5, 6].find(n => actual.includes(h(n)))
  assert.ok(level, 'la pantalla 404 tiene un encabezado estático apto')
  const alternate = level === 1 ? 3 : 1
  assert.deepEqual(probar(actual.replace(h(level), h(alternate)), actual), { anterior: alternate, nuevo: level })
})

test('rechaza mezcla de cambios y falsas coincidencias que no son un encabezado JSX', () => {
  for (const [a, b] of [
    [old, old], [old, next.replace('Detalle', 'Cuentas')], [old, next + '\n'],
    [old, next.replace('404', '403')], [old, next.replace('blue', 'gray')],
    [old, next.replace('</h1>', '</h3>')],
    ...[
      n => `const msg = '${h(n)}'; export default function P() {return <p>Seguro</p>}`,
      n => `// ${h(n)}\nexport default function P() {return <p>Seguro</p>}`,
      n => pagina(`<Heading level="${n}" />`),
      n => pagina(h(n, `className="${styles}" aria-level="1"`)),
      n => pagina(h(n, `className="${styles}" id="titulo"`)),
      n => pagina(h(n, `className="${styles}" {...props}`)),
      n => pagina(h(n, `className={classes}`)),
      n => pagina(h(n, undefined, '{texto}')),
      n => pagina(h(n, undefined, '<span>Texto</span>')),
      n => pagina(h(n, undefined, 'a &amp; b')),
      n => pagina(`{ok ? ${h(n)} : null}`),
      n => pagina(`<>${h(n)}</>`),
      n => pagina(`<Wrapper>${h(n)}</Wrapper>`),
      n => pagina(`<div className="[&_h1]:hidden">${h(n)}</div>`),
      n => pagina(`<section className={oculto}>${h(n)}</section>`),
      n => pagina(`<section {...props}>${h(n)}</section>`),
      n => pagina(`${h(n)}${h(2)}`),
      n => pagina(`${h(n)}${h(n)}`),
      n => `export default function P(ok) { if (ok) { return <div>${h(n)}</div> } return null }`,
    ].map(fn => [fn(3), fn(1)]),
  ]) assert.equal(probar(a, b), null, `se aceptó: ${b}`)
})

test('Git real: exige checkout de merge exacto, base alineada, archivo/mode solos, no mezcla', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bambu-ci-cosmetico-'))
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()
  const save = (p, contents) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true })
    writeFileSync(join(dir, p), contents)
  }
  const commit = msg => { git('add', '.'); git('commit', '-m', msg); return git('rev-parse', 'HEAD') }
  const merge = (base, pr) => {
    const sha = git('commit-tree', `${pr}^{tree}`, '-p', base, '-p', pr, '-m', 'merge de prueba')
    git('checkout', '--detach', sha)
    return sha
  }
  try {
    git('init', '--initial-branch', 'dev')
    git('config', 'user.email', 'ci@example.invalid')
    git('config', 'user.name', 'CI cosmético')
    save(ruta, old)
    save(rutaCritica, old)
    const base = commit('base')
    save(ruta, next)
    const pr = commit('pr')
    const candidate = merge(base, pr)
    assert.deepEqual(evidenciaGit(base, pr, candidate, dir), { ruta, antes: old, despues: next })
    assert.equal(evidenciaGit(base, pr, pr, dir), null)
    assert.equal(evidenciaGit(pr, base, candidate, dir), null)
    git('checkout', '--detach', pr)
    assert.equal(evidenciaGit(base, pr, candidate, dir), null)
    save('.github/workflows/ci.yml', 'name: change')
    const mezcla = commit('también cambia CI')
    assert.equal(evidenciaGit(base, mezcla, merge(base, mezcla), dir), null)
    git('checkout', '--detach', pr)
    git('update-index', '--chmod=+x', ruta)
    chmodSync(join(dir, ruta), 0o755)
    git('commit', '-m', 'cambia modo')
    const modo = git('rev-parse', 'HEAD')
    assert.equal(evidenciaGit(base, modo, merge(base, modo), dir), null)
    git('checkout', '--detach', base)
    save(rutaCritica, next)
    const critica = commit('encabezado fuera del piloto')
    assert.equal(evidenciaGit(base, critica, merge(base, critica), dir), null)
    const otraBase = critica
    assert.equal(evidenciaGit(otraBase, pr, merge(otraBase, pr), dir), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
