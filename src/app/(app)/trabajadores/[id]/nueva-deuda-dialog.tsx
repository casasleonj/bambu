'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { formatCurrency } from '@/lib/utils'

const TIPOS = [
  { value: 'PRESTAMO', label: 'Prestamo' },
  { value: 'DEFICIT_EFECTIVO', label: 'Deficit de Efectivo' },
  { value: 'ADELANTO_NOMINA', label: 'Adelanto de Nomina' },
  { value: 'OTRO', label: 'Otro' },
]

function requierePlanPago(tipo: string) {
  return tipo !== 'ADELANTO_NOMINA'
}

export default function NuevaDeudaDialog({
  open,
  onClose,
  trabajadorId,
  onCreated,
}: {
  open: boolean
  onClose: () => void
  trabajadorId: string
  onCreated: () => void
}) {
  const [tipo, setTipo] = useState('PRESTAMO')
  const [monto, setMonto] = useState('')
  const [descripcion, setDescripcion] = useState('')
  const [plazoDias, setPlazoDias] = useState('1')
  const [planNominas, setPlanNominas] = useState(false)
  const [plazoNominas, setPlazoNominas] = useState('')
  const [porcentajePorNomina, setPorcentajePorNomina] = useState('')
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!monto || parseFloat(monto) <= 0) {
      toast.error('Ingresa un monto valido')
      return
    }
    if (!descripcion.trim()) {
      toast.error('Ingresa una descripcion')
      return
    }

    setSubmitting(true)
    try {
      const payload: Record<string, unknown> = {
        trabajadorId,
        tipo,
        monto: parseFloat(monto),
        descripcion: descripcion.trim(),
      }
      if (requierePlanPago(tipo)) {
        if (planNominas) {
          if (plazoNominas) payload.plazoNominas = parseInt(plazoNominas, 10)
          if (porcentajePorNomina) payload.porcentajePorNomina = parseInt(porcentajePorNomina, 10)
        } else {
          payload.plazoDias = Math.max(1, parseInt(plazoDias, 10) || 1)
        }
      }

      const res = await fetch('/api/deudas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error?.message || 'Error creando deuda')
      }

      toast.success('Deuda creada exitosamente')
      setMonto('')
      setDescripcion('')
      setPlazoNominas('')
      setPorcentajePorNomina('')
      setPlazoDias('1')
      setPlanNominas(false)
      onCreated()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error de conexion')
    } finally {
      setSubmitting(false)
    }
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-lg w-full max-w-md">
        <div className="flex items-center justify-between p-4 border-b">
          <h2 className="text-lg font-semibold text-gray-800">Nueva Deuda</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl">&times;</button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Tipo</label>
            <select
              value={tipo}
              onChange={e => setTipo(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
            >
              {TIPOS.map(t => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Monto</label>
            <input
              type="number"
              value={monto}
              onChange={e => setMonto(e.target.value)}
              placeholder="0"
              min="0"
              step="100"
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Descripcion</label>
            <textarea
              value={descripcion}
              onChange={e => setDescripcion(e.target.value)}
              placeholder="Motivo del prestamo o deuda..."
              rows={3}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
              required
            />
          </div>

          {requierePlanPago(tipo) && !planNominas && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Repartir en (días)</label>
              <input
                type="number"
                value={plazoDias}
                onChange={e => setPlazoDias(e.target.value)}
                min="1"
                max="365"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                data-testid="deuda-plazo-dias"
              />
              <p className="text-xs text-gray-500 mt-1">1 = lo antes posible. Cada día se vuelve exigible una cuota; nunca se descuenta más de lo autorizado por pago.</p>
              {(() => {
                const m = parseFloat(monto)
                const d = Math.max(1, parseInt(plazoDias, 10) || 1)
                if (!m || m <= 0 || d > 12 || !Number.isInteger(m)) return null
                const q = Math.floor(m / d); const r = m % d
                return <p className="text-xs text-gray-600 mt-1" data-testid="deuda-plan-vista">Cuotas: {Array.from({ length: d }, (_, i) => formatCurrency(q + (i < r ? 1 : 0))).join(' · ')}</p>
              })()}
              <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
                Si el trabajador no tiene autorización registrada, la deuda se crea igual pero no se descuenta hasta registrarla.
              </div>
            </div>
          )}

          {requierePlanPago(tipo) && (
            <button type="button" className="text-xs text-blue-700 underline" onClick={() => setPlanNominas(v => !v)}>
              {planNominas ? 'Usar plan en días' : 'Usar plan por nóminas (avanzado)'}
            </button>
          )}

          {requierePlanPago(tipo) && planNominas && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Plazo (nominas)
                </label>
                <input
                  type="number"
                  value={plazoNominas}
                  onChange={e => setPlazoNominas(e.target.value)}
                  placeholder="Ej: 3"
                  min="1"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                />
                <p className="text-xs text-gray-500 mt-1">Opcional</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Tope % por nomina
                </label>
                <input
                  type="number"
                  value={porcentajePorNomina}
                  onChange={e => setPorcentajePorNomina(e.target.value)}
                  placeholder="Ej: 20"
                  min="1"
                  max="100"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                />
                <p className="text-xs text-gray-500 mt-1">Opcional</p>
              </div>
            </div>
          )}

          {tipo === 'ADELANTO_NOMINA' && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-800">
              Se descontará <strong>100%</strong> en la siguiente nómina calculada.
            </div>
          )}

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-4 py-2 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition disabled:opacity-50"
            >
              {submitting ? 'Guardando...' : 'Crear Deuda'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
