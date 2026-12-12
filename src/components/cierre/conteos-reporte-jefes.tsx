'use client'

import { validarConteosReporte, type ResultadoConteos } from '@/lib/reporte-jefes'

// #1183 (decisión del PO): antes de cerrar se escriben tubulares de agua, tubulares de hielo y reempaques de agua.
// Ninguno viene precargado: vacío no es cero. El 0 escrito es válido. Unidades sueltas de reempaque es opcional.

export type ClaveConteo = 'tubularesAgua' | 'tubularesHielo' | 'reempaquesAgua' | 'unidadesSueltas'
export type ConteosTexto = Record<ClaveConteo, string>

export const CONTEOS_VACIOS: ConteosTexto = { tubularesAgua: '', tubularesHielo: '', reempaquesAgua: '', unidadesSueltas: '' }

const CAMPOS: ReadonlyArray<{ clave: ClaveConteo; etiqueta: string; opcional?: boolean; ayuda?: string }> = [
  { clave: 'tubularesAgua', etiqueta: 'Tubulares de agua' },
  { clave: 'tubularesHielo', etiqueta: 'Tubulares de hielo' },
  { clave: 'reempaquesAgua', etiqueta: 'Reempaques de agua' },
  { clave: 'unidadesSueltas', etiqueta: 'Unidades sueltas de reempaque', opcional: true, ayuda: 'Si queda vacío, el reporte dice «No informadas».' },
]

const ENTERO = /^\d+$/

/** Texto de los campos → lo que valida el servidor. Un texto que no es entero se manda tal cual para que se rechace. */
export function conteosDesdeTexto(t: ConteosTexto): Record<ClaveConteo, number | string | null> {
  const leer = (v: string): number | string | null => {
    const s = v.trim()
    if (s === '') return null
    return ENTERO.test(s) ? Number(s) : s
  }
  return {
    tubularesAgua: leer(t.tubularesAgua),
    tubularesHielo: leer(t.tubularesHielo),
    reempaquesAgua: leer(t.reempaquesAgua),
    unidadesSueltas: leer(t.unidadesSueltas),
  }
}

export function validarConteosTexto(t: ConteosTexto): ResultadoConteos {
  return validarConteosReporte(conteosDesdeTexto(t))
}

function estadoCampo(valor: string, opcional: boolean): { ok: boolean; mensaje: string } {
  const s = valor.trim()
  if (s === '') return opcional ? { ok: true, mensaje: '' } : { ok: false, mensaje: 'Falta. Si no hay, escribe 0.' }
  if (!ENTERO.test(s)) return { ok: false, mensaje: 'Solo números enteros desde 0' }
  return { ok: true, mensaje: s.replace(/^0+(?=\d)/, '') === '0' ? '✓ Cero confirmado' : '✓ Listo' }
}

interface Props {
  valores: ConteosTexto
  onChange: (clave: ClaveConteo, valor: string) => void
  /** Muestra «Falta» en los campos vacíos (después de intentar cerrar o de un rechazo del servidor). */
  mostrarFaltantes: boolean
  deshabilitado?: boolean
}

export function ConteosReporteJefes({ valores, onChange, mostrarFaltantes, deshabilitado }: Props) {
  return (
    <fieldset className="rounded-xl border border-gray-200 p-4 space-y-3" data-testid="conteos-reporte-jefes" disabled={deshabilitado}>
      <legend className="px-1 text-sm font-semibold">Conteos para el Reporte Jefes</legend>
      <p className="text-sm text-muted-foreground">Los tres primeros son obligatorios. Vacío no es cero: si no hay, escribe 0.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {CAMPOS.map(({ clave, etiqueta, opcional, ayuda }) => {
          const valor = valores[clave]
          const e = estadoCampo(valor, !!opcional)
          const tocado = valor.trim() !== ''
          const error = !e.ok && (tocado || mostrarFaltantes)
          const mensaje = error || (tocado && e.ok) ? e.mensaje : ayuda ?? ''
          return (
            <div key={clave} className="space-y-1">
              <label htmlFor={`conteo-${clave}`} className="text-sm font-medium">
                {etiqueta}{opcional && <span className="font-normal text-muted-foreground"> (opcional)</span>}
              </label>
              <input
                id={`conteo-${clave}`}
                data-testid={`conteo-${clave}`}
                inputMode="numeric"
                autoComplete="off"
                value={valor}
                placeholder={opcional ? 'Si no se contaron, déjalo vacío' : 'Escribe la cantidad'}
                onChange={(ev) => onChange(clave, ev.target.value)}
                aria-invalid={error}
                aria-describedby={`conteo-${clave}-msg`}
                className={`w-full min-h-11 rounded-md border px-3 text-base tabular-nums ${error ? 'border-red-500 bg-red-50' : 'border-gray-300'}`}
              />
              <p id={`conteo-${clave}-msg`} className={`text-xs ${error ? 'text-red-700' : tocado && e.ok ? 'text-green-700' : 'text-muted-foreground'}`}>
                {mensaje}
              </p>
            </div>
          )
        })}
      </div>
    </fieldset>
  )
}
