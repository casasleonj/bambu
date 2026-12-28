import { useState } from 'react'
import { ChipsMetodosPago, EditorMontoPago, FilasPagosAnotados } from '@/components/pago-metodos-editor'
import type { PagoItem } from './types'

/** A chosen method and amount are local drafts, not a saved payment. */
export function CobroPedidoEditor({ pagos, onChange, disabled = false, permitirQuitarBorrador = false, titulo = 'Cobro nuevo' }: {
  pagos: PagoItem[]
  onChange: (pagos: PagoItem[]) => void
  disabled?: boolean
  /** Permite retirar anotaciones locales incluso si no se puede agregar ni editar. */
  permitirQuitarBorrador?: boolean
  titulo?: string
}) {
  const [activo, setActivo] = useState<{ metodo: string; anterior: number | null } | null>(null)
  const [texto, setTexto] = useState('')
  const [detalle, setDetalle] = useState(false)
  const positivos = pagos.filter(p => p.monto > 0)
  function escribir(metodo: string, monto: number, eliminar = false) {
    const idx = pagos.findIndex(p => p.metodo === metodo)
    if (idx < 0) { if (monto > 0) onChange([...pagos, { metodo, monto }]); return }
    // Preserve the order of payments: the FIFO allocation can depend on method order.
    onChange(eliminar ? pagos.filter((_, i) => i !== idx) : pagos.map((p, i) => i === idx ? { ...p, monto } : p))
  }
  function editar(metodo: string) {
    const anterior = pagos.find(p => p.metodo === metodo)?.monto ?? null
    setActivo({ metodo, anterior })
    setTexto(anterior === null ? '' : String(anterior))
  }
  function cancelar() {
    if (activo) escribir(activo.metodo, activo.anterior ?? 0, activo.anterior === null)
    setActivo(null)
  }
  return (
    <div className="bg-white border rounded-xl p-3 shadow-sm">
      <h3 className="font-semibold text-gray-700 text-sm mb-2">💳 {titulo}</h3>
      {!disabled && !positivos.length && !activo && <ChipsMetodosPago pagos={positivos} onSelect={editar} bloqueados={['BONO']} />}
      {!disabled && activo && <EditorMontoPago metodo={activo.metodo} monto={texto} onChange={valor => {
        setTexto(valor)
        const monto = Number(valor)
        escribir(activo.metodo, Number.isFinite(monto) ? Math.max(0, monto) : 0)
      }} onBlur={() => setActivo(null)}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); setActivo(null) } else if (e.key === 'Escape') cancelar() }}
        onCancel={cancelar} preventCancelBlur />}
      <FilasPagosAnotados pagos={positivos}
        onEdit={disabled ? undefined : i => editar(positivos[i].metodo)}
        onRemove={disabled && !permitirQuitarBorrador ? undefined : i => escribir(positivos[i].metodo, 0, true)}
        nota={p => <small className="block text-xs text-gray-500">{p.metodo === 'BONO' ? 'Quita este BONO: el saldo a favor no es cobro nuevo del embarque.' : p.metodo === 'EFECTIVO' ? 'Monto anotado' : 'Por verificar al guardar'}</small>} />
      {!disabled && positivos.length > 0 && <button type="button" onClick={() => setDetalle(v => !v)} aria-expanded={detalle}
        className="mt-2 min-h-11 text-sm font-medium text-blue-700">{detalle ? 'Ocultar métodos' : 'Detalle / pagos mixtos'}</button>}
      {!disabled && detalle && !activo && positivos.length > 0 && <ChipsMetodosPago pagos={positivos} onSelect={editar} bloqueados={['BONO']} />}
      <p className="text-xs text-gray-500 mt-1">Los montos se registran al confirmar el cierre.</p>
    </div>
  )
}
