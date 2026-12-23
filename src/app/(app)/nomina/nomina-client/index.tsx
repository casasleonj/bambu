'use client'

import { useState, useEffect, useMemo, useRef, useCallback, useSyncExternalStore } from 'react'
import { HistorialComisiones } from './historial-comisiones'
import { useSession } from 'next-auth/react'
import { ComisionesPorRevisar } from './comisiones-por-revisar'
import { toast } from 'sonner'
import { formatCurrency } from '@/lib/utils'
import { getTodayString } from '@/lib/dates'
import { mostrarInstanteBogota } from '@/lib/fecha-local'
import { FechaColombia } from '@/components/ui/fecha-colombia'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent } from '@/components/ui/card'
import { EmptyState } from '@/components/empty-state'
import { Modal } from '@/components/modal'
import { BloqueRedondeo, leerVistaRedondeo, leyendaSaldoQueda, type VistaRedondeo } from '@/components/redondeo-pago'
import type { Nomina, Trabajador } from './types'

type MedioPago = 'EFECTIVO' | 'NEQUI' | 'TRANSFERENCIA' | 'DAVIPLATA' | 'FUERA_DE_CAJA'
const NOMBRE_MEDIO: Record<MedioPago, string> = {
  EFECTIVO: 'Efectivo de la caja', NEQUI: 'Nequi', TRANSFERENCIA: 'Transferencia', DAVIPLATA: 'Daviplata', FUERA_DE_CAJA: 'Por fuera de la caja',
}
/** #1029 HU-06 parte 2: cuenta del redondeo para la ventana «Confirmar pago» (la calcula el servidor; el pago la vuelve a comprobar). */
type PreviaPago = { estado: 'cargando' } | { estado: 'error' } | { estado: 'ok'; neto: number; redondeo: VistaRedondeo }

type EstadoFilter = 'TODAS' | 'PENDIENTE' | 'PAGADA' | 'ANULADA'
type SortOption = 'fecha-desc' | 'fecha-asc' | 'nombre' | 'total-desc'

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']

function mesLabel(dateStr: string): string {
  const fecha = new Date(dateStr)
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Bogota', month: 'numeric', year: 'numeric',
  }).formatToParts(fecha)
  const mes = Number(partes.find(p => p.type === 'month')?.value ?? 1)
  const anno = partes.find(p => p.type === 'year')?.value ?? ''
  return `${MESES[mes - 1]} ${anno}`
}

function iniciales(nombre: string): string {
  return nombre.split(' ').map(p => p[0]).join('').substring(0, 2).toUpperCase()
}

function badgeColor(estado: string): string {
  switch (estado) {
    case 'PENDIENTE': return 'bg-yellow-100 text-yellow-800'
    case 'PAGADA': return 'bg-green-100 text-green-800'
    case 'ANULADA': return 'bg-gray-100 text-gray-600'
    default: return 'bg-muted text-muted-foreground'
  }
}

function badgeText(estado: string): string {
  switch (estado) {
    case 'PENDIENTE': return 'Pendiente'
    case 'PAGADA': return 'Pagada'
    case 'ANULADA': return 'Anulada'
    default: return estado
  }
}

function avatarColor(estado: string): string {
  switch (estado) {
    case 'PENDIENTE': return 'bg-yellow-100 text-yellow-700'
    case 'PAGADA': return 'bg-green-100 text-green-700'
    case 'ANULADA': return 'bg-gray-100 text-gray-500'
    default: return 'bg-muted text-muted-foreground'
  }
}


function Liquidaciones() {
  const { data: session } = useSession()
  const userRole = (session?.user as { role?: string } | undefined)?.role
  const canManage = userRole === 'ADMIN'

  const [nominas, setNominas] = useState<Nomina[]>([])
  const [trabajadores, setTrabajadores] = useState<Trabajador[]>([])
  const [showCrear, setShowCrear] = useState(false)
  const [trabajadorId, setTrabajadorId] = useState('')
  const [fechaInicio, setFechaInicio] = useState('')
  const [fechaFin, setFechaFin] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [detalles, setDetalles] = useState<{
    entregasAgua: number
    entregasHielo: number
    entregasBotellon: number
    comAgua: number
    comHielo: number
    comBotellon: number
    comisionTotal: number
    descuentos?: number
    descuentoDeudas: number
    comisionPagadaCaja: number
    salarioFijo: number
  } | null>(null)
  const [selectedNomina, setSelectedNomina] = useState<Nomina | null>(null)
  const [estadoFilter, setEstadoFilter] = useState<EstadoFilter>('TODAS')
  const [trabajadorFilter, setTrabajadorFilter] = useState<string>('')
  const [busqueda, setBusqueda] = useState('')
  const [sortOption, setSortOption] = useState<SortOption>('fecha-desc')
  const [payingId, setPayingId] = useState<string | null>(null)
  const [confirmPayNomina, setConfirmPayNomina] = useState<Nomina | null>(null)
  // #641: con qué se paga. Solo «EFECTIVO» baja el efectivo de la caja del cierre.
  const [medioPago, setMedioPago] = useState<MedioPago>('EFECTIVO')
  const [previaPago, setPreviaPago] = useState<PreviaPago>({ estado: 'cargando' })
  const [errorPago, setErrorPago] = useState<string | null>(null)
  // #1264: fecha efectiva obligatoria (vacía al abrir), motivo condicional si es anterior, observación opcional.
  const [fechaPago, setFechaPago] = useState('')
  const [motivoFecha, setMotivoFecha] = useState('')
  const [observacion, setObservacion] = useState('')
  const [pagoIncierto, setPagoIncierto] = useState(false)
  const pedidoPrevia = useRef(0)
  const [confirmAnularNomina, setConfirmAnularNomina] = useState<Nomina | null>(null)

  const fetchData = async (): Promise<Nomina[]> => {
    try {
      const [nRes, tRes] = await Promise.all([
        fetch('/api/nomina'),
        fetch('/api/trabajadores'),
      ])
      if (!nRes.ok || !tRes.ok) {
        throw new Error('Error en la respuesta del servidor')
      }
      const nData = await nRes.json()
      const tData = await tRes.json()
      const lista: Nomina[] = nData.nominas || nData.data || []
      setNominas(lista)
      setTrabajadores(tData.trabajadores || tData.data || [])
      return lista
    } catch (e) {
      console.error(e)
      toast.error('Error cargando nóminas')
      return []
    }
  }

  useEffect(() => {
    // Fetch de datos al montar — side effect de red real, no derivable
    // durante el render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchData()
  }, [])

  const resetForm = () => {
    setTrabajadorId('')
    setFechaInicio('')
    setFechaFin('')
  }

  const crearNomina = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!canManage) return
    if (!trabajadorId || !fechaInicio || !fechaFin) {
      toast.error('Completa todos los campos')
      return
    }
    if (fechaFin < fechaInicio) {
      toast.error('La fecha fin debe ser posterior a la fecha inicio')
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch('/api/nomina', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trabajadorId, fechaInicio, fechaFin, tipoCalculo: 'AUTO' }),
      })
      const data = await res.json()
      if (res.ok) {
        setDetalles(data.detalles)
        setShowCrear(false)
        resetForm()
        fetchData()
        setNominas(prev => {
          const created = prev.find(n => n.id === data.nomina.id)
          if (created) setSelectedNomina(created)
          return prev
        })
        toast.success('Nómina calculada')
      } else {
        toast.error(data.error?.message || 'Error calculando nómina')
      }
    } catch (e) {
      console.error(e)
      toast.error('Error calculando nómina')
    }
    setSubmitting(false)
  }

  const cargarPreviaPago = useCallback(async (nom: Nomina, medio: MedioPago) => {
    const n = ++pedidoPrevia.current
    setPreviaPago({ estado: 'cargando' })
    try {
      const metodo = medio === 'FUERA_DE_CAJA' ? 'EFECTIVO' : medio
      const res = await fetch(`/api/nomina/redondeo?nominaId=${encodeURIComponent(nom.id)}&metodo=${metodo}`)
      const cuerpo = await res.json().catch(() => null) as { neto?: unknown; redondeo?: unknown } | null
      const redondeo = leerVistaRedondeo(cuerpo?.redondeo)
      if (n !== pedidoPrevia.current) return
      setPreviaPago(res.ok && redondeo && typeof cuerpo?.neto === 'number' ? { estado: 'ok', neto: cuerpo.neto, redondeo } : { estado: 'error' })
    } catch {
      if (n === pedidoPrevia.current) setPreviaPago({ estado: 'error' })
    }
  }, [])

  const executePay = async (nom: Nomina) => {
    if (!canManage || previaPago.estado !== 'ok') return
    const vista = previaPago.redondeo
    const medio = medioPago
    const hoy = getTodayString()
    const requiereMotivo = fechaPago < hoy
    if (!fechaPago || fechaPago > hoy || (requiereMotivo && motivoFecha.trim().length < 3)) return
    setPayingId(nom.id)
    setErrorPago(null)
    setPagoIncierto(false)
    try {
      const res = await fetch(`/api/nomina/${nom.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'PAGAR',
          metodo: medio === 'FUERA_DE_CAJA' ? 'EFECTIVO' : medio,
          fueraDeCaja: medio === 'FUERA_DE_CAJA',
          // #1264: fecha efectiva obligatoria + motivo si es anterior (reglas #673 vigentes); observación aparte.
          fechaPago, ...(requiereMotivo ? { motivoFecha: motivoFecha.trim() } : {}),
          ...(observacion.trim() ? { observacion: observacion.trim() } : {}),
          // #1029 HU-06: lo que mostró la ventana; si cambió, el servidor responde 409 sin pagar.
          saldoEsperado: vista.saldoAnterior, entregadoEsperado: vista.entregado,
        }),
      })
      const data = await res.json().catch(() => null) as { entregado?: number; saldoRedondeo?: number | null; error?: { message?: string; code?: string; impacto?: { entregado?: number } } } | null
      if (res.ok) {
        const entregado = typeof data?.entregado === 'number' ? data.entregado : vista.entregado
        const leyenda = typeof data?.saldoRedondeo === 'number' ? leyendaSaldoQueda(data.saldoRedondeo) : null
        const como = medio === 'EFECTIVO' ? 'en efectivo; se registró el egreso en caja' : medio === 'FUERA_DE_CAJA' ? 'en efectivo por fuera de la caja' : `por ${NOMBRE_MEDIO[medio]}; no baja el efectivo de la caja`
        toast.success(`Nómina pagada: ${formatCurrency(entregado)} ${como} a ${nom.trabajador?.nombre ?? 'el trabajador'}.${leyenda ? ` ${leyenda}.` : ''}`)
        setConfirmPayNomina(null)
        setDetalles(null)
        setSelectedNomina(null)
        fetchData()
      } else if (res.status === 409 && data?.error?.code === 'SALDO_REDONDEO_CAMBIO') {
        const nuevo = data.error.impacto?.entregado
        setErrorPago(`El saldo de redondeo de ${nom.trabajador?.nombre ?? 'este trabajador'} cambió mientras mirabas la pantalla (se registró otro pago). No se pagó nada.${typeof nuevo === 'number' ? ` Ahora se entregan ${formatCurrency(nuevo)}.` : ''} Revisa las cifras nuevas.`)
        void cargarPreviaPago(nom, medio)
      } else if (res.status === 409 && /ya está pagada|ya estaba/i.test(data?.error?.message ?? '')) {
        // #1264: «ya pagada» no prueba que este intento escribió la nota; se refresca y se muestra el registro real
        // (detalle de la nómina pagada), sin afirmar que se guardó lo tecleado.
        const lista = await fetchData()
        setConfirmPayNomina(null)
        setPagoIncierto(false)
        const real = lista.find((x) => x.id === nom.id)
        if (real) { setSelectedNomina(real); setDetalles(null) }
        toast.error('Esta nómina ya estaba registrada como pagada. Se actualizó la pantalla con el registro guardado; revisa allí la observación que quedó. No se registró otro pago.')
      } else if (res.status >= 500 || res.status === 400 || res.status === 422) {
        // #1264: se conserva el modal y lo tecleado; la observación pasa a solo lectura tras el envío incierto.
        if (res.status >= 500) setPagoIncierto(true)
        setErrorPago(res.status >= 500
          ? 'No sabemos si el pago se registró. Reintenta desde aquí; si ya estaba pagado, te mostraremos el registro guardado tal como quedó.'
          : (data?.error?.message || 'Error pagando nómina'))
      } else {
        toast.error(data?.error?.message || 'Error pagando nómina')
        setConfirmPayNomina(null)
        fetchData()
      }
    } catch (e) {
      console.error(e)
      setPagoIncierto(true)
      setErrorPago('No sabemos si el pago se registró. Reintenta desde aquí; si ya estaba pagado, te mostraremos el registro guardado tal como quedó.')
    }
    setPayingId(null)
  }

  const executeAnular = async (nom: Nomina) => {
    if (!canManage) return
    setPayingId(nom.id)
    setConfirmAnularNomina(null)
    try {
      const res = await fetch(`/api/nomina/${nom.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ANULAR' }),
      })
      const data = await res.json()
      if (res.ok) {
        toast.success('Nómina anulada')
        setDetalles(null)
        setSelectedNomina(null)
        fetchData()
      } else {
        toast.error(data.error?.message || 'Error anulando nómina')
      }
    } catch (e) {
      console.error(e)
      toast.error('Error anulando nómina')
    }
    setPayingId(null)
  }

  const pagarNomina = (nom: Nomina) => {
    setMedioPago('EFECTIVO')
    setErrorPago(null)
    // #1264: fecha vacía al abrir (obligatoria), motivo y observación limpios por pago.
    setFechaPago('')
    setMotivoFecha('')
    setObservacion('')
    setPagoIncierto(false)
    setConfirmPayNomina(nom)
    void cargarPreviaPago(nom, 'EFECTIVO')
  }

  const anularNomina = (nom: Nomina) => {
    setConfirmAnularNomina(nom)
  }

  const selectNomina = (nom: Nomina) => {
    if (selectedNomina?.id === nom.id) {
      setDetalles(null)
      setSelectedNomina(null)
      return
    }
    setDetalles({
      entregasAgua: nom.entregasAgua,
      entregasHielo: nom.entregasHielo,
      entregasBotellon: nom.entregasBotellon || 0,
      comAgua: Number(nom.comEntregasAgua),
      comHielo: Number(nom.comEntregasHielo),
      comBotellon: Number(nom.comEntregasBotellon ?? 0),
      comisionTotal: Number(nom.totalComisiones),
      // #1318: el TOTAL ya resta los descuentos; sin esto el desglose no los mostraba.
      descuentos: Number(nom.totalDescuentos ?? 0),
      descuentoDeudas: Number(nom.descuentoDeudas ?? 0),
      comisionPagadaCaja: Number(nom.comisionPagadaCaja ?? 0),
      salarioFijo: Number(nom.salario),
    })
    setSelectedNomina(nom)
  }

  const onCancel = () => {
    setShowCrear(false)
    resetForm()
    setDetalles(null)
    setSelectedNomina(null)
  }

  const nominasFiltradas = useMemo(() => {
    const filtradas = nominas.filter(nom => {
      if (estadoFilter !== 'TODAS' && nom.estado !== estadoFilter) return false
      if (trabajadorFilter && nom.trabajadorId !== trabajadorFilter) return false
      if (busqueda && !(nom.trabajador?.nombre?.toLowerCase() || '').includes(busqueda.toLowerCase())) return false
      return true
    })

    filtradas.sort((a, b) => {
      switch (sortOption) {
        case 'fecha-desc': return new Date(b.fechaFin).getTime() - new Date(a.fechaFin).getTime()
        case 'fecha-asc': return new Date(a.fechaFin).getTime() - new Date(b.fechaFin).getTime()
        case 'nombre': return (a.trabajador?.nombre || '').localeCompare(b.trabajador?.nombre || '')
        case 'total-desc': return Number(b.total) - Number(a.total)
        default: return 0
      }
    })

    return filtradas
  }, [nominas, estadoFilter, trabajadorFilter, busqueda, sortOption])

  const nominasAgrupadas = useMemo(() => {
    const groups: Record<string, Nomina[]> = {}
    nominasFiltradas.forEach(nom => {
      const mes = mesLabel(nom.fechaFin)
      if (!groups[mes]) groups[mes] = []
      groups[mes].push(nom)
    })
    return groups
  }, [nominasFiltradas])

  const resumen = useMemo(() => {
    const pendientes = nominas.filter(n => n.estado === 'PENDIENTE')
    const totalPendiente = pendientes.reduce((sum, n) => sum + Number(n.total), 0)
    return { total: nominas.length, pendientes: pendientes.length, pagadas: nominas.filter(n => n.estado === 'PAGADA').length, anuladas: nominas.filter(n => n.estado === 'ANULADA').length, totalPendiente }
  }, [nominas])

  const formatCOP = (v: number) => formatCurrency(v)

  return (
    <div className="space-y-4 sm:p-4">

      {canManage && <Button onClick={() => setShowCrear(!showCrear)}>➕ Nueva Nómina</Button>}

      {canManage && showCrear && (
        <Card>
          <form onSubmit={crearNomina}>
            <CardContent className="pt-4 space-y-3">
              <div>
                <Label htmlFor="nomina-trabajador">Trabajador <span className="text-red-500">*</span></Label>
                <select id="nomina-trabajador" required className="w-full h-10 rounded-md border border-input bg-background px-3 py-2" value={trabajadorId} onChange={(e) => setTrabajadorId(e.target.value)}>
                  <option value="">Seleccionar...</option>
                  {trabajadores.map((t) => (
                    <option key={t.id} value={t.id}>{t.nombre} - {t.rol}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div><Label htmlFor="nomina-fechaInicio">Fecha Inicio</Label><FechaColombia id="nomina-fechaInicio" max={getTodayString()} required value={fechaInicio} onChange={setFechaInicio} /></div>
                <div><Label htmlFor="nomina-fechaFin">Fecha Fin</Label><FechaColombia id="nomina-fechaFin" max={getTodayString()} required value={fechaFin} onChange={setFechaFin} /></div>
              </div>
              <div className="flex gap-2">
                <Button type="submit" disabled={submitting || !trabajadorId}>📊 Calcular Automático</Button>
                <Button type="button" variant="outline" onClick={onCancel}>Cancelar</Button>
              </div>
            </CardContent>
          </form>
        </Card>
      )}

      {detalles && selectedNomina && (
        <Modal open={detalles !== null} onClose={() => { setDetalles(null); setSelectedNomina(null); }} title="Detalle de Nómina">
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-xl font-bold [overflow-wrap:anywhere]">{selectedNomina.trabajador?.nombre}</h2>
                <p className="text-sm text-muted-foreground">{selectedNomina.trabajador?.rol}</p>
              </div>
              <span className={`shrink-0 text-xs font-medium px-2.5 py-1 rounded-full ${badgeColor(selectedNomina.estado)}`}>
                {badgeText(selectedNomina.estado)}
              </span>
            </div>
            <div className="text-sm text-muted-foreground">
              Período: {mostrarInstanteBogota(selectedNomina.fechaInicio)} — {mostrarInstanteBogota(selectedNomina.fechaFin)}
            </div>

            <div>
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-2">Entregas</h3>
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div className="text-muted-foreground">Agua</div><div className="font-medium text-right">{detalles.entregasAgua}</div>
                <div className="text-muted-foreground">Hielo</div><div className="font-medium text-right">{detalles.entregasHielo}</div>
                <div className="text-muted-foreground">Botellón</div><div className="font-medium text-right">{detalles.entregasBotellon}</div>
              </div>
            </div>

            <div className="border-t pt-4">
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-2">Comisiones</h3>
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div className="text-muted-foreground">Agua</div><div className="font-medium text-right">{formatCOP(detalles.comAgua)}</div>
                <div className="text-muted-foreground">Hielo</div><div className="font-medium text-right">{formatCOP(detalles.comHielo)}</div>
                <div className="text-muted-foreground">Botellón</div><div className="font-medium text-right">{formatCOP(detalles.comBotellon)}</div>
                <div className="font-semibold border-t pt-2">Total comisiones</div><div className="font-semibold text-right border-t pt-2">{formatCOP(detalles.comisionTotal)}</div>
                {detalles.comisionPagadaCaja > 0 && (
                  <>
                    <div className="text-muted-foreground" data-testid="nomina-pagado-caja">Ya pagado día a día (caja)</div>
                    <div className="font-medium text-right text-red-600">-{formatCOP(detalles.comisionPagadaCaja)}</div>
                  </>
                )}
              </div>
            </div>

            <div className="border-t pt-4">
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div className="text-muted-foreground">Salario fijo</div><div className="font-medium text-right">{formatCOP(detalles.salarioFijo)}</div>
                {detalles.descuentos !== undefined && detalles.descuentos > 0 && (
                  <><div className="text-muted-foreground">Descuentos</div><div className="font-medium text-right text-red-600">-{formatCOP(detalles.descuentos)}</div></>
                )}
                {detalles.descuentoDeudas > 0 && (
                  <><div className="text-muted-foreground">Descuento deudas</div><div className="font-medium text-right text-red-600">-{formatCOP(detalles.descuentoDeudas)}</div></>
                )}
              </div>
            </div>

            <div className="border-t pt-4 flex items-center justify-between">
              <span className="text-lg font-bold">TOTAL</span>
              <span className="text-2xl font-bold">{formatCOP(Number(selectedNomina.total))}</span>
            </div>

            {/* #1264: observación interna del pago (solo ADMIN/CONTADOR; la lista ya la trae con permiso). */}
            {selectedNomina.observacion && (
              <div className="border-t pt-4" data-testid="nomina-detalle-observacion">
                <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-1">Observaciones</h3>
                <p className="whitespace-pre-wrap break-words text-sm text-slate-700">{selectedNomina.observacion}</p>
              </div>
            )}

            {selectedNomina.estado === 'PENDIENTE' && canManage && (
              <div className="flex gap-2 justify-end pt-2">
                <Button variant="outline" onClick={() => { setDetalles(null); setSelectedNomina(null); }}>Cerrar</Button>
                <Button variant="destructive" onClick={() => anularNomina(selectedNomina)} disabled={payingId === selectedNomina.id}>Anular</Button>
                <Button onClick={() => pagarNomina(selectedNomina)} disabled={payingId === selectedNomina.id}>{payingId === selectedNomina.id ? 'Procesando...' : '💵 Pagar'}</Button>
              </div>
            )}
            {selectedNomina.estado === 'PAGADA' && canManage && (
              <div className="flex gap-2 justify-end pt-2">
                <Button variant="outline" onClick={() => { setDetalles(null); setSelectedNomina(null); }}>Cerrar</Button>
                <Button variant="destructive" onClick={() => anularNomina(selectedNomina)} disabled={payingId === selectedNomina.id}>Anular</Button>
              </div>
            )}
            {(!canManage || selectedNomina.estado === 'ANULADA') && (
              <div className="flex justify-end pt-2"><Button variant={canManage ? 'default' : 'outline'} onClick={() => { setDetalles(null); setSelectedNomina(null); }}>Cerrar</Button></div>
            )}
          </div>
        </Modal>
      )}

      {canManage && confirmPayNomina && (
        <Modal open={confirmPayNomina !== null} onClose={() => { if (payingId !== confirmPayNomina.id) { setConfirmPayNomina(null); if (errorPago) fetchData() } }} title="Confirmar pago">
          <div className="space-y-5">
            <div><h2 className="text-xl font-bold">Confirmar pago</h2><p className="text-muted-foreground mt-1">¿Marcar como pagada la siguiente nómina?</p></div>
            <div className="bg-muted rounded-lg p-4 space-y-2">
              <div className="flex justify-between gap-3 text-sm"><span className="shrink-0 text-muted-foreground">Trabajador</span><span className="min-w-0 text-right font-medium [overflow-wrap:anywhere]">{confirmPayNomina.trabajador?.nombre}</span></div>
              <div className="flex justify-between gap-3 text-sm"><span className="shrink-0 text-muted-foreground">Período</span><span className="text-right">{mostrarInstanteBogota(confirmPayNomina.fechaInicio)} — {mostrarInstanteBogota(confirmPayNomina.fechaFin)}</span></div>
              <div className="flex justify-between gap-3 text-sm"><span className="text-muted-foreground">Total de la nómina</span><span className="font-bold text-lg">{formatCOP(Number(confirmPayNomina.total))}</span></div>
            </div>
            <div>
              <label htmlFor="nomina-medio-pago" className="text-sm font-medium">¿Con qué se paga?</label>
              <select
                id="nomina-medio-pago"
                data-testid="nomina-medio-pago"
                className="mt-1 w-full h-10 rounded-md border border-input bg-background px-3 py-2"
                value={medioPago}
                disabled={payingId === confirmPayNomina.id}
                onChange={(e) => { const m = e.target.value as MedioPago; setMedioPago(m); setErrorPago(null); void cargarPreviaPago(confirmPayNomina, m) }}
              >
                <option value="EFECTIVO">Efectivo de la caja</option>
                <option value="NEQUI">Nequi</option>
                <option value="TRANSFERENCIA">Transferencia</option>
                <option value="DAVIPLATA">Daviplata</option>
                <option value="FUERA_DE_CAJA">Por fuera de la caja</option>
              </select>
            </div>
            {/* #1264: fecha efectiva obligatoria (vacía al abrir) y motivo si es anterior; reglas #673 vigentes. */}
            <div>
              <label htmlFor="nomina-fecha-pago" className="text-sm font-medium">Día en que se entregó el dinero</label>
              <input
                id="nomina-fecha-pago" type="date" required max={getTodayString()} value={fechaPago}
                disabled={payingId === confirmPayNomina.id || pagoIncierto}
                onChange={(e) => { setFechaPago(e.target.value); setErrorPago(null) }}
                className="mt-1 w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-base disabled:opacity-70"
                data-testid="nomina-fecha-pago"
              />
            </div>
            {fechaPago && fechaPago < getTodayString() && (
              <div>
                <label htmlFor="nomina-motivo-fecha" className="text-sm font-medium">¿Por qué se anota con otra fecha?</label>
                <input
                  id="nomina-motivo-fecha" type="text" required minLength={3} maxLength={500} value={motivoFecha}
                  disabled={payingId === confirmPayNomina.id || pagoIncierto}
                  onChange={(e) => setMotivoFecha(e.target.value)}
                  className="mt-1 min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base disabled:opacity-70"
                  data-testid="nomina-motivo-fecha"
                />
                <p className="mt-1 text-xs text-muted-foreground">Queda guardado con el pago (justificación de fecha, separada de la observación).</p>
              </div>
            )}
            {previaPago.estado === 'cargando' && <p role="status" className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600" data-testid="nomina-redondeo-cargando">Calculando saldo de redondeo…</p>}
            {previaPago.estado === 'error' && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800" data-testid="nomina-redondeo-error">
              No se pudo calcular el saldo de redondeo. No se pagó nada.
              <button type="button" className="ml-2 font-semibold underline" onClick={() => { void cargarPreviaPago(confirmPayNomina, medioPago) }}>Reintentar</button>
            </div>}
            {previaPago.estado === 'ok' && <BloqueRedondeo r={previaPago.redondeo} neto={previaPago.neto} etiquetaNeto="Total de la nómina"
              medio={NOMBRE_MEDIO[medioPago]} registro="La nómina" fueraDeCaja={medioPago === 'FUERA_DE_CAJA'} />}
            {/* #1264: observación interna opcional del pago. Texto plano, máximo 500; vacío = sin nota. */}
            <div>
              <label htmlFor="nomina-observacion" className="text-sm font-medium">Observaciones (opcional)
                <span className="ml-2 text-xs font-normal text-muted-foreground" data-testid="nomina-observacion-contador">{observacion.length} / 500</span>
              </label>
              <textarea
                id="nomina-observacion" rows={2} maxLength={500} value={observacion}
                disabled={payingId === confirmPayNomina.id || pagoIncierto}
                onChange={(e) => setObservacion(e.target.value)} placeholder="Opcional"
                className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-base disabled:bg-slate-100 disabled:text-slate-600"
                data-testid="nomina-observacion"
              />
              <p className="mt-1 text-xs text-muted-foreground">Nota interna del pago. Queda escrita con este pago y no se puede editar después. No aparece en PDF, Reporte Jefes ni mensajes al cliente.</p>
            </div>
            <p className="text-sm text-muted-foreground" data-testid="nomina-medio-efecto">
              {medioPago === 'EFECTIVO'
                ? `Se registrará un egreso${previaPago.estado === 'ok' ? ` de ${formatCOP(previaPago.redondeo.entregado)}` : ''} en la caja del cierre${fechaPago ? ` del ${fechaPago}` : ''}.`
                : 'Queda pagada en la nómina y no baja el efectivo de la caja.'}
            </p>
            {pagoIncierto && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">No sabemos si el pago se registró. Reintenta desde aquí; si ya estaba pagado, te mostraremos el registro guardado tal como quedó.</p>}
            {errorPago && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800" data-testid="nomina-pago-error">{errorPago}</p>}
            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <Button variant="outline" disabled={payingId === confirmPayNomina.id} onClick={() => { setConfirmPayNomina(null); setPagoIncierto(false); if (errorPago) fetchData() }}>Cancelar</Button>
              <Button onClick={() => executePay(confirmPayNomina)} disabled={payingId === confirmPayNomina.id || previaPago.estado !== 'ok' || !fechaPago || fechaPago > getTodayString() || (fechaPago < getTodayString() && motivoFecha.trim().length < 3)} data-testid="nomina-confirmar-pago">
                {payingId === confirmPayNomina.id ? 'Procesando...' : pagoIncierto ? 'Comprobar el mismo pago' : previaPago.estado === 'ok' ? `Sí, pagar ${formatCOP(previaPago.redondeo.entregado)}` : 'Sí, pagar…'}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {canManage && confirmAnularNomina && (
        <Modal open={confirmAnularNomina !== null} onClose={() => setConfirmAnularNomina(null)} title="Confirmar anulación">
          <div className="space-y-5">
            <div><h2 className="text-xl font-bold">Confirmar anulación</h2><p className="text-muted-foreground mt-1">¿Anular la siguiente nómina?</p></div>
            <div className="bg-muted rounded-lg p-4 space-y-2">
              <div className="flex justify-between gap-3 text-sm"><span className="shrink-0 text-muted-foreground">Trabajador</span><span className="min-w-0 text-right font-medium [overflow-wrap:anywhere]">{confirmAnularNomina.trabajador?.nombre}</span></div>
              <div className="flex justify-between gap-3 text-sm"><span className="shrink-0 text-muted-foreground">Período</span><span className="text-right">{mostrarInstanteBogota(confirmAnularNomina.fechaInicio)} — {mostrarInstanteBogota(confirmAnularNomina.fechaFin)}</span></div>
              <div className="flex justify-between gap-3 text-sm"><span className="text-muted-foreground">Total</span><span className="font-bold text-lg">{formatCOP(Number(confirmAnularNomina.total))}</span></div>
            </div>
            {confirmAnularNomina.estado === 'PAGADA' && (
              <p className="text-sm text-amber-600">⚠️ La nómina ya fue pagada. Se creará un egreso negativo para revertir el pago.</p>
            )}
            <div className="flex gap-2 justify-end pt-2">
              <Button variant="outline" onClick={() => setConfirmAnularNomina(null)}>Cancelar</Button>
              <Button variant="destructive" onClick={() => executeAnular(confirmAnularNomina)} disabled={payingId === confirmAnularNomina.id}>{payingId === confirmAnularNomina.id ? 'Procesando...' : 'Sí, anular'}</Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Resumen */}
      <div className="flex flex-wrap gap-3 text-sm">
        <div className="bg-muted rounded-lg px-4 py-2"><span className="text-muted-foreground">Total: </span><span className="font-bold">{resumen.total}</span></div>
        <div className="bg-yellow-50 rounded-lg px-4 py-2 border border-yellow-200"><span className="text-yellow-700">Pendientes: </span><span className="font-bold text-yellow-800">{resumen.pendientes}</span></div>
        <div className="bg-green-50 rounded-lg px-4 py-2 border border-green-200"><span className="text-green-700">Pagadas: </span><span className="font-bold text-green-800">{resumen.pagadas}</span></div>
        {resumen.anuladas > 0 && <div className="bg-gray-50 rounded-lg px-4 py-2 border border-gray-200"><span className="text-gray-600">Anuladas: </span><span className="font-bold text-gray-700">{resumen.anuladas}</span></div>}
        {resumen.totalPendiente > 0 && <div className="bg-orange-50 rounded-lg px-4 py-2 border border-orange-200"><span className="text-orange-700">Por pagar: </span><span className="font-bold text-orange-800">{formatCOP(resumen.totalPendiente)}</span></div>}
      </div>

      {/* Filtros */}
      <div className="flex flex-wrap gap-2 items-center">
        <div className="grid w-full grid-cols-2 gap-1 sm:flex sm:w-auto">
          {(['TODAS', 'PENDIENTE', 'PAGADA', 'ANULADA'] as EstadoFilter[]).map(f => (
            <Button key={f} variant={estadoFilter === f ? 'default' : 'outline'} size="sm" onClick={() => setEstadoFilter(f)} className={`min-h-11 sm:min-h-0 ${estadoFilter === f ? '' : 'text-muted-foreground'}`}>
              {f === 'TODAS' ? 'Todas' : f === 'PENDIENTE' ? 'Pendientes' : f === 'PAGADA' ? 'Pagadas' : 'Anuladas'}
            </Button>
          ))}
        </div>
        <select className="h-11 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm sm:h-8 sm:w-auto sm:max-w-full" value={trabajadorFilter} onChange={(e) => setTrabajadorFilter(e.target.value)}>
          <option value="">Todos los trabajadores</option>
          {trabajadores.map(t => (<option key={t.id} value={t.id}>{t.nombre}</option>))}
        </select>
        <Input placeholder="Buscar por nombre..." value={busqueda} onChange={(e) => setBusqueda(e.target.value)} className="h-11 w-full text-sm sm:h-8 sm:w-40" />
        <select className="h-11 w-full rounded-md border border-input bg-background px-2 text-sm sm:h-8 sm:w-auto" value={sortOption} onChange={(e) => setSortOption(e.target.value as SortOption)}>
          <option value="fecha-desc">Fecha ↓ reciente</option>
          <option value="fecha-asc">Fecha ↑ antigua</option>
          <option value="nombre">Trabajador A-Z</option>
          <option value="total-desc">Total ↓ mayor</option>
        </select>
      </div>

      {/* Lista agrupada por mes */}
      {nominasFiltradas.length === 0 ? (
        estadoFilter === 'PENDIENTE' && nominas.length > 0 ? (
          <div className="text-center py-12">
            <div className="text-4xl mb-3">✅</div>
            <h3 className="text-lg font-semibold text-green-700">¡Al día!</h3>
            <p className="text-muted-foreground text-sm">Todas las nóminas están pagadas</p>
          </div>
        ) : estadoFilter === 'PAGADA' && nominas.length > 0 ? (
          <div className="text-center py-12">
            <div className="text-4xl mb-3">⚠️</div>
            <h3 className="text-lg font-semibold">Sin nóminas pagadas</h3>
            <p className="text-muted-foreground text-sm">Aún no se ha pagado ninguna nómina</p>
          </div>
        ) : estadoFilter === 'ANULADA' && nominas.length > 0 ? (
          <div className="text-center py-12">
            <div className="text-4xl mb-3">📋</div>
            <h3 className="text-lg font-semibold">Sin nóminas anuladas</h3>
            <p className="text-muted-foreground text-sm">No hay nóminas anuladas</p>
          </div>
        ) : nominas.length === 0 ? (
          <EmptyState
            icon={<svg className="w-12 h-12" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" /></svg>}
            title="No hay nóminas registradas"
            description={canManage ? "Registra las nóminas de tu equipo" : "Las liquidaciones registradas aparecerán aquí"}
          />
        ) : (
          <div className="text-center py-12">
            <div className="text-4xl mb-3">🔍</div>
            <h3 className="text-lg font-semibold">Sin resultados</h3>
            <p className="text-muted-foreground text-sm">No hay nóminas con esos filtros</p>
          </div>
        )
      ) : (
        <div className="space-y-4">
          {Object.entries(nominasAgrupadas).map(([mes, items]) => (
            <div key={mes}>
              <div className="sticky top-0 bg-background z-10 py-2 mb-2 border-b">
                <span className="text-sm font-semibold text-muted-foreground">{mes}</span>
                <span className="text-xs text-muted-foreground ml-2">({items.length})</span>
              </div>
              <div className="space-y-2">
                {items.map((nom) => (
                  <Card
                    key={nom.id}
                    className={`cursor-pointer transition-all hover:shadow-sm ${selectedNomina?.id === nom.id ? 'border-l-4 border-l-primary shadow-sm' : 'border-l-4 border-l-transparent'}`}
                    onClick={() => selectNomina(nom)}
                  >
                    <CardContent className="p-3">
                      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
                        <div className="flex min-w-0 flex-1 items-start gap-3">
                          <div className={`w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold shrink-0 ${avatarColor(nom.estado)}`}>
                            {iniciales(nom.trabajador?.nombre || '?')}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-start gap-2">
                              <button type="button" className="min-w-0 text-left font-semibold [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-primary" onClick={(e) => { e.stopPropagation(); selectNomina(nom); }}>{nom.trabajador?.nombre}</button>
                              <span className={`text-xs font-medium px-2 py-0.5 rounded-full shrink-0 ${badgeColor(nom.estado)}`}>
                                {badgeText(nom.estado)}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                              <span>{nom.trabajador?.rol}</span>
                              <span>·</span>
                              <span>{mostrarInstanteBogota(nom.fechaInicio)} — {mostrarInstanteBogota(nom.fechaFin)}</span>
                            </div>
                            <div className="text-xs text-muted-foreground mt-0.5">
                              Comisiones {formatCOP(Number(nom.totalComisiones))}
                              {Number(nom.comisionPagadaCaja ?? 0) > 0 && <> − pagado en caja {formatCOP(Number(nom.comisionPagadaCaja))}</>}
                              {' '}+ Salario {formatCOP(Number(nom.salario))}
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 lg:block lg:shrink-0 lg:border-0 lg:pt-0 lg:text-right">
                          <div className="font-bold text-lg [overflow-wrap:anywhere]">{formatCOP(Number(nom.total))}</div>
                          {nom.estado === 'PAGADA' && nom.redondeo && <ChipsRedondeo r={nom.redondeo} total={Number(nom.total)} />}
                          {canManage && nom.estado === 'PENDIENTE' && (
                            <div className="flex flex-wrap gap-1 lg:mt-1">
                              <Button size="sm" variant="outline" className="text-xs h-11 px-2 py-0 sm:h-8 lg:h-6" onClick={(e) => { e.stopPropagation(); pagarNomina(nom); }} disabled={payingId === nom.id}>💵 Pagar</Button>
                              <Button size="sm" variant="ghost" className="text-xs h-11 px-2 py-0 sm:h-8 lg:h-6 text-red-600 hover:text-red-700 hover:bg-red-50" onClick={(e) => { e.stopPropagation(); anularNomina(nom); }} disabled={payingId === nom.id}>Anular</Button>
                            </div>
                          )}
                          {canManage && nom.estado === 'PAGADA' && (
                            <Button size="sm" variant="ghost" className="text-xs h-11 px-2 py-0 sm:h-8 lg:h-6 text-red-600 hover:text-red-700 hover:bg-red-50 lg:mt-1" onClick={(e) => { e.stopPropagation(); anularNomina(nom); }} disabled={payingId === nom.id}>Anular</Button>
                          )}
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const suscribirVista = (actualizar: () => void) => {
  window.addEventListener('popstate', actualizar)
  window.addEventListener('nomina:vista', actualizar)
  return () => { window.removeEventListener('popstate', actualizar); window.removeEventListener('nomina:vista', actualizar) }
}
const vistaActual = () => new URLSearchParams(window.location.search).get('vista') === 'comisiones' ? 'comisiones' : 'liquidaciones'
const vistaServidor = () => 'liquidaciones'

export default function NominaPage() {
  const { data: session, status } = useSession()
  const vista = useSyncExternalStore(suscribirVista, vistaActual, vistaServidor)
  const role = session?.user?.role
  function cambiarVista(value: string) {
    const url = new URL(window.location.href)
    if (value === 'comisiones') url.searchParams.set('vista', value)
    else url.searchParams.delete('vista')
    window.history.replaceState(window.history.state, '', url.toString())
    window.dispatchEvent(new Event('nomina:vista'))
  }
  if (status === 'loading') return <p className="p-4" role="status">Cargando Nómina…</p>
  if (!session || (role !== 'ADMIN' && role !== 'CONTADOR')) return <p className="p-4" role="alert">No tienes permiso para consultar Nómina.</p>
  return <div className="-mx-6 p-3 space-y-4 sm:mx-0 sm:p-4">
    <h1 className="text-2xl font-bold">💰 Nómina</h1>
    <nav className="flex border-b border-gray-200" aria-label="Vistas de Nómina">
      {[['liquidaciones', 'Liquidaciones'], ['comisiones', 'Comisiones pagadas']].map(([value, label]) => <button key={value} type="button" className={`min-h-11 flex-1 px-3 py-3 text-sm font-semibold sm:flex-none sm:px-4 border-b-2 focus-visible:outline-2 focus-visible:outline-blue-600 ${vista === value ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-transparent'}`} aria-pressed={vista === value} onClick={() => cambiarVista(value)}>{label}</button>)}
    </nav>
    {role === 'ADMIN' && <ComisionesPorRevisar />}
    {vista === 'comisiones' ? <HistorialComisiones key={session.user.id} /> : <Liquidaciones key={`${session.user.id}:${role}`} />}
  </div>
}

/** #1029 HU-06 parte 2: en una nómina pagada con redondeo, lo entregado y cómo quedó el saldo del trabajador. */
function ChipsRedondeo({ r, total }: { r: NonNullable<Nomina['redondeo']>; total: number }) {
  const entregadoDistinto = Math.round(r.entregado * 100) !== Math.round(total * 100)
  const antes = Math.round(r.antes * 100)
  const despues = Math.round(r.despues * 100)
  if (!entregadoDistinto && antes === 0 && despues === 0) return null
  return (
    <div className="flex flex-wrap gap-1 lg:mt-1 lg:flex-col lg:items-end" data-testid="nomina-redondeo-chips">
      {entregadoDistinto && <span className="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-bold text-green-800">Entregado {formatCurrency(r.entregado)}</span>}
      {antes !== 0 && <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${antes > 0 ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-900'}`}>
        {antes > 0 ? `+${formatCurrency(r.antes)} del pago anterior` : `−${formatCurrency(-r.antes)} del pago anterior`}
      </span>}
      {despues !== 0 && <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${despues > 0 ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-900'}`}>
        {despues > 0 ? `+${formatCurrency(r.despues)} para su próximo pago` : `−${formatCurrency(-r.despues)} para su próximo pago`}
      </span>}
    </div>
  )
}
