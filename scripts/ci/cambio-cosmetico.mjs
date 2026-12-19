// #896: structural proof for one very narrow cosmetic PR. Unknown means FULL.
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const PARSER_VERSION = '5.9.3'
const SHA = /^[a-f0-9]{40}$/
const MAX_BYTES = 128 * 1024
// Pilot allowlist by reviewed surface, not by extension. Other screens await evidence.
const RUTAS = new Set(['src/app/(app)/sugerencias/sugerencias-client/index.tsx'])
const headTag = /^h[1-6]$/
const decode = input => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input)

export function evidenciaGit(base, head, candidate, cwd = process.cwd()) {
  if (![base, head, candidate].every(x => typeof x === 'string' && SHA.test(x))) return null
  try {
    const git = (...args) => execFileSync('git', args, { cwd, maxBuffer: MAX_BYTES, stdio: ['ignore', 'pipe', 'pipe'] })
    if (git('rev-parse', 'HEAD').toString().trim() !== candidate ||
        git('rev-list', '--parents', '-n', '1', candidate).toString().trim() !== `${candidate} ${base} ${head}` ||
        git('rev-parse', `${candidate}^{tree}`).toString() !== git('rev-parse', `${head}^{tree}`).toString() ||
        git('merge-base', base, head).toString().trim() !== base) return null
    const raw = decode(git('diff', '--raw', '--no-abbrev', '-z', '--no-renames', base, candidate, '--')).split('\0')
    if (raw.length !== 3 || raw[2] !== '' || !/^:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M$/.test(raw[0]) ||
        !RUTAS.has(raw[1])) return null
    return {
      ruta: raw[1],
      antes: decode(git('cat-file', 'blob', `${base}:${raw[1]}`)),
      despues: decode(git('cat-file', 'blob', `${candidate}:${raw[1]}`)),
    }
  } catch {
    return null
  }
}

function headingEstatico(ts, source) {
  const file = ts.createSourceFile('candidate.tsx', source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX)
  if (file.parseDiagnostics.length) return null
  const headings = []
  const walk = n => {
    if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) &&
        ts.isIdentifier(n.tagName) && headTag.test(n.tagName.text)) headings.push(n)
    ts.forEachChild(n, walk)
  }
  walk(file)
  if (headings.length !== 1) return null
  const open = headings[0]
  if (!ts.isJsxOpeningElement(open) || !ts.isJsxElement(open.parent)) return null
  const element = open.parent
  const close = element.closingElement
  if (close.tagName.getText(file) !== open.tagName.text || element.children.length !== 1 ||
      !ts.isJsxText(element.children[0])) return null
  const content = element.children[0].getFullText(file)
  if (!/^\p{L}[\p{L}\p{N} ,.!?¿¡:–-]{0,159}$/u.test(content)) return null

  // Explicit size/weight/colors only. No spreads, id, roles, aria, data-*,
  // selectors, handlers, style, dynamic expressions, or class variants.
  const props = open.attributes.properties
  if (props.length !== 1 || !ts.isJsxAttribute(props[0]) || props[0].name.getText(file) !== 'className' ||
      !props[0].initializer || !ts.isStringLiteral(props[0].initializer) ||
      !/^text-(?:xl|[2-4]xl) font-(?:semibold|bold) text-(?:slate|gray)-[789]00$/.test(props[0].initializer.text)) return null
  let p = element.parent
  while (ts.isJsxElement(p) || ts.isParenthesizedExpression(p)) {
    if (ts.isJsxElement(p)) {
      const wrapper = p.openingElement
      if (!/^(div|section|main)$/.test(wrapper.tagName.getText(file))) return null
      const properties = wrapper.attributes.properties
      if (properties.length > 1 || properties.some(a =>
        !ts.isJsxAttribute(a) || a.name.getText(file) !== 'className' ||
        !a.initializer || !ts.isStringLiteral(a.initializer) ||
        !/^[a-zA-Z0-9 :\/-]+$/.test(a.initializer.text))) return null
    }
    p = p.parent
  }
  // No fragments, custom wrappers, ternaries, short-circuit, array/maps or portals.
  if (!ts.isReturnStatement(p) || !ts.isBlock(p.parent) ||
      !(ts.isFunctionDeclaration(p.parent.parent) || ts.isArrowFunction(p.parent.parent))) return null
  const tag = open.tagName.getStart(file)
  const endTag = close.tagName.getStart(file)
  if (source[tag - 1] !== '<' || source.slice(endTag - 2, endTag) !== '</') return null
  return { tag, endTag, nivel: Number(open.tagName.text[1]), content, clases: props[0].initializer.text }
}

export function probarEncabezado(ts, antes, despues) {
  if (ts.version !== PARSER_VERSION || antes.length !== despues.length ||
      Buffer.byteLength(antes) > MAX_BYTES || Buffer.byteLength(despues) > MAX_BYTES || /\0/.test(antes + despues)) return null
  const a = headingEstatico(ts, antes)
  const b = headingEstatico(ts, despues)
  if (!a || !b || a.tag !== b.tag || a.endTag !== b.endTag || a.nivel === b.nivel ||
      a.content !== b.content || a.clases !== b.clases) return null
  const mask = s => s.slice(0, a.tag + 1) + '_' + s.slice(a.tag + 2, a.endTag + 1) + '_' + s.slice(a.endTag + 2)
  return mask(antes) === mask(despues) ? { anterior: a.nivel, nuevo: b.nivel } : null
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, base, head, candidate, parser] = process.argv.slice(2)
  try {
    const evidencia = evidenciaGit(base, head, candidate)
    if (!evidencia) process.exitCode = 1
    else if (cmd === 'prove') {
      const { default: ts } = await import(pathToFileURL(parser).href)
      const result = probarEncabezado(ts, evidencia.antes, evidencia.despues)
      if (!result || !process.env.GITHUB_OUTPUT) process.exitCode = 1
      else {
        appendFileSync(process.env.GITHUB_OUTPUT, 'proof=passed\n')
        console.log(`CI cosmético: h${result.anterior} → h${result.nuevo}; candidato y diff comprobados; quedan tipos, unit e integración.`)
      }
    } else if (cmd !== 'preflight') process.exitCode = 1
  } catch {
    process.exitCode = 1
  }
}
