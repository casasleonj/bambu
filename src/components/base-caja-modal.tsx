'use client'

import { avisarBaseCajaActualizada } from '@/lib/client/base-caja-evento'
import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useBaseCaja } from '@/hooks/use-base-caja'
import { todayInBogota, startOfDayInBogota } from '@/lib/date-helpers'
import { fetchBaseCajaStatus } from '@/lib/client/base-caja-status'
import { diaQueBloquea, etiquetaDiaLarga, type DiaPendienteUI } from '@/app/(app)/cierre/cierre-client/dias-pendientes'

export default function BaseCajaModal() {
  const router = useRouter()
  const { data: session, status: sessionStatus } = useSession()
  const { setBaseDia: persistBaseDia } = useBaseCaja()
  const [showModal, setShowModal] = useState(false)
  const [baseDiaInput, setBaseDiaInput] = useState('')
  const [saving, setSaving] = useState(false)
  // 'inicio': la base no existe y se pide registrarla. 'edicion': ya hay un valor guardado y se corrige.
  const [modo, setModo] = useState<'inicio' | 'edicion'>('inicio')
  const [errorGuardar, setErrorGuardar] = useState<string | null>(null)
  const [status, setStatus] = useState<'checking' | 'ready' | 'error'>('checking')
  const userRole = (session?.user as { role?: string } | undefined)?.role
  // #1099: el ASISTENTE debe ingresar la base al iniciar el día; el ADMIN puede posponerla.
  const obligatorio = modo === 'inicio' && userRole === 'ASISTENTE'

  // Ref mirror of showModal so checkBaseDia (re-triggered by every SessionProvider
  // poll, every 60s) can bail out without racing an in-progress edit.
  const showModalRef = useRef(false)
  useEffect(() => {
    showModalRef.current = showModal
  }, [showModal])

  const closeModal = useCallback(() => {
    setShowModal(false)
    setBaseDiaInput('')
    setErrorGuardar(null)
  }, [])

  const skipModal = useCallback(() => {
    try {
      sessionStorage.setItem(`baseDiaDismissed_${todayInBogota()}`, '1')
    } catch {
      // sessionStorage puede fallar en modo privado; no es crítico, solo evita el re-prompt.
    }
    closeModal()
  }, [closeModal])

  const openModal = useCallback((initialValue: string | undefined, nuevoModo: 'inicio' | 'edicion') => {
    setBaseDiaInput(initialValue ?? '')
    setModo(nuevoModo)
    setErrorGuardar(null)
    setShowModal(true)
    setStatus('ready')
  }, [])

  const avisarDiaPorCerrar = useCallback(async (today: string) => {
    try {
      const res = await fetch('/api/cierre/pendientes')
      if (!res.ok) return
      const json = (await res.json()) as { dias?: DiaPendienteUI[] }
      if (!Array.isArray(json.dias)) return
      const primero = diaQueBloquea(json.dias, today)
      if (!primero) return
      const faltan = json.dias.filter((d) => d.obligatorio && d.fecha < today).length
      const texto = faltan > 1
        ? `Faltan ${faltan} días por cerrar, desde el ${etiquetaDiaLarga(primero.fecha)}.`
        : `Falta cerrar el ${etiquetaDiaLarga(primero.fecha)}.`
      toast.warning(texto, {
        duration: 8000,
        action: {
          label: 'Ir a cerrar',
          onClick: () => router.push(`/cierre?fecha=${primero.fecha}`),
        },
      })
    } catch {
      // El aviso es solo informativo: /cierre igual bloquea el cierre de hoy si falta un día.
    }
  }, [router])

  const checkBaseDia = useCallback(async () => {
    // Bail out if the modal is already open (e.g. the admin is mid-edit) —
    // SessionProvider polls every 60s and hands back a new `session` object
    // reference each time even when nothing changed, which would otherwise
    // re-run this whole check and reset baseDiaInput out from under the user.
    if (showModalRef.current) return

    setStatus('checking')

    if (userRole !== 'ADMIN' && userRole !== 'ASISTENTE') {
      setStatus('ready')
      return
    }

    try {
      const today = todayInBogota()

      try {
        if (userRole !== 'ASISTENTE' && sessionStorage.getItem(`baseDiaDismissed_${today}`)) {
          setStatus('ready')
          return
        }
      } catch {
        // sessionStorage inaccesible: continuar sin el flag de descarte.
      }

      // Test mode: if Playwright pre-seeded localStorage, trust it and skip the API round-trip.
      if (typeof window !== 'undefined' && (window as unknown as { __PLAYWRIGHT_TEST__?: boolean }).__PLAYWRIGHT_TEST__) {
        const preseeded = localStorage.getItem(`baseDia_${today}`)
        if (preseeded) {
          persistBaseDia(preseeded)
          setStatus('ready')
          return
        }
      }

      // Mismo fetch (cierre/last + config del día) que usa CajaBaseHeader —
      // deduplicado vía fetchBaseCajaStatus para no pagar 2 round-trips
      // redundantes cada vez que carga una página con sidebar.
      const { cierre, configHoy } = await fetchBaseCajaStatus(today)

      if (cierre) {
        const cierreDate = new Date(cierre.fecha).toLocaleDateString('en-CA', {
          timeZone: 'America/Bogota',
        })

        if (cierreDate === today) {
          // Today already closed — do not prompt for base.
          setStatus('ready')
          return
        }

        const yesterdayDate = new Date(startOfDayInBogota(today))
        yesterdayDate.setDate(yesterdayDate.getDate() - 1)
        const yesterday = yesterdayDate.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })

        if (cierreDate !== yesterday) {
          // El último cierre no es de ayer: puede haber días por cerrar. Se pregunta a la misma fuente que
          // usa /cierre (#306), así el aviso nombra el primer día SIN cerrar con movimientos y no avisa
          // por días sin movimientos, que se saltan solos. Antes mostraba la fecha del último cierre.
          void avisarDiaPorCerrar(today)
        }
      }

      if (configHoy) {
        persistBaseDia(configHoy.valor)
        setStatus('ready')
        return
      }

      // No hay base de hoy. Sin valor por defecto: la persona debe contar el efectivo y escribirlo.
      openModal('', 'inicio')
    } catch (error) {
      console.error('[base-caja] Error checking base:', error)
      toast.error('No se pudo verificar el estado de caja')
      setStatus('error')
    }
  }, [userRole, avisarDiaPorCerrar, persistBaseDia, openModal])

  useEffect(() => {
    if (sessionStatus === 'loading') return
    if (sessionStatus === 'unauthenticated') {
      // Reacciona a la transición de sesión — parte del mismo efecto que
      // dispara checkBaseDia() (chequeo real de red) más abajo, no es
      // aislable de forma segura al render.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStatus('ready')
      return
    }
    if (!userRole) return

    checkBaseDia()
  }, [sessionStatus, userRole, checkBaseDia])

  // Allow manual opening from dashboard for ADMIN/ASISTENTE (edit mode).
  useEffect(() => {
    const pendingValue = (window as unknown as { __OPEN_BASE_CAJA_MODAL_VALUE?: string }).__OPEN_BASE_CAJA_MODAL_VALUE
    if (pendingValue !== undefined) {
      // Lee/limpia una señal global en window seteada imperativamente
      // desde el dashboard — no derivable durante el render.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      openModal(pendingValue, pendingValue ? 'edicion' : 'inicio')
      ;(window as unknown as { __OPEN_BASE_CAJA_MODAL_VALUE?: string }).__OPEN_BASE_CAJA_MODAL_VALUE = undefined
    }

    const handler = (e: CustomEvent<string | undefined>) => {
      openModal(e.detail, e.detail ? 'edicion' : 'inicio')
    }
    window.addEventListener('open-base-caja-modal', handler as EventListener)
    return () => window.removeEventListener('open-base-caja-modal', handler as EventListener)
  }, [openModal])

  async function handleSave(e?: React.FormEvent) {
    e?.preventDefault()
    if (baseDiaInput === '' || isNaN(Number(baseDiaInput)) || Number(baseDiaInput) < 0) {
      setErrorGuardar('Ingresa un monto válido (cero o más).')
      return
    }
    // #1099: la base solo se registra con conexión (no se encola). Se avisa claro y se puede reintentar.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setErrorGuardar('Sin conexión. Necesitas conexión para registrar la base; inténtalo cuando regrese.')
      return
    }

    setSaving(true)
    setErrorGuardar(null)
    try {
      const today = todayInBogota()
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clave: `BASE_DIA_${today}`, valor: baseDiaInput }),
      })

      if (res.ok) {
        persistBaseDia(baseDiaInput)
        avisarBaseCajaActualizada()
        toast.success('Base de caja guardada')
        closeModal()
      } else {
        setErrorGuardar('No se pudo guardar. Tu base no se registró; inténtalo de nuevo.')
      }
    } catch (error) {
      console.error('[base-caja] Error saving base:', error)
      setErrorGuardar('No se pudo guardar. Revisa tu conexión e inténtalo de nuevo.')
    } finally {
      setSaving(false)
    }
  }

  if (status === 'checking') {
    return null
  }

  if (!showModal) {
    return null
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="base-caja-titulo"
        className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-8 mx-4"
      >
        {obligatorio && (
          <p role="note" data-testid="base-caja-obligatoria" className="mb-4 rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-900">
            Es lo primero del día: guarda la base para continuar.
          </p>
        )}
        <div className="text-center mb-6">
          <div className="text-6xl mb-4">💰</div>
          <h2 id="base-caja-titulo" className="text-2xl font-bold text-gray-800">Base de Caja</h2>
          <p className="text-gray-500 mt-2">
            {modo === 'edicion' ? 'Actualiza el dinero físico en caja' : 'Contá el dinero físico en caja para iniciar el día (0 es válido)'}
          </p>
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label htmlFor="base-dia-input" className="block text-sm font-medium text-gray-700 mb-2">
              Monto en caja
            </label>
            <div className="relative">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-500">$</span>
              <input
                id="base-dia-input"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={baseDiaInput}
                onBeforeInput={(e: React.FormEvent<HTMLInputElement>) => {
                  const inputEvent = e.nativeEvent as InputEvent
                  // Dejar pasar eventos que no insertan texto (borrar, tab, etc.) y composición IME.
                  if (inputEvent.inputType === 'insertCompositionText') return
                  if (inputEvent.data && /[^0-9]/.test(inputEvent.data)) {
                    inputEvent.preventDefault()
                  }
                }}
                onChange={(e) => {
                  const digitsOnly = e.target.value.replace(/\D/g, '')
                  setBaseDiaInput(digitsOnly)
                }}
                className="w-full pl-8 pr-4 py-4 text-2xl border-2 border-gray-200 rounded-xl focus:border-blue-500 focus:outline-none"
                placeholder="Monto contado"
                autoFocus
              />
            </div>
          </div>

          <div className="bg-blue-50 p-4 rounded-xl">
            <p className="text-sm text-blue-800">
              <strong>Tip:</strong> Este monto se usará para calcular el cierre de caja al final del día.
              Contá billetes y monedas físicamente.
            </p>
          </div>

          {errorGuardar && (
            <p role="alert" data-testid="base-caja-error" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
              {errorGuardar}
            </p>
          )}

          <Button
            type="submit"
            disabled={saving || baseDiaInput === '' || isNaN(Number(baseDiaInput)) || Number(baseDiaInput) < 0}
            className="w-full mt-6 py-4 text-lg"
            size="lg"
          >
            {saving
              ? 'Guardando...'
              : errorGuardar
                ? 'Reintentar'
                : modo === 'edicion'
                  ? 'Guardar cambios'
                  : obligatorio
                    ? 'Guardar y continuar'
                    : 'Continuar →'}
          </Button>

          {!obligatorio && (
            <button
              type="button"
              onClick={modo === 'edicion' ? closeModal : skipModal}
              disabled={saving}
              data-testid="base-caja-modal-skip"
              className="w-full mt-2 py-2 text-sm text-gray-500 hover:text-gray-700 disabled:opacity-50"
            >
              {modo === 'edicion' ? 'Cancelar' : 'Ahora no'}
            </button>
          )}
        </form>
      </div>
    </div>
  )
}
