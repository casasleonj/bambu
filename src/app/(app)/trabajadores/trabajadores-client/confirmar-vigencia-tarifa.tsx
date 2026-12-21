'use client'

// Confirmación de un cambio de tarifa o rol que toca lo de hoy (maqueta aprobada por el PO el 2026-12-19).
import type { ImpactoTarifaHoy, MotivoSoloManana, VigenciaTarifa } from '@/lib/tarifa-vigencia-tipos'
import { formatCurrency } from '@/lib/utils'

const PRODUCTO: Record<string, { nombre: string; unidad: string }> = {
  PACA_AGUA: { nombre: 'Agua', unidad: 'pacas' },
  PACA_HIELO: { nombre: 'Hielo', unidad: 'pacas' },
  BOTELLON: { nombre: 'Botellón', unidad: 'botellones' },
}
/** Agua, hielo, botellón; lo demás al final. */
const ORDEN = ['PACA_AGUA', 'PACA_HIELO', 'BOTELLON']
const ordenProducto = (producto: string) => (ORDEN.indexOf(producto) === -1 ? ORDEN.length : ORDEN.indexOf(producto))
const TURNO: Record<string, string> = { MANANA: 'Mañana', TARDE: 'Tarde', NOCHE: 'Noche', JORNADA: 'Jornada' }

export const MOTIVO_SOLO_MANANA: Record<MotivoSoloManana, string> = {
  CAJA_CERRADA: 'La caja de hoy ya se cerró, así que la tarifa nueva rige desde mañana.',
  PAGADO_SUPERA: 'Hoy ya se le pagó más de lo que daría la tarifa nueva. Para no descuadrar lo pagado, el cambio rige desde mañana.',
  REPARTO_SUPERA_TOTAL: 'Con la tarifa nueva, lo de los ayudantes de hoy pasa de su comisión. Para no descuadrar el turno, el cambio rige desde mañana.',
}

const cambio = (antes: number, despues: number) => `${formatCurrency(antes)} → ${formatCurrency(despues)}`

function Fila({ etiqueta, valor, fuerte = false }: { etiqueta: string; valor: string; fuerte?: boolean }) {
  return (
    <tr className="border-b border-gray-200">
      <td className={`py-1 pr-2 ${fuerte ? 'font-semibold' : ''}`}>{etiqueta}</td>
      <td className="py-1 text-right font-semibold whitespace-nowrap">{valor}</td>
    </tr>
  )
}

export function ConfirmarVigenciaTarifa({ impacto, nombre, enviando, error, onElegir, onCancelar }: {
  impacto: ImpactoTarifaHoy
  nombre: string
  enviando: boolean
  error: string
  onElegir: (vigencia: VigenciaTarifa) => void
  onCancelar: () => void
}) {
  const varios = impacto.producciones.length > 1
  const filasProduccion = impacto.producciones.flatMap((p) => [...p.items]
    .sort((a, b) => ordenProducto(a.producto) - ordenProducto(b.producto))
    .filter((i) => i.unidades > 0 || i.antes !== 0 || i.despues !== 0)
    .map((i) => {
      const prod = PRODUCTO[i.producto] ?? { nombre: i.producto, unidad: 'unidades' }
      const turno = varios ? ` (${TURNO[p.turno] ?? p.turno})` : ''
      return { clave: `${p.produccionId}-${i.producto}`, etiqueta: `${prod.nombre}${turno} · ${i.unidades} ${prod.unidad}`, valor: cambio(i.antes, i.despues) }
    }))

  return (
    <div data-testid="confirmar-vigencia-tarifa" className="space-y-3">
      {impacto.permiteHoy ? (
        <>
          <h3 className="text-lg font-bold">¿Aplicar la tarifa nueva a lo de hoy?</h3>
          <p className="text-sm text-gray-700">{nombre} ya tiene producción guardada hoy. Con la tarifa nueva su comisión de hoy cambia:</p>
          <table className="w-full text-sm">
            <tbody>
              {filasProduccion.map((f) => <Fila key={f.clave} etiqueta={f.etiqueta} valor={f.valor} />)}
              <Fila etiqueta="Comisión de hoy" valor={cambio(impacto.comisionAntes, impacto.comisionDespues)} fuerte />
              {impacto.pagado > 0 && (
                <>
                  <Fila etiqueta="Ya pagado hoy" valor={formatCurrency(impacto.pagado)} />
                  <Fila etiqueta="Queda pendiente" valor={formatCurrency(impacto.pendienteDespues)} fuerte />
                </>
              )}
            </tbody>
          </table>
          {impacto.pagado > 0 ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              Lo ya pagado no se toca. La diferencia queda pendiente en «Pagos al personal» del cierre de hoy.
            </div>
          ) : (
            <p className="text-sm text-gray-500">Todavía no se le ha pagado nada hoy.</p>
          )}
        </>
      ) : (
        <>
          <h3 className="text-lg font-bold">Este cambio rige desde mañana</h3>
          {impacto.motivoSoloManana === 'PAGADO_SUPERA' && (
            <table className="w-full text-sm">
              <tbody>
                <Fila etiqueta="Comisión de hoy con la tarifa nueva" valor={formatCurrency(impacto.comisionDespues)} />
                <Fila etiqueta="Ya pagado hoy" valor={formatCurrency(impacto.pagado)} />
              </tbody>
            </table>
          )}
          <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">
            {MOTIVO_SOLO_MANANA[impacto.motivoSoloManana ?? 'CAJA_CERRADA']}
          </div>
        </>
      )}

      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-600">{error}</div>}

      <div className="flex flex-wrap gap-3 pt-2">
        {impacto.permiteHoy ? (
          <>
            <button type="button" disabled={enviando} onClick={() => onElegir('MANANA')}
              className="flex-1 px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">
              Desde mañana
            </button>
            <button type="button" disabled={enviando} onClick={() => onElegir('HOY')}
              className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">
              {enviando ? 'Guardando...' : 'Aplicar desde hoy'}
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={enviando} onClick={onCancelar}
              className="flex-1 px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">
              Cancelar
            </button>
            <button type="button" disabled={enviando} onClick={() => onElegir('MANANA')}
              className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">
              {enviando ? 'Guardando...' : 'Guardar desde mañana'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
