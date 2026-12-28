import { METODOS_PAGO, METODO_PAGO_ICONS } from '@/lib/metodos-pago'
import type { KeyboardEvent, ReactNode } from 'react'

type PagoVista = { metodo: string; monto: number }

export function EditorMontoPago({ metodo, monto, onChange, onBlur, onKeyDown, onCancel, preventCancelBlur = false }: {
  metodo: string
  monto: string
  onChange: (value: string) => void
  onBlur?: () => void
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void
  onCancel: () => void
  preventCancelBlur?: boolean
}) {
  return (
    <div className="flex items-center gap-2 bg-blue-50 border border-blue-200 rounded-lg p-2">
      <span className="text-lg">{METODO_PAGO_ICONS[metodo]}</span>
      <span className="text-sm font-medium">{METODOS_PAGO.find(m => m.id === metodo)?.nombre}</span>
      <div className="min-w-0 flex-1 flex items-center gap-1 ml-2">
        <span className="text-xs text-gray-400">$</span>
        <input type="number" min="0" autoFocus value={monto}
          aria-label="Monto cobrado"
          onChange={e => onChange(e.target.value)}
          onBlur={onBlur} onKeyDown={onKeyDown}
          className="min-w-0 flex-1 border border-blue-300 rounded px-2 py-1 text-sm text-right" placeholder="0" />
      </div>
      <button type="button" onMouseDown={e => { if (preventCancelBlur) e.preventDefault() }} onClick={onCancel} aria-label="Cancelar monto" className="text-gray-400 hover:text-red-500 p-1">
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
      </button>
    </div>
  )
}

export function ChipsMetodosPago({ pagos, onSelect, bloqueados = [] }: {
  pagos: readonly PagoVista[]
  onSelect: (metodo: string) => void
  bloqueados?: readonly string[]
}) {
  const metodosUsados = new Set(pagos.map(p => p.metodo))
  return (
    <div className="flex flex-wrap gap-2">
      {METODOS_PAGO.map(m => {
        const usado = metodosUsados.has(m.id)
        const pagoExistente = pagos.find(p => p.metodo === m.id)
        const disabled = usado || bloqueados.includes(m.id)
        return (
          <button key={m.id} type="button" onClick={() => onSelect(m.id)} disabled={disabled}
            className={`flex items-center gap-1 px-3 py-1.5 rounded-full border text-sm transition ${disabled ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed' : 'bg-white hover:bg-gray-50 cursor-pointer'}`}>
            <span>{m.emoji}</span><span>{m.nombre}</span>
            {usado && pagoExistente && <span className="text-xs ml-1">✅ ${pagoExistente.monto.toLocaleString()}</span>}
          </button>
        )
      })}
    </div>
  )
}

export function FilasPagosAnotados({ pagos, onRemove, onEdit, nota }: {
  pagos: readonly PagoVista[]
  onRemove?: (index: number) => void
  onEdit?: (index: number) => void
  nota?: (pago: PagoVista) => ReactNode
}) {
  if (!pagos.length) return null
  return (
    <div className="space-y-1.5 mt-3">
      {pagos.map((pago, idx) => (
        <div key={idx} className="flex items-center justify-between bg-gray-50 rounded-lg px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="text-lg">{METODO_PAGO_ICONS[pago.metodo] || '💳'}</span>
            <div><span className="text-sm text-gray-600">{METODOS_PAGO.find(m => m.id === pago.metodo)?.nombre}</span>{nota?.(pago)}</div>
          </div>
          <div className="flex items-center gap-2">
            {onEdit
              ? <button type="button" className="font-semibold text-sm underline decoration-dotted" onClick={() => onEdit(idx)} aria-label={`Editar importe ${pago.metodo}`}>${pago.monto.toLocaleString()}</button>
              : <span className="font-semibold text-sm">${pago.monto.toLocaleString()}</span>}
            {onRemove && <button type="button" onClick={() => onRemove(idx)} aria-label={`Quitar pago ${pago.metodo}`} className="text-gray-400 hover:text-red-500 p-0.5">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>}
          </div>
        </div>
      ))}
    </div>
  )
}
