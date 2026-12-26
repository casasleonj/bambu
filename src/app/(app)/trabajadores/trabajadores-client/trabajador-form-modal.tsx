import { useState } from 'react'
import { Modal } from '@/components/modal'
import type { TrabajadorFormData, FrecuenciaPago } from './types'
import { rolOptions, rolLabels, tipoPagoOptions, tipoPagoLabels, frecuenciaLabels, diasSemanaLabels } from './types'
import { TelefonoInput } from '@/components/telefono-input'
import { normalizarTelefono } from '@/lib/telefono'
import { comisionaReparto } from '@/lib/comision-repartidor-eligibilidad'
import { comisionaProduccion } from '@/lib/roles-produccion'
import { cambiaTarifa, type ImpactoTarifaHoy, type MotivoSoloManana, type VigenciaTarifa } from '@/lib/tarifa-vigencia-tipos'
import { ConfirmarVigenciaTarifa, MOTIVO_SOLO_MANANA } from './confirmar-vigencia-tarifa'

/** Huella de lo que decide la vigencia (rol, tipo, moto y tarifas): si cambia, lo que dijo el servidor ya no aplica. */
const huellaTarifa = (f: TrabajadorFormData) => JSON.stringify([f.rol, f.tipoPago, f.usaMoto, f.comPacaAgua, f.comPacaHielo, f.comBotellon, f.comRepartAgua, f.comRepartHielo, f.comRepartBotellon])

/** «sábado 19 de diciembre» (hoy en Bogotá). */
const hoyLegible = () => new Date().toLocaleDateString('es-CO', { timeZone: 'America/Bogota', weekday: 'long', day: 'numeric', month: 'long' })

export function TrabajadorFormModal({
  open,
  onClose,
  onSaved,
  isEdit,
  editingId,
  initialData,
}: {
  open: boolean
  onClose: () => void
  onSaved: () => void
  isEdit: boolean
  editingId: string | null
  initialData: TrabajadorFormData
}) {
  const [formData, setFormData] = useState<TrabajadorFormData>(initialData)
  const [formError, setFormError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [prevInitialData, setPrevInitialData] = useState(initialData)
  const [prevOpen, setPrevOpen] = useState(open)
  // Cambio de tarifa que toca lo de hoy: la API pide confirmar desde cuándo rige (409 CONFIRMAR_VIGENCIA_TARIFA).
  const [confirmacion, setConfirmacion] = useState<ImpactoTarifaHoy | null>(null)
  // Si el servidor dijo que este cambio solo puede regir desde mañana y la persona canceló, el aviso lo dice (QA PR 1274).
  const [soloManana, setSoloManana] = useState<{ huella: string; motivo: MotivoSoloManana } | null>(null)

  // Reinicia el form durante el render cuando cambia initialData/open, en
  // vez de en un efecto — ver https://react.dev/learn/you-might-not-need-an-effect
  if (initialData !== prevInitialData || open !== prevOpen) {
    setPrevInitialData(initialData)
    setPrevOpen(open)
    setFormData(initialData)
    setFormError('')
    setConfirmacion(null)
    setSoloManana(null)
  }

  // #644: sin sueldo fijo no hay plan de pago.
  const cuerpoPlan = (f: TrabajadorFormData) =>
    f.tipoPago === 'COMISION'
      ? { ...f, frecuenciaPago: null, diasPago: [], pagoFueraDeCaja: false }
      : f

  const cambiaTarifaHoy = isEdit && cambiaTarifa(initialData, formData)
  const motivoSoloManana = soloManana && soloManana.huella === huellaTarifa(formData) ? soloManana.motivo : null

  const enviarEdicion = async (vigenciaTarifa?: VigenciaTarifa) => {
    if (!editingId) return
    const res = await fetch(`/api/trabajadores/${editingId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...cuerpoPlan(formData),
        telefono: formData.telefono ? normalizarTelefono(formData.telefono) : formData.telefono,
        ...(vigenciaTarifa ? { vigenciaTarifa } : {}),
      }),
    })
    if (res.ok) {
      setConfirmacion(null)
      onSaved()
      onClose()
      return
    }
    const data = await res.json().catch(() => ({}))
    if (res.status === 409 && data.error?.code === 'CONFIRMAR_VIGENCIA_TARIFA' && data.error.vigenciaTarifa) {
      setConfirmacion(data.error.vigenciaTarifa as ImpactoTarifaHoy)
      return
    }
    setFormError(data.error?.formErrors?.[0] || data.error?.message || 'Error al actualizar trabajador')
  }

  const elegirVigencia = async (vigencia: VigenciaTarifa) => {
    setFormError('')
    setSubmitting(true)
    try {
      await enviarEdicion(vigencia)
    } catch {
      setFormError('Error de conexión al guardar')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError('')
    setSubmitting(true)
    try {
      if (isEdit && editingId) {
        await enviarEdicion()
      } else {
        const res = await fetch('/api/trabajadores', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...cuerpoPlan(formData),
            telefono: formData.telefono ? normalizarTelefono(formData.telefono) : formData.telefono,
          }),
        })
        if (res.ok) {
          onSaved()
          onClose()
        } else {
          const data = await res.json().catch(() => ({}))
          setFormError(data.error?.formErrors?.[0] || data.error?.message || 'Error al crear trabajador')
        }
      }
    } catch {
      setFormError('Error de conexión al guardar')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} className="bg-white rounded-xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto">
      <h2 className="text-xl font-bold mb-4">
        {isEdit ? 'Editar Trabajador' : 'Nuevo Trabajador'}
      </h2>
      {confirmacion ? (
        <ConfirmarVigenciaTarifa
          impacto={confirmacion}
          nombre={formData.nombre}
          enviando={submitting}
          error={formError}
          onElegir={elegirVigencia}
          onCancelar={() => {
            if (!confirmacion.permiteHoy) setSoloManana({ huella: huellaTarifa(formData), motivo: confirmacion.motivoSoloManana ?? 'CAJA_CERRADA' })
            setConfirmacion(null)
            setFormError('')
          }}
        />
      ) : (<>
      {formError && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-red-600 text-sm mb-4">
          {formError}
        </div>
      )}
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="trabajador-nombre" className="block text-sm font-medium mb-1">Nombre *</label>
          <input
            id="trabajador-nombre"
            type="text"
            required
            value={formData.nombre}
            onChange={(e) => setFormData({ ...formData, nombre: e.target.value })}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg"
          />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="trabajador-rol" className="block text-sm font-medium mb-1">Rol *</label>
            <select
              id="trabajador-rol"
              required
              value={formData.rol}
              onChange={(e) => {
                const newRol = e.target.value
                const prevRol = formData.rol
                const isAdminOrContador = newRol === 'ADMIN' || newRol === 'CONTADOR'
                setFormData((prev) => {
                  let next: TrabajadorFormData = {
                    ...prev,
                    rol: newRol,
                    tipoPago: isAdminOrContador ? 'FIJO' : prev.tipoPago,
                    usaMoto: isAdminOrContador ? false : prev.usaMoto,
                    capacidadKg: isAdminOrContador ? 0 : prev.capacidadKg,
                  }
                  if (prevRol === 'SELLADOR' && newRol === 'REPARTIDOR') {
                    next = {
                      ...next,
                      comRepartAgua: prev.comPacaAgua,
                      comRepartHielo: prev.comPacaHielo,
                      comRepartBotellon: prev.comBotellon,
                      comPacaAgua: 0,
                      comPacaHielo: 0,
                      comBotellon: 0,
                    }
                  } else if (prevRol === 'REPARTIDOR' && newRol === 'SELLADOR') {
                    next = {
                      ...next,
                      comPacaAgua: prev.comPacaAgua === 0 ? prev.comRepartAgua : prev.comPacaAgua,
                      comPacaHielo: prev.comPacaHielo === 0 ? prev.comRepartHielo : prev.comPacaHielo,
                      comBotellon: prev.comBotellon === 0 ? prev.comRepartBotellon : prev.comBotellon,
                    }
                  }
                  return next
                })
              }}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
            >
              {rolOptions.map((r) => (
                <option key={r} value={r}>{rolLabels[r]}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="trabajador-tipoPago" className="block text-sm font-medium mb-1">Tipo de pago</label>
            <select
              id="trabajador-tipoPago"
              value={formData.tipoPago}
              onChange={(e) => setFormData({ ...formData, tipoPago: e.target.value })}
              disabled={formData.rol === 'ADMIN' || formData.rol === 'CONTADOR'}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg disabled:bg-gray-100 disabled:cursor-not-allowed"
            >
              {(formData.rol === 'ADMIN' || formData.rol === 'CONTADOR') ? (
                <option value="FIJO">Fijo</option>
              ) : (
                tipoPagoOptions.map((tp) => (
                  <option key={tp} value={tp}>{tipoPagoLabels[tp]}</option>
                ))
              )}
            </select>
            {(formData.rol === 'ADMIN' || formData.rol === 'CONTADOR') && (
              <p className="text-xs text-gray-500 mt-1">Solo salario fijo para este rol</p>
            )}
          </div>
        </div>

        {isEdit && initialData.rol !== formData.rol && (
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-800 text-sm">
            {(() => {
              if (initialData.rol === 'SELLADOR' && formData.rol === 'REPARTIDOR') {
                return <>Al cambiar a <strong>Repartidor</strong>, las comisiones de producción se pasaron a comisiones de reparto.</>
              }
              if (initialData.rol === 'REPARTIDOR' && formData.rol === 'SELLADOR') {
                return <>Al cambiar a <strong>Sellador</strong>, las comisiones de reparto se pasaron a comisiones de producción.</>
              }
              if (formData.rol === 'ADMIN' || formData.rol === 'CONTADOR') {
                return <>Al cambiar a <strong>{rolLabels[formData.rol]}</strong>, el trabajador pasará a salario fijo y sin comisiones.</>
              }
              return <>Al cambiar el rol, las comisiones se ajustarán automáticamente.</>
            })()}
          </div>
        )}

        <div className="flex items-center gap-2">
          <input
            id="usaMoto"
            type="checkbox"
            checked={formData.usaMoto}
            onChange={(e) => {
              const checked = e.target.checked
              setFormData({
                ...formData,
                usaMoto: checked,
                capacidadKg: checked ? (formData.capacidadKg || 500) : 0,
              })
            }}
            className="h-4 w-4 text-blue-600 border-gray-300 rounded"
          />
          <label htmlFor="usaMoto" className="text-sm font-medium text-gray-700">
            Usa moto
          </label>
          {!formData.usaMoto && (
            <span className="text-xs text-gray-500 italic">Sin moto → no comisiona reparto</span>
          )}
        </div>

        {formData.usaMoto && (
          <div>
            <label htmlFor="trabajador-capacidadKg" className="block text-sm font-medium mb-1">Capacidad moto (kg)</label>
            <input
              id="trabajador-capacidadKg"
              type="number"
              min={100}
              max={2000}
              value={formData.capacidadKg || ''}
              onChange={(e) => {
                const raw = e.target.value
                if (raw === '') {
                  setFormData({ ...formData, capacidadKg: 0 })
                } else {
                  const v = parseInt(raw)
                  if (!isNaN(v)) {
                    setFormData({ ...formData, capacidadKg: v })
                  }
                }
              }}
              onBlur={() => {
                if (formData.capacidadKg === 0) {
                  setFormData({ ...formData, capacidadKg: 500 })
                } else {
                  setFormData({ ...formData, capacidadKg: Math.min(2000, Math.max(100, formData.capacidadKg)) })
                }
              }}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg"
            />
            <p className="text-xs text-gray-500 mt-1">Peso maximo que puede cargar la motocarga</p>
          </div>
        )}

        {comisionaProduccion(formData.rol) && (formData.tipoPago === 'COMISION' || formData.tipoPago === 'MIXTO') && (
          <div className="border rounded-lg p-3 bg-gray-50 space-y-3">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Comisiones producción</p>
            <div className="grid grid-cols-3 gap-4">
              <div>
                <label htmlFor="trabajador-comPacaAgua" className="block text-sm font-medium mb-1">Com. paca agua</label>
                <input
                  id="trabajador-comPacaAgua"
                  type="number"
                  min={0}
                  value={formData.comPacaAgua}
                  onChange={(e) => setFormData({ ...formData, comPacaAgua: parseFloat(e.target.value) || 0 })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="trabajador-comPacaHielo" className="block text-sm font-medium mb-1">Com. paca hielo</label>
                <input
                  id="trabajador-comPacaHielo"
                  type="number"
                  min={0}
                  value={formData.comPacaHielo}
                  onChange={(e) => setFormData({ ...formData, comPacaHielo: parseFloat(e.target.value) || 0 })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="trabajador-comBotellon" className="block text-sm font-medium mb-1">Com. botellón</label>
                <input
                  id="trabajador-comBotellon"
                  type="number"
                  min={0}
                  value={formData.comBotellon}
                  onChange={(e) => setFormData({ ...formData, comBotellon: parseFloat(e.target.value) || 0 })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                />
              </div>
            </div>
          </div>
        )}

        {(comisionaProduccion(formData.rol) || formData.rol === 'REPARTIDOR') && comisionaReparto(formData.usaMoto, formData.tipoPago) && (
          <div className="border rounded-lg p-3 bg-blue-50 space-y-3">
            <p className="text-xs font-semibold text-blue-600 uppercase tracking-wide">Comisiones reparto</p>
            {([formData.comRepartAgua, formData.comRepartHielo, formData.comRepartBotellon].some((tarifa) => Number(tarifa) === 0)) && (
              <p className="text-xs text-slate-600">Un 0 usa la tarifa predeterminada, no una comisión de cero pesos. Agua y hielo usan la tarifa general; botellón usa $200.</p>
            )}
            <div className="grid grid-cols-3 gap-4">
              <div>
                <label htmlFor="trabajador-comRepartAgua" className="block text-sm font-medium mb-1">Com. reparto agua</label>
                <input
                  id="trabajador-comRepartAgua"
                  type="number"
                  min={0}
                  value={formData.comRepartAgua}
                  onChange={(e) => setFormData({ ...formData, comRepartAgua: parseFloat(e.target.value) || 0 })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="trabajador-comRepartHielo" className="block text-sm font-medium mb-1">Com. reparto hielo</label>
                <input
                  id="trabajador-comRepartHielo"
                  type="number"
                  min={0}
                  value={formData.comRepartHielo}
                  onChange={(e) => setFormData({ ...formData, comRepartHielo: parseFloat(e.target.value) || 0 })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="trabajador-comRepartBotellon" className="block text-sm font-medium mb-1">Com. reparto botellón</label>
                <input
                  id="trabajador-comRepartBotellon"
                  type="number"
                  min={0}
                  value={formData.comRepartBotellon}
                  onChange={(e) => setFormData({ ...formData, comRepartBotellon: parseFloat(e.target.value) || 0 })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                />
              </div>
            </div>
          </div>
        )}

        {(formData.tipoPago === 'FIJO' || formData.tipoPago === 'MIXTO') && (
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="trabajador-salarioFijo" className="block text-sm font-medium mb-1">
                {formData.frecuenciaPago ? 'Monto de cada pago' : 'Salario fijo'}
              </label>
              <input
                id="trabajador-salarioFijo"
                type="number"
                min={0}
                value={formData.salarioFijo}
                onChange={(e) => setFormData({ ...formData, salarioFijo: parseFloat(e.target.value) || 0 })}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg"
              />
            </div>
            <div>
              <TelefonoInput
                id="telefono"
                name="telefono"
                label="Teléfono"
                value={formData.telefono}
                onChange={(v) => setFormData({ ...formData, telefono: v })}
                inputClassName="w-full px-3 py-2 border border-gray-300 rounded-lg"
                helpText="Se agrega automáticamente +57"
              />
            </div>
          </div>
        )}

        {(formData.tipoPago === 'FIJO' || formData.tipoPago === 'MIXTO') && (
          <div className="space-y-3 rounded-lg border border-gray-200 p-3" data-testid="plan-pago">
            <div>
              <label htmlFor="trabajador-frecuenciaPago" className="block text-sm font-medium mb-1">¿Cada cuánto se le paga el sueldo?</label>
              <select
                id="trabajador-frecuenciaPago"
                value={formData.frecuenciaPago ?? ''}
                onChange={(e) => setFormData({
                  ...formData,
                  frecuenciaPago: (e.target.value || null) as FrecuenciaPago | null,
                  diasPago: [],
                })}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg"
              >
                <option value="">Una vez por nómina (como antes)</option>
                {(Object.keys(frecuenciaLabels) as FrecuenciaPago[]).map((f) => (
                  <option key={f} value={f}>{frecuenciaLabels[f]}</option>
                ))}
              </select>
            </div>

            {formData.frecuenciaPago === 'SEMANAL' && (
              <div role="group" aria-label="Día de la semana" className="flex flex-wrap gap-2">
                {diasSemanaLabels.map((nombre, dia) => {
                  const activo = formData.diasPago.includes(dia)
                  return (
                    <button
                      key={dia}
                      type="button"
                      aria-pressed={activo}
                      onClick={() => setFormData({
                        ...formData,
                        diasPago: activo ? formData.diasPago.filter((d) => d !== dia) : [...formData.diasPago, dia].sort(),
                      })}
                      className={`px-3 py-2 rounded-lg border text-sm ${activo ? 'bg-blue-600 text-white border-blue-600' : 'border-gray-300'}`}
                    >
                      {nombre}
                    </button>
                  )
                })}
              </div>
            )}

            {formData.frecuenciaPago === 'MENSUAL' && (
              <div>
                <label htmlFor="trabajador-diaMes" className="block text-sm font-medium mb-1">Día del mes</label>
                <input
                  id="trabajador-diaMes"
                  type="number"
                  min={1}
                  max={31}
                  value={formData.diasPago[0] ?? ''}
                  onChange={(e) => setFormData({ ...formData, diasPago: e.target.value ? [Math.min(31, Math.max(1, parseInt(e.target.value, 10) || 1))] : [] })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                />
                <p className="mt-1 text-xs text-gray-500">Si el mes es más corto, se paga el último día.</p>
              </div>
            )}

            {formData.frecuenciaPago === 'FECHAS' && (
              <div>
                <label htmlFor="trabajador-diasFechas" className="block text-sm font-medium mb-1">Días del mes (separados por coma)</label>
                <input
                  id="trabajador-diasFechas"
                  type="text"
                  inputMode="numeric"
                  placeholder="Ej.: 5, 20"
                  defaultValue={formData.diasPago.join(', ')}
                  onChange={(e) => setFormData({
                    ...formData,
                    diasPago: [...new Set(e.target.value.split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 31))].sort((a, b) => a - b),
                  })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg"
                />
              </div>
            )}

            {formData.frecuenciaPago && (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={formData.pagoFueraDeCaja}
                  onChange={(e) => setFormData({ ...formData, pagoFueraDeCaja: e.target.checked })}
                  className="mt-1"
                />
                <span>Se paga por fuera de la caja (queda en la nómina pero no baja el efectivo del cierre)</span>
              </label>
            )}
          </div>
        )}

        {formData.tipoPago === 'COMISION' && (
          <div>
            <TelefonoInput
              id="telefono"
              name="telefono"
              label="Teléfono"
              value={formData.telefono}
              onChange={(v) => setFormData({ ...formData, telefono: v })}
              inputClassName="w-full px-3 py-2 border border-gray-300 rounded-lg"
              helpText="Se agrega automáticamente +57"
            />
          </div>
        )}

        {cambiaTarifaHoy && (motivoSoloManana ? (
          <div data-testid="aviso-tarifa-hoy" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            Este cambio rige desde mañana. {MOTIVO_SOLO_MANANA[motivoSoloManana]}
          </div>
        ) : (
          <div data-testid="aviso-tarifa-hoy" className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
            La tarifa nueva rige desde hoy, {hoyLegible()}, salvo que la caja de hoy ya esté cerrada o ya se le haya pagado más de lo que daría la tarifa nueva, o que no alcance para lo de los ayudantes del turno.
          </div>
        ))}

        <div className="flex gap-3 pt-4">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
          >
            {submitting ? 'Guardando...' : 'Guardar'}
          </button>
        </div>
      </form>
      </>)}
    </Modal>
  )
}
