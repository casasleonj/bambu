'use client'

import { DIAS_MAX_PRODUCCION_ATRASADA } from '@/lib/produccion-fecha'
import { useState, useMemo, useEffect } from 'react'
import { Modal } from '@/components/modal'
import { toast } from 'sonner'
import type { PreviewData, ProduccionRegistro } from './types'
import { TURNO_LABEL } from './types'
import { AcompanantesProduccion, EQUIPO_VACIO, equipoParaEnviar, erroresEquipo, repartoEnPantalla, type EquipoTurno } from '@/components/produccion/acompanantes-produccion'

/** #630 F4B-2: el equipo guardado del turno, para corregirlo. */
function equipoInicial(registro: ProduccionRegistro | null): EquipoTurno {
  const filas = (registro?.participantes ?? []).map((p, i) => ({
    clave: `g${i}`, trabajadorId: p.trabajadorId, empaco: p.empaco, entubo: p.entubo, monto: Number(p.montoPacaAgua), extra: Number(p.extraPacaAgua),
  }))
  return filas.length ? { formaPago: registro?.formaPago === 'OFICINA' ? 'OFICINA' : 'SELLADOR', filas } : EQUIPO_VACIO
}
const diaBogota = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })

const diaCorto = (iso: string) => new Date(iso).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', timeZone: 'America/Bogota' }).replace('.', '')
import { diferenciaFisica } from '@/lib/produccion-conteo'
import { fechaProduccionSinVerificar, mensajeProduccionSinVerificar, hayCargaSinVerificar, esConflictoBodega } from '@/lib/foto-bodega'
// #740: lectura del 409 STOCK_INICIAL_CAMBIO (mismo formato que el aviso del cierre).
import { leerCambioStockInicial, type CambioStockInicial } from '@/components/cierre/stock-inicial-cambio'

interface ProduccionEditModalProps {
  open: boolean
  onClose: () => void
  registro: ProduccionRegistro | null
  onSaved: () => void
  /** #630 F4A: otra persona cambió el registro; el padre recarga y vuelve a abrir con la versión nueva. */
  onRecargar?: () => void
}

interface EditFormData {
  /** #630 F4A: una sola cifra de unidades buenas por producto. */
  producidoAgua: number
  producidoHielo: number
  /** null = «sin dato» (campo vacío): no es lo mismo que contar 0. */
  stockFinFisicoAgua: number | null
  stockFinFisicoHielo: number | null
  conteoFinalAlcance: 'TURNO' | 'DIA'
  filtradasAgua: number
  filtradasHielo: number
  rotasAgua: number
  rotasHielo: number
  consumoInternoAgua: number
  consumoInternoHielo: number
  botellonesLlenados: number
  stockFinBotellones: number
  obs: string
}

function buildInitialForm(registro: ProduccionRegistro | null): EditFormData {
  if (!registro) {
    return {
      producidoAgua: 0, producidoHielo: 0,
      stockFinFisicoAgua: null, stockFinFisicoHielo: null, conteoFinalAlcance: 'TURNO',
      filtradasAgua: 0, filtradasHielo: 0,
      rotasAgua: 0, rotasHielo: 0,
      consumoInternoAgua: 0, consumoInternoHielo: 0,
      botellonesLlenados: 0,
      stockFinBotellones: 0,
      obs: '',
    }
  }
  const agua = registro.items.find(i => i.producto === 'PACA_AGUA')
  const hielo = registro.items.find(i => i.producto === 'PACA_HIELO')
  return {
    producidoAgua: agua?.producido ?? 0,
    producidoHielo: hielo?.producido ?? 0,
    stockFinFisicoAgua: agua?.stockFinFisico ?? null,
    stockFinFisicoHielo: hielo?.stockFinFisico ?? null,
    conteoFinalAlcance: registro.conteoFinalAlcance ?? 'TURNO',
    filtradasAgua: agua?.filtradas ?? 0,
    filtradasHielo: hielo?.filtradas ?? 0,
    rotasAgua: agua?.rotas ?? 0,
    rotasHielo: hielo?.rotas ?? 0,
    consumoInternoAgua: agua?.consumoInterno ?? 0,
    consumoInternoHielo: hielo?.consumoInterno ?? 0,
    botellonesLlenados: registro.items.find(i => i.producto === 'BOTELLON')?.producido ?? 0,
    stockFinBotellones: registro.items.find(i => i.producto === 'BOTELLON')?.stockFinFisico ?? 0,
    obs: registro.obs ?? '',
  }
}

/** #1029 HU-03-B: ajuste de revisión incluido en el esperado guardado (0 si no hubo). */
const ajusteDe = (i: { stockFinEsperado: number; stockIni: number; producido: number; ventas: number } | undefined) =>
  i ? i.stockFinEsperado - i.stockIni - i.producido + i.ventas : 0

export function ProduccionEditModal({ open, onClose, registro, onSaved, onRecargar }: ProduccionEditModalProps) {
  const [formData, setFormData] = useState<EditFormData>(() => buildInitialForm(registro))
  const [equipo, setEquipo] = useState<EquipoTurno>(() => equipoInicial(registro))
  const [errorEquipo, setErrorEquipo] = useState<string | null>(null)
  const [tarifaEquipo, setTarifaEquipo] = useState<{ comPacaAgua: number; comPacaHielo: number } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  // #740: inicial que el servidor dijo que es el vigente tras un 409. Se envía al confirmar y se usa para recalcular
  // la diferencia en pantalla; sin esto el modal reenviaba siempre el inicial viejo y la persona no podía confirmar.
  const [inicialAjustado, setInicialAjustado] = useState<{ agua?: number; hielo?: number } | null>(null)
  const [avisoInicial, setAvisoInicial] = useState<CambioStockInicial | null>(null)
  // #630 F4A: conflicto de edición simultánea (409 PRODUCCION_CONCURRENTE). `versionBase` = versión que se acepta pisar.
  const [errorTarifa, setErrorTarifa] = useState<string | null>(null)
  const [conflicto, setConflicto] = useState<{ actualizadoEn: string; agua: number; hielo: number } | null>(null)
  const [versionBase, setVersionBase] = useState<string | null>(null)
  const [vistaReconteo, setVistaReconteo] = useState<PreviewData | null>(null)
  const [errorReconteo, setErrorReconteo] = useState(false)
  const [revisionReconteo, setRevisionReconteo] = useState(false)
  const [intentoReconteo, setIntentoReconteo] = useState(0)

  // Reset form when registro changes
  if (open && registro && formData.obs !== (registro.obs ?? '')) {
    // Simple heuristic; in practice we use key prop from parent
  }

  const agua = useMemo(() => registro?.items.find(i => i.producto === 'PACA_AGUA'), [registro])
  const hielo = useMemo(() => registro?.items.find(i => i.producto === 'PACA_HIELO'), [registro])

  const botellon = registro?.items.find(i => i.producto === 'BOTELLON')
  const recuentaAgua = formData.stockFinFisicoAgua != null && formData.stockFinFisicoAgua !== (agua?.stockFinFisico ?? null)
  const recuentaHielo = formData.stockFinFisicoHielo != null && formData.stockFinFisicoHielo !== (hielo?.stockFinFisico ?? null)
  const recuentaBot = !!botellon && formData.stockFinBotellones !== botellon.stockFinFisico
  const recuenta = recuentaAgua || recuentaHielo || recuentaBot
  const idRegistro = registro?.id
  useEffect(() => {
    if (!open || !idRegistro || !recuenta) return
    const ctrl = new AbortController()
    void (async () => {
      try {
        const res = await fetch('/api/produccion/preview?registroId=' + encodeURIComponent(idRegistro), { signal: ctrl.signal })
        if (!res.ok) throw new Error('preview')
        const datos = await res.json() as PreviewData
        if (!datos.bodega) throw new Error('preview')
        if (!ctrl.signal.aborted) { setVistaReconteo(datos); setErrorReconteo(false) }
      } catch { if (!ctrl.signal.aborted) setErrorReconteo(true) }
    })()
    return () => ctrl.abort()
  }, [open, idRegistro, recuenta, intentoReconteo])
  const sinEvidencia = !!vistaReconteo?.bodega && ((recuentaAgua && vistaReconteo.bodega.movimientos.agua.incierta) || (recuentaHielo && vistaReconteo.bodega.movimientos.hielo.incierta) || (recuentaBot && vistaReconteo.bodega.movimientos.botellon.incierta))
  const fotosReconteo=[...(recuentaAgua?[vistaReconteo?.bodega?.movimientos.agua]:[]),...(recuentaHielo?[vistaReconteo?.bodega?.movimientos.hielo]:[]),...(recuentaBot?[vistaReconteo?.bodega?.movimientos.botellon]:[])]
  const fechaIncierta=fechaProduccionSinVerificar(fotosReconteo)
  const cargaIncierta=fotosReconteo.some(hayCargaSinVerificar)
  const bloqueoBodega = recuenta && (!vistaReconteo?.bodega || errorReconteo || revisionReconteo || sinEvidencia)
  const prodAgua = formData.producidoAgua
  const prodHielo = formData.producidoHielo

  const iniAgua = inicialAjustado?.agua ?? (recuentaAgua ? vistaReconteo?.stockIniAgua : undefined) ?? agua?.stockIni ?? 0
  const iniHielo = inicialAjustado?.hielo ?? (recuentaHielo ? vistaReconteo?.stockIniHielo : undefined) ?? hielo?.stockIni ?? 0
  // #1029 HU-03-B: el esperado guardado ya trae los ajustes de revisión del día; se conservan al recalcular.
  const stockFinEsperadoAgua = recuentaAgua && vistaReconteo?.bodega ? vistaReconteo.bodega.esperadoPrevio.agua + prodAgua : iniAgua + ajusteDe(agua) + prodAgua - (agua?.ventas ?? 0)
  const stockFinEsperadoHielo = recuentaHielo && vistaReconteo?.bodega ? vistaReconteo.bodega.esperadoPrevio.hielo + prodHielo : iniHielo + ajusteDe(hielo) + prodHielo - (hielo?.ventas ?? 0)

  const perdidasAgua = useMemo(() => formData.rotasAgua + formData.filtradasAgua + formData.consumoInternoAgua, [formData])
  const perdidasHielo = useMemo(() => formData.rotasHielo + formData.filtradasHielo + formData.consumoInternoHielo, [formData])

  // Sin conteo físico («sin dato») no hay diferencia que calcular: mismo criterio que el servidor.
  const diferenciaAgua = diferenciaFisica(stockFinEsperadoAgua, formData.stockFinFisicoAgua, perdidasAgua)
  const diferenciaHielo = diferenciaFisica(stockFinEsperadoHielo, formData.stockFinFisicoHielo, perdidasHielo)
  const hayConteoFinal = formData.stockFinFisicoAgua !== null || formData.stockFinFisicoHielo !== null

  // #618: botellones llenos (sin pérdidas)
  const esperadoBotellon = recuentaBot && vistaReconteo?.bodega ? vistaReconteo.bodega.esperadoPrevio.botellon + formData.botellonesLlenados : (botellon?.stockIni ?? 0) + ajusteDe(botellon) + formData.botellonesLlenados - (botellon?.ventas ?? 0)
  const diferenciaBotellon = botellon?.fotoBodega && !botellon.conteoFinalAt && !recuentaBot ? 0 : esperadoBotellon - formData.stockFinBotellones
  const hayDiferencia = !bloqueoBodega && (diferenciaAgua !== 0 || diferenciaHielo !== 0 || (botellon !== undefined && diferenciaBotellon !== 0))

  // #630 F4B-2: el equipo solo se envía si cambió; así una corrección de conteo no toca lo ya repartido.
  const equipoCambio = JSON.stringify(equipoParaEnviar(equipo)) !== JSON.stringify(equipoParaEnviar(equipoInicial(registro)))
  const erroresAcomp = Object.keys(erroresEquipo(equipo, registro?.trabajadorId ?? '')).length > 0
  const repartoSePasa = repartoEnPantalla(equipo, { agua: formData.producidoAgua, hielo: formData.producidoHielo }, tarifaEquipo).pasa
  const bloqueoEquipo = erroresAcomp ? 'Abre «¿Quién te acompañó?» y revisa lo marcado en rojo.' : repartoSePasa ? 'Las partes se pasan del total del equipo.' : null

  const handleSubmit = async () => {
    if (!registro || bloqueoEquipo || bloqueoBodega) return
    if (hayDiferencia && !formData.obs.trim()) {
      toast.error('Si hay diferencia de stock debés explicar la causa en observaciones')
      return
    }

    setSubmitting(true)
    setErrorTarifa(null)
    setErrorEquipo(null)
    try {
      const res = await fetch(`/api/produccion/${registro.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          obs: formData.obs,
          // #630 F4A: precondición de versión; `confirmarVersion` sustituye la vieja tras «Aplicar mi cambio encima».
          expectedUpdatedAt: versionBase ?? registro.updatedAt,
          ...(recuenta && vistaReconteo?.bodega ? { huellaBodegaEsperada: vistaReconteo.bodega.huella } : {}),
          conteoFinalAlcance: hayConteoFinal ? formData.conteoFinalAlcance : null,
          botellonesLlenados: formData.botellonesLlenados,
          // #740: el inicial que esta pantalla cree vigente. Si el servidor sabe que cambió (un cierre
          // atrasado del día anterior movió el ancla), responde 409 y pide revisar en vez de guardar.
          stockInicialEsperado: {
            stockIniAgua: iniAgua,
            stockIniHielo: iniHielo,
            ...(recuentaBot && vistaReconteo ? { stockIniBotellon: vistaReconteo.stockIniBotellon } : {}),
          },
          // Registros anteriores a #618 no tienen ítem de botellones: sin conteo se asume que cuadra.
          ...(botellon ? { stockFinBotellones: formData.stockFinBotellones } : {}),
          ...(equipoCambio ? { equipo: equipoParaEnviar(equipo) } : {}),
          items: [
            {
              producto: 'PACA_AGUA',
              producido: formData.producidoAgua,
              stockFinFisico: formData.stockFinFisicoAgua,
              filtradas: formData.filtradasAgua,
              rotas: formData.rotasAgua,
              consumoInterno: formData.consumoInternoAgua,
            },
            {
              producto: 'PACA_HIELO',
              producido: formData.producidoHielo,
              stockFinFisico: formData.stockFinFisicoHielo,
              filtradas: formData.filtradasHielo,
              rotas: formData.rotasHielo,
              consumoInterno: formData.consumoInternoHielo,
            },
          ],
        }),
      })
      const data = await res.json()
      if (res.ok && data.success) {
        toast.success('Producción actualizada correctamente')
        onSaved()
        onClose()
      } else if (res.status === 409 && data.error?.code === 'PRODUCCION_CONCURRENTE') {
        // Nada se guardó. La persona elige: ver lo nuevo (se pierde lo digitado) o aplicar su cambio sobre la versión nueva.
        const i = data.error?.impacto ?? {}
        setConflicto({ actualizadoEn: String(i.actualizadoEn ?? ''), agua: Number(i.producidoAgua ?? 0), hielo: Number(i.producidoHielo ?? 0) })
      } else if (res.status === 409 && esConflictoBodega(data.error?.code)) {
        setVistaReconteo(null); setRevisionReconteo(true); setErrorReconteo(false); setIntentoReconteo(x => x+1)
      } else if (res.status === 409 && data.error?.code === 'STOCK_INICIAL_CAMBIO') {
        // #740: no se guardó nada. Se explica qué cambió y se recarga el registro para que la
        // persona vea el inicial vigente; su conteo físico y sus observaciones siguen en el formulario.
        const cambio = leerCambioStockInicial(data.error?.impacto)
        if (cambio) {
          // Se adopta el valor vigente y el formulario queda abierto con lo digitado: la persona revisa y vuelve a guardar.
          setInicialAjustado((previo) => ({
            agua: cambio.agua?.ahora ?? previo?.agua,
            hielo: cambio.hielo?.ahora ?? previo?.hielo,
          }))
          setAvisoInicial(cambio)
        } else {
          toast.error(data.error?.message || 'Cambió el stock inicial de este día.')
        }
      } else if (res.status === 422 && data.error?.code === 'TARIFA_NO_INTERPRETABLE') {
        // #630 F4B-1: no se guardó nada; la tarifa de esa fecha no se pudo leer. Se queda abierto para reintentar.
        setErrorTarifa(data.error?.message || 'No se pudo calcular la comisión: la tarifa de ese día no se pudo leer. No se guardó nada.')
      } else if (data.error?.code === 'PAGO_YA_REGISTRADO' || data.error?.code === 'REPARTO_SUPERA_TOTAL' || String(data.error?.code ?? '').startsWith('EQUIPO_')) {
        // #630 F4B-2: no se guardó nada. Queda escrito junto al botón (un aviso que se va se pierde).
        setErrorEquipo(data.error?.message || 'No se pudo cambiar el equipo de este turno.')
      } else {
        toast.error(data.error?.message || 'Error al actualizar')
      }
    } catch {
      toast.error('Error al actualizar')
    } finally {
      setSubmitting(false)
    }
  }

  const numberField = (label: string, value: number, onChange: (v: number) => void) => (
    <div>
      <label className="block text-sm text-gray-600 mb-1">{label}</label>
      <input
        type="number"
        min="0"
        value={value || ''}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full p-2 border rounded-lg focus:ring-2 focus:ring-blue-500"
      />
    </div>
  )

  /** Conteo físico opcional: vacío = «sin dato» (null), distinto de escribir 0. */
  const campoOpcional = (label: string, value: number | null, onChange: (v: number | null) => void, testid: string) => (
    <div>
      <label className="block text-sm text-gray-600 mb-1">{label}</label>
      <input
        type="number"
        min="0"
        value={value ?? ''}
        placeholder="Aún no se cuenta"
        data-testid={testid}
        onChange={(e) => onChange(e.target.value === '' ? null : Math.max(0, Math.trunc(Number(e.target.value))))}
        className="w-full p-2 border rounded-lg focus:ring-2 focus:ring-blue-500"
      />
    </div>
  )

  return (
    <Modal open={open} onClose={onClose} title={`Editar producción — ${registro?.trabajador.nombre} (${registro ? (TURNO_LABEL[registro.turno] ?? registro.turno) : ''})`}>
      <div className="space-y-6 max-h-[80vh] overflow-y-auto p-1">
        <p className="text-sm text-gray-500">
          Se puede corregir la producción de hoy y de los {DIAS_MAX_PRODUCCION_ATRASADA} días anteriores mientras el día no esté cerrado. El sistema recalculará automáticamente las diferencias y comisiones.
        </p>

        {recuenta && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="reconteo-bodega">
          <b>Nuevo conteo de bodega</b>
          {sinEvidencia ? <p>{fechaIncierta?mensajeProduccionSinVerificar(fechaIncierta)+(cargaIncierta?' También revisa las cargas.':''):'Hay una carga sin verificar. Revisa el embarque antes de cambiar el conteo.'}</p> : vistaReconteo?.bodega ? <p>Debería haber: {recuentaAgua && <>agua {stockFinEsperadoAgua - perdidasAgua}; </>}{recuentaHielo && <>hielo {stockFinEsperadoHielo - perdidasHielo}; </>}{recuentaBot && <>botellones {esperadoBotellon}.</>} Solo cambia la foto de lo que vuelves a contar.</p> : <p>{errorReconteo ? 'No pudimos actualizar las cifras. Conservamos lo digitado.' : 'Buscando las cifras vigentes…'}</p>}
          {revisionReconteo && <p>El inventario cambió; revisa los nuevos números antes de guardar.</p>}
          {(errorReconteo || sinEvidencia) && <button type="button" className="underline min-h-11" onClick={() => { setErrorReconteo(false); setIntentoReconteo(x=>x+1) }}>Reintentar</button>}
          {revisionReconteo && vistaReconteo?.bodega && !sinEvidencia && !errorReconteo && <button type="button" className="underline min-h-11 ml-2" onClick={() => setRevisionReconteo(false)}>Ya revisé el conteo</button>}
        </div>}
        {registro?.tarifaComision?.origen === 'VERSION' && (
          <div data-testid="aviso-tarifa-version" className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
            Comisión calculada con la tarifa vigente el <b>{diaCorto(registro.fecha)}</b> (agua {registro.tarifaComision.comPacaAgua} · hielo {registro.tarifaComision.comPacaHielo}).
            Si cambias la tarifa después, este registro no se recalcula.
          </div>
        )}
        {registro?.tarifaComision?.origen === 'ACTUAL' && (
          <div data-testid="aviso-tarifa-actual" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            No hay una tarifa registrada para el <b>{diaCorto(registro.fecha)}</b>; se usó la tarifa actual del trabajador. Registra la tarifa vigente en Trabajadores para fijarla.
          </div>
        )}
        {errorTarifa && (
          <div role="alert" data-testid="error-tarifa" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{errorTarifa}</div>
        )}

        {avisoInicial && (
          <div role="alert" data-testid="aviso-stock-inicial" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <p className="font-semibold">Cambió el stock inicial de este día. No se guardó nada.</p>
            <p>
              {[avisoInicial.agua && `Agua: ${avisoInicial.agua.antes} → ${avisoInicial.agua.ahora}`,
                avisoInicial.hielo && `Hielo: ${avisoInicial.hielo.antes} → ${avisoInicial.hielo.ahora}`,
                avisoInicial.botellon && `Botellones: ${avisoInicial.botellon.antes} → ${avisoInicial.botellon.ahora}`]
                .filter(Boolean).join(' · ')}
            </p>
            <p>Tu conteo y tus observaciones siguen aquí. Revisa la diferencia y pulsa «Guardar cambios» para confirmar el valor nuevo.</p>
          </div>
        )}

        {conflicto && (
          <div role="alert" data-testid="aviso-edicion-concurrente" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <p className="font-semibold">Otra persona editó este registro mientras lo corregías.</p>
            <p>Ahora dice {conflicto.agua} pacas de agua; tú ibas a guardar {formData.producidoAgua}. No se guardó nada.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" data-testid="ver-version-nueva" className="rounded-lg border border-amber-400 bg-white px-3 py-2 font-semibold"
                onClick={() => { setConflicto(null); onRecargar?.() }}>Ver la versión nueva</button>
              <button type="button" data-testid="aplicar-mi-cambio" className="rounded-lg bg-amber-600 px-3 py-2 font-semibold text-white"
                onClick={() => { setVersionBase(conflicto.actualizadoEn); setConflicto(null) }}>Aplicar mi cambio encima</button>
            </div>
            <p className="mt-1 text-xs">«Aplicar mi cambio encima» reemplaza lo que escribió la otra persona; después pulsa «Guardar cambios».</p>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="bg-blue-50 border border-blue-100 p-4 rounded-xl">
            <h3 className="font-semibold text-blue-800 mb-3">💧 Agua</h3>
            <div className="mb-3">
              {numberField('Pacas producidas', formData.producidoAgua, (v) => setFormData({ ...formData, producidoAgua: v }))}
              {agua && agua.conteoA !== agua.conteoB && (
                <p className="mt-1 text-xs text-gray-500" data-testid="formato-anterior-agua">(formato anterior: A {agua.conteoA} · B {agua.conteoB})</p>
              )}
            </div>
            {campoOpcional('Conteo final', formData.stockFinFisicoAgua, (v) => setFormData({ ...formData, stockFinFisicoAgua: v }), 'edit-fin-agua')}
            <div className="grid grid-cols-3 gap-2 mt-3">
              {numberField('Rotas', formData.rotasAgua, (v) => setFormData({ ...formData, rotasAgua: v }))}
              {numberField('Filtradas', formData.filtradasAgua, (v) => setFormData({ ...formData, filtradasAgua: v }))}
              {numberField('Consumo', formData.consumoInternoAgua, (v) => setFormData({ ...formData, consumoInternoAgua: v }))}
            </div>
          </div>

          <div className="bg-cyan-50 border border-cyan-100 p-4 rounded-xl">
            <h3 className="font-semibold text-cyan-800 mb-3">🧊 Hielo</h3>
            <div className="mb-3">
              {numberField('Pacas producidas', formData.producidoHielo, (v) => setFormData({ ...formData, producidoHielo: v }))}
              {hielo && hielo.conteoA !== hielo.conteoB && (
                <p className="mt-1 text-xs text-gray-500" data-testid="formato-anterior-hielo">(formato anterior: A {hielo.conteoA} · B {hielo.conteoB})</p>
              )}
            </div>
            {campoOpcional('Conteo final', formData.stockFinFisicoHielo, (v) => setFormData({ ...formData, stockFinFisicoHielo: v }), 'edit-fin-hielo')}
            <div className="grid grid-cols-3 gap-2 mt-3">
              {numberField('Rotas', formData.rotasHielo, (v) => setFormData({ ...formData, rotasHielo: v }))}
              {numberField('Filtradas', formData.filtradasHielo, (v) => setFormData({ ...formData, filtradasHielo: v }))}
              {numberField('Consumo', formData.consumoInternoHielo, (v) => setFormData({ ...formData, consumoInternoHielo: v }))}
            </div>
          </div>
        </div>

        <div className="bg-gray-50 border p-4 rounded-xl">
          <h3 className="font-semibold text-gray-800 mb-3">🫙 Botellones de agua</h3>
          <div className="grid grid-cols-2 gap-3">
            {numberField('Botellones llenados', formData.botellonesLlenados, (v) => setFormData({ ...formData, botellonesLlenados: v }))}
            {numberField('Conteo final botellones', formData.stockFinBotellones, (v) => setFormData({ ...formData, stockFinBotellones: v }))}
          </div>
          <p className="text-xs text-gray-500 mt-2">Llenados, no vendidos: la comisión del sellador usa los llenados.</p>
        </div>

        {hayConteoFinal && (
          <div data-testid="edit-alcance">
            <label className="block text-sm text-gray-600 mb-1" htmlFor="edit-alcance-select">El conteo final es…</label>
            <select id="edit-alcance-select" className="w-full p-2 border rounded-lg" value={formData.conteoFinalAlcance}
              onChange={(e) => setFormData({ ...formData, conteoFinalAlcance: e.target.value === 'DIA' ? 'DIA' : 'TURNO' })}>
              <option value="TURNO">Del turno</option>
              <option value="DIA">Del día</option>
            </select>
          </div>
        )}

        {(diferenciaAgua !== 0 || diferenciaHielo !== 0) && (
          <div className={`p-4 rounded-lg text-sm border ${diferenciaAgua < 0 || diferenciaHielo < 0 ? 'bg-red-50 border-red-200' : 'bg-amber-50 border-amber-200'}`}>
            <p className={`font-semibold ${diferenciaAgua < 0 || diferenciaHielo < 0 ? 'text-red-700' : 'text-amber-700'}`}>
              Diferencia detectada: Agua {diferenciaAgua > 0 ? `-${diferenciaAgua}` : diferenciaAgua < 0 ? `+${Math.abs(diferenciaAgua)}` : '0'} · Hielo {diferenciaHielo > 0 ? `-${diferenciaHielo}` : diferenciaHielo < 0 ? `+${Math.abs(diferenciaHielo)}` : '0'}
            </p>
          </div>
        )}

        {registro && (
          <AcompanantesProduccion selladorId={registro.trabajadorId} selladorNombre={registro.trabajador.nombre} fecha={diaBogota(registro.fecha)}
            pacas={{ agua: formData.producidoAgua, hielo: formData.producidoHielo }} equipo={equipo} onChange={setEquipo} onTarifa={setTarifaEquipo}
            disabled={submitting} cargarEquipoDelSellador={false} />
        )}

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            {hayDiferencia ? 'Explicar diferencia *' : 'Observaciones'}
          </label>
          <textarea
            value={formData.obs}
            onChange={(e) => setFormData({ ...formData, obs: e.target.value })}
            className="w-full p-3 border rounded-lg focus:ring-2 focus:ring-blue-500"
            rows={3}
            placeholder={hayDiferencia ? 'Explicá la causa de la diferencia...' : 'Observaciones opcionales...'}
          />
        </div>

        <div className="flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-xl font-semibold hover:bg-gray-200 transition-colors"
          >
            Cancelar
          </button>
          <button
            onClick={handleSubmit}
            disabled={submitting || !!bloqueoEquipo || bloqueoBodega}
            data-testid="produccion-editar-guardar"
            className="flex-1 bg-blue-600 text-white py-3 rounded-xl font-semibold hover:bg-blue-700 transition-colors disabled:opacity-50"
          >
            {submitting ? 'Guardando...' : errorTarifa ? 'Reintentar' : 'Guardar cambios'}
          </button>
        </div>
        {errorEquipo && <p className="rounded-lg bg-red-50 p-2 text-sm text-red-800" role="alert" data-testid="produccion-editar-error-equipo">{errorEquipo}</p>}
        {bloqueoEquipo && <p className="text-center text-xs font-semibold text-red-700" data-testid="produccion-editar-motivo">{bloqueoEquipo}</p>}
      </div>
    </Modal>
  )
}
