import { clasificarCaso, ETIQUETA_CASO_LABEL, textoCaso } from '@/lib/casos-revision'
import { formatCurrency } from '@/lib/utils'
import type { EmbarqueCasoResueltoResumen } from '../types'

/**
 * #1319 — decisión del dueño (23 dic): «Mostrar historial». Los casos de responsabilidad ya
 * resueltos siguen visibles en el detalle del embarque, cerrados y de solo lectura: qué pasó,
 * cómo se resolvió, a quién, quién lo resolvió y cuándo. Pista de auditoría en el mismo
 * embarque. Lo pendiente sigue en «Estado operativo»; aquí solo va lo resuelto.
 */

const ESTADOS_RESUELTOS = new Set(['RESUELTA_CON_CARGO', 'RESUELTA_SIN_CARGO', 'CERRADA'])

const TIPO_LABEL: Record<string, string> = {
  FIADO_NO_COBRADO: 'Fiado sin cobrar',
  PAGO_NO_CONFIRMADO: 'Pago sin confirmar',
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

/** «22 dic» en hora de Bogotá, sin depender de los datos de idioma del runtime. */
function fechaCorta(iso: string): string {
  const partes = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', day: 'numeric', month: 'numeric' }).formatToParts(new Date(iso))
  const dia = partes.find((p) => p.type === 'day')?.value
  const mes = Number(partes.find((p) => p.type === 'month')?.value)
  return `${dia} ${MESES[mes - 1]}`
}

/** Pesos con espacio normal (Intl pone uno que no se parte). */
const pesos = (n: number) => formatCurrency(n).replace(/\u00a0/g, ' ')

export interface HistorialItem {
  id: string
  titulo: string
  detalle: string
  resultado: string
}

export function derivarHistorial(casos: EmbarqueCasoResueltoResumen[]): HistorialItem[] {
  return casos
    .filter((c) => ESTADOS_RESUELTOS.has(c.estado))
    .map((c) => {
      const titulo = c.tipo === 'DISCREPANCIA_INVENTARIO' || c.tipo === 'FALTANTE_CAJA'
        ? ETIQUETA_CASO_LABEL[clasificarCaso({ tipo: c.tipo, descripcion: c.descripcion, montoEstimado: c.montoEstimado }).etiqueta]
        : TIPO_LABEL[c.tipo] ?? 'Caso resuelto'
      const monto = c.montoEstimado ?? 0
      const a = c.trabajadorNombre ? ` a ${c.trabajadorNombre}` : ''
      let como: string
      if (c.estado === 'RESUELTA_CON_CARGO') {
        como = c.hechoEconomicoTipo === 'DEUDA' ? `Deuda de ${pesos(monto)}${a}` : `Descontado ${pesos(monto)}${a}`
      } else if (c.estado === 'RESUELTA_SIN_CARGO') {
        como = 'Revisado, sin descuento'
      } else {
        como = 'Cerrado'
      }
      const partes = [como]
      if (c.resueltoPorNombre) partes.push(`por ${c.resueltoPorNombre}`)
      if (c.resueltoAt) partes.push(fechaCorta(c.resueltoAt))
      return { id: c.id, titulo, detalle: textoCaso(c.descripcion), resultado: partes.join(' · ') }
    })
}

export function HistorialCasos({ casos }: { casos?: EmbarqueCasoResueltoResumen[] }) {
  const items = derivarHistorial(casos ?? [])
  if (items.length === 0) return null
  return (
    <div data-testid="historial-casos" className="bg-white rounded-xl shadow overflow-hidden border border-gray-200">
      <div className="px-4 py-3 border-b bg-gray-50 flex items-center gap-2">
        <span aria-hidden="true">✓</span>
        <h2 className="text-sm font-semibold text-gray-700">
          Casos resueltos — {items.length}
        </h2>
      </div>
      <ul className="divide-y divide-gray-100">
        {items.map((h) => (
          <li key={h.id} className="px-4 py-3">
            <p className="text-sm font-medium text-gray-700">{h.titulo}</p>
            <p className="text-xs text-gray-500 [overflow-wrap:anywhere]">{h.detalle}</p>
            <p className="text-xs font-medium text-gray-700 mt-1">{h.resultado}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}
