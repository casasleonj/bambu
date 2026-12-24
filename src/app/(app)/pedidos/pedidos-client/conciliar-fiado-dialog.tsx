'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '@/components/modal'
import { MAX_SOPORTE_865 } from '@/lib/fiado-conciliacion-limites-865'
import type { EvidenciaConciliacion865 } from '@/lib/fiado-conciliacion-soportes-865'
import type { leerCandidatosConciliacion865 } from '@/lib/fiado-conciliacion-candidatos-865'
import type { proponerConciliacion865 } from '@/lib/fiado-conciliacion-propuesta-865'

type Candidatos = Awaited<ReturnType<typeof leerCandidatosConciliacion865>>
type Propuesta = Exclude<ReturnType<typeof proponerConciliacion865>, { estado: 'REQUIERE_REVISION' }>
type Preview = { estado: 'PREVIEW'; propuesta: Propuesta; versionRevision: string; versionPropuesta: string;
  facturaOrigenNumero: string; facturaDestinoNumero: string; receptorR1: { nombre: string; activo: boolean };
  receptorR2: { nombre: string; activo: boolean } | null; fechaR1: string; fechaR2: string; montoR1Centavos: number; montoR2Centavos: number; metodoR1: string; metodoR2: string }
type Resultado = { conciliacionId: string; casoId: string; montoCentavos: number; pendienteRevisionR1Centavos: number; pendienteRevisionR2Centavos: number }
type Trabajador = { id: string; nombre: string; apellido?: string | null; activo: boolean }
type Documento = EvidenciaConciliacion865['reciboR1']
type Campo = 'reciboR1' | 'cajaR1' | 'intencionR2'
const endpoint = '/api/cartera/conciliaciones'
const control = 'mt-1 min-h-11 w-full min-w-0 rounded-lg border p-2 text-sm'
const boton = 'min-h-11 rounded-lg border px-4 text-sm disabled:opacity-50'
const principal = boton + ' bg-blue-600 text-white'
const money = (centavos: number) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', minimumFractionDigits: centavos % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(centavos / 100)
const fecha = (iso: string) => new Date(iso).toLocaleString('es-CO', { timeZone: 'America/Bogota' })
const campos: { clave: Campo; titulo: string; ayuda: string }[] = [
  { clave: 'reciboR1', titulo: 'Recibo del pago histórico (R1)', ayuda: 'Constancia del pago que recibió el trabajador, para la primera factura.' },
  { clave: 'cajaR1', titulo: 'Revisión de caja del pago histórico', ayuda: 'Soporte independiente de que ese dinero no quedó registrado ni llegó a caja.' },
  { clave: 'intencionR2', titulo: 'Intención del segundo pago (R2)', ayuda: 'Constancia de que este pago correspondía a la factura que estás conciliando.' },
]
class ErrorConciliacion extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message) }
}
async function consultar<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(30000), ...init })
  const json = await res.json()
  if (!res.ok || !json.success) throw new ErrorConciliacion(json.error?.message || 'No se pudo consultar.', res.status, json.error?.code)
  return json
}
function archivoBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result.split(',')[1] ?? '') : reject(new Error('Archivo inválido'))
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}
function Soporte({ campo, onChange }: { campo: typeof campos[number]; onChange: (d: Documento | null) => void }) {
  const [referencia, setReferencia] = useState('')
  const [archivo, setArchivo] = useState<File | null>(null)
  const [error, setError] = useState('')
  const secuencia = useRef(0)
  useEffect(() => {
    const n = secuencia.current
    let vivo = true
    if (!archivo || !referencia.trim()) return
    archivoBase64(archivo).then(base64 => {
      if (vivo && secuencia.current === n) onChange({ referencia: referencia.trim(), base64 })
    }).catch(() => { if (vivo && secuencia.current === n) setError('No se pudo leer el archivo.') })
    return () => { vivo = false }
  }, [archivo, referencia, onChange])
  return <fieldset className="min-w-0 space-y-2 rounded-lg border p-3">
    <legend className="text-sm font-medium">{campo.titulo}</legend>
    <p className="text-xs text-gray-600">{campo.ayuda}</p>
    <label className="block text-sm">Referencia original
      <input className={control} value={referencia} maxLength={160} onChange={e => { secuencia.current++; onChange(null); setReferencia(e.target.value) }} /></label>
    <label className="block text-sm">Archivo (PDF, JPG o PNG; máximo 900 KiB)
      <input className={control} type="file" accept="application/pdf,image/jpeg,image/png" onChange={e => {
        secuencia.current++; onChange(null); setError(''); const f = e.target.files?.[0]
        if (!f) return setArchivo(null)
        if (f.size > MAX_SOPORTE_865 || !f.size) { setArchivo(null); setError('El archivo excede el tamaño permitido o está vacío.'); e.target.value = ''; return }
        setArchivo(f)
      }} /></label>
    {archivo && <p className="break-all text-xs text-gray-600">{archivo.name}</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </fieldset>
}

export function ConciliarFiadoDialog({ facturaId, facturaNumero, onClose, onCambio }: {
  facturaId: string; facturaNumero: string | number; onClose: () => void; onCambio: () => void
}) {
  const storage = 'bambu-conciliacion-865:' + facturaId
  const [candidatos, setCandidatos] = useState<Candidatos | null>(null)
  const [trabajadores, setTrabajadores] = useState<Trabajador[]>([])
  const [pago, setPago] = useState('')
  const [receptor, setReceptor] = useState('')
  const [dia, setDia] = useState('')
  const [hora, setHora] = useState('')
  const [metodo, setMetodo] = useState<EvidenciaConciliacion865['metodoR1']>('EFECTIVO')
  const [monto, setMonto] = useState('')
  const [desde, setDesde] = useState('')
  const [hasta, setHasta] = useState('')
  const [docs, setDocs] = useState<Partial<Record<Campo, Documento>>>({})
  const [atestacion, setAtestacion] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [entrada, setEntrada] = useState<EvidenciaConciliacion865 | null>(null)
  const [pendiente, setPendiente] = useState(() => {
    try { return typeof window === 'undefined' ? '' : sessionStorage.getItem(storage) ?? '' } catch { return '' }
  })
  const [recuperar, setRecuperar] = useState(false)
  const [noEncontrada, setNoEncontrada] = useState(false)
  const [resultado, setResultado] = useState<Resultado | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const setters = useMemo(() => Object.fromEntries(campos.map(({ clave }) => [clave, (doc: Documento | null) =>
    setDocs(prev => { const next = { ...prev }; if (doc) next[clave] = doc; else delete next[clave]; return next })])) as Record<Campo, (doc: Documento | null) => void>, [])
  const cargar = async (ventana = '') => {
    setError(''); setCandidatos(null); setPago('')
    try {
      const data = await consultar<{ resultado: Candidatos }>(endpoint + '/candidatos?facturaDestinoId=' + encodeURIComponent(facturaId) + ventana)
      setCandidatos(data.resultado)
      if (data.resultado.estado === 'LECTURA' && data.resultado.candidatos.length === 1) setPago(data.resultado.candidatos[0].pagoId)
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo consultar el historial.') }
  }
  useEffect(() => {
    let vivo = true
    consultar<{ resultado: Candidatos }>(endpoint + '/candidatos?facturaDestinoId=' + encodeURIComponent(facturaId)).then(d => {
      if (!vivo) return
      setCandidatos(d.resultado)
      if (d.resultado.estado === 'LECTURA' && d.resultado.candidatos.length === 1) setPago(d.resultado.candidatos[0].pagoId)
    }).catch(() => { if (vivo) setError('No se pudo consultar el historial.') })
    consultar<{ trabajadores: Trabajador[] }>('/api/trabajadores?rol=REPARTIDOR&activo=all')
      .then(d => { if (vivo) setTrabajadores(d.trabajadores) }).catch(() => { if (vivo) setError('No se pudo cargar la lista de repartidores.') })
    return () => { vivo = false }
  }, [facturaId])
  const seleccionado = candidatos?.estado === 'LECTURA' ? candidatos.candidatos.find(c => c.pagoId === pago) : null
  const centavos = /^\d+(?:[.,]\d{1,2})?$/.test(monto.trim()) ? Math.round(Number(monto.replace(',', '.')) * 100) : 0
  const listo = pago && receptor && dia && hora && centavos > 0 && centavos <= 9_999_999_999 && docs.reciboR1 && docs.cajaR1 && docs.intencionR2 && atestacion
  const ejecutar = async (fn: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true; setBusy(true); setError('')
    try { await fn() } catch (e) { setError(e instanceof ErrorConciliacion ? e.message : 'No pudimos confirmar el resultado. Verifica la conexión y consulta antes de reintentar.') }
    finally { lock.current = false; setBusy(false) }
  }
  const revisar = () => ejecutar(async () => {
    if (!listo || !docs.reciboR1 || !docs.cajaR1 || !docs.intencionR2) return
    const evidencia: EvidenciaConciliacion865 = { facturaDestinoId: facturaId, pagoR2Id: pago, receptorR1Id: receptor,
      fechaR1: new Date(dia + 'T' + hora + ':00-05:00').toISOString(), metodoR1: metodo, montoR1Centavos: centavos,
      reciboR1: docs.reciboR1, cajaR1: docs.cajaR1, intencionR2: docs.intencionR2, revisionAdministrativa: true }
    const r = await consultar<{ resultado: Preview | { estado: 'REQUIERE_REVISION'; motivo: string } }>(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion: 'PREVIEW', evidencia }) })
    if (r.resultado.estado !== 'PREVIEW') { setError('Los soportes o los registros no permiten conciliar con certeza. No se cambió ningún saldo.'); return }
    setEntrada(evidencia); setPreview(r.resultado)
  })
  const finalizar = (r: Resultado) => {
    setResultado(r); setPendiente(''); setEntrada(null); setDocs({}); setPreview(null)
    try { sessionStorage.removeItem(storage) } catch { /* La referencia no contiene documentos ni dinero. */ }
    onCambio()
  }
  const confirmar = () => ejecutar(async () => {
    if (!preview || !entrada || preview.propuesta.estado !== 'PROPUESTA_DISTINTA') return
    const key = pendiente || crypto.randomUUID()
    // No iniciar la operación si no podemos conservar la referencia de recuperación.
    sessionStorage.setItem(storage, key); setPendiente(key); setRecuperar(false); setNoEncontrada(false)
    try {
      const r = await consultar<{ resultado: Resultado }>(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'CONFIRMAR', evidencia: entrada, versionPropuesta: preview.versionPropuesta,
          versionRevision: preview.versionRevision, requestKey: key }) })
      finalizar(r.resultado)
    } catch (err) {
      // Una respuesta definitiva de rechazo en el primer intento no es un
      // resultado incierto. Nunca descartar una clave previamente incierta.
      if (!pendiente && err instanceof ErrorConciliacion && (err.status === 409 && ['CONCILIACION_865_VERSION_OBSOLETA','CONCILIACION_865_CONFLICTO','CONCILIACION_865_DUPLICADO_REQUIERE_REVISION'].includes(err.code ?? ''))) {
        sessionStorage.removeItem(storage); setPendiente('')
        setPreview(null); setEntrada(null); setDocs({}); setAtestacion(false)
        void cargar()
      }
      throw err
    }
  })
  const comprobar = () => ejecutar(async () => {
    const r = await consultar<{ resultado: ({ estado: 'REGISTRADA' } & Resultado) | { estado: 'NO_ENCONTRADA' } }>(endpoint + '?requestKey=' + encodeURIComponent(pendiente))
    if (r.resultado.estado === 'REGISTRADA') finalizar(r.resultado)
    else {
      setNoEncontrada(true)
      setError('Todavía no aparece registrada. Puedes consultar nuevamente o revisar los soportes para reintentar la misma solicitud, sin generar otra.')
    }
  })
  return <Modal open onClose={() => { if (!lock.current) onClose() }} title={'Conciliar factura ' + facturaNumero}
    data-testid="conciliar-fiado-dialog" className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-4 shadow-xl">
    <div className="min-w-0 space-y-4">
      <h2 className="text-lg font-bold">Conciliar factura {facturaNumero}</h2>
      <p className="text-sm text-gray-600">Corrige a qué factura pertenece un pago. No es un cobro nuevo ni un cargo al trabajador.</p>
      {error && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{error}</p>}
      {resultado ? <div role="status" className="space-y-2 rounded-lg border border-green-300 bg-green-50 p-3 text-sm text-green-900">
        <strong>Conciliación registrada</strong><p>Valor aplicado: {money(resultado.montoCentavos)}. Ingreso nuevo: $0. Cargo al trabajador: $0.</p><p>El faltante quedó como caso en revisión.</p>
        {(resultado.pendienteRevisionR1Centavos > 0 || resultado.pendienteRevisionR2Centavos > 0) && <p>Quedan en revisión: R1 {money(resultado.pendienteRevisionR1Centavos)}, R2 {money(resultado.pendienteRevisionR2Centavos)}. No se aplicaron automáticamente.</p>}
      </div> : pendiente && !recuperar ? <div className="space-y-3 rounded-lg border p-3 text-sm">
        <p>Consulta el resultado de esta solicitud antes de volver a registrar. No se conservan los documentos al cerrar o recargar.</p>
        <button type="button" className={principal} disabled={busy} onClick={comprobar}>Consultar resultado</button>
        {noEncontrada && !entrada && <button type="button" className={boton} disabled={busy} onClick={() => { setRecuperar(true); setError(''); void cargar() }}>Volver a aportar soportes para la misma solicitud</button>}
        {entrada && preview && <button type="button" className={boton} disabled={busy} onClick={confirmar}>Reintentar la misma solicitud</button>}
      </div> : preview ? <div className="space-y-3">
        <h3 className="font-semibold">Revisa antes de confirmar</h3>
        {pendiente && <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">Esta revisión conserva la misma referencia. Si la solicitud anterior ya se registró, no se aplicará un segundo pago.</p>}
        <div className="grid gap-2 sm:grid-cols-2 text-sm">
          <div className="rounded border p-3"><b>Pago histórico (R1)</b><p>{preview.receptorR1.nombre}{!preview.receptorR1.activo && ' · Inactivo'}</p><p>{fecha(preview.fechaR1)} · {preview.metodoR1}</p><p>{money(preview.montoR1Centavos)}</p></div>
          <div className="rounded border p-3"><b>Pago registrado (R2)</b>{preview.receptorR2 && <p>{preview.receptorR2.nombre}{!preview.receptorR2.activo && ' · Inactivo'}</p>}<p>{fecha(preview.fechaR2)} · {preview.metodoR2}</p><p>{money(preview.montoR2Centavos)}</p></div>
        </div>
        <div className="rounded-lg border divide-y text-sm">
          {[[preview.facturaOrigenNumero, preview.propuesta.facturaA], [preview.facturaDestinoNumero, preview.propuesta.facturaDestino]].map(([numero, factura], i) => {
            const f = factura as Propuesta['facturaA']
            return <div key={i} className="flex flex-wrap justify-between gap-2 p-3"><b>Factura {String(numero)}</b><span>{money(f.saldoAntesCentavos)} → {money(f.saldoPropuestoCentavos)}</span></div>
          })}
        </div>
        <p className="text-sm">Se aplican {money(preview.propuesta.montoCentavos)}. El faltante de {money(preview.propuesta.faltantePropuesto.montoCentavos)} quedará en revisión, sin cargo automático. Nuevo ingreso: $0.</p>
        {preview.propuesta.parcial && <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm">Conciliación parcial. Pendiente de revisar: R1 {money(preview.propuesta.pendienteRevisionR1Centavos)}, R2 {money(preview.propuesta.pendienteRevisionR2Centavos)}.</p>}
        {preview.propuesta.estado === 'PROPUESTA_DUPLICADO' && <p role="alert" className="text-sm text-amber-900">El pago duplicado requiere revisión del excedente. No se aplicará a otra factura.</p>}
        <div className="flex flex-wrap justify-end gap-2"><button type="button" className={boton} disabled={busy} onClick={() => { setPreview(null); setEntrada(null); setDocs({}); setAtestacion(false) }}>Volver a revisar soportes</button>
          <button type="button" className={principal} disabled={busy || preview.propuesta.estado !== 'PROPUESTA_DISTINTA'} onClick={confirmar}>Confirmar conciliación</button></div>
      </div> : <>
        {!candidatos && <p role="status" className="text-sm">{error ? 'No se pudo consultar el historial.' : 'Consultando pagos registrados…'} {error && <button type="button" className={boton} onClick={() => cargar()}>Reintentar</button>}</p>}
        {candidatos?.estado === 'ACOTAR_PERIODO' && <div className="space-y-2"><p className="text-sm">Hay muchos pagos. Acota el período para identificar el recibo.</p>
          <label className="block text-sm">Desde<input type="date" className={control} value={desde} onChange={e => setDesde(e.target.value)} /></label>
          <label className="block text-sm">Hasta (inclusive)<input type="date" className={control} value={hasta} onChange={e => setHasta(e.target.value)} /></label>
          <button type="button" className={boton} disabled={!desde || !hasta || desde > hasta} onClick={() => {
            const fin = new Date(hasta + 'T00:00:00-05:00'); fin.setTime(fin.getTime() + 86400000)
            void cargar('&desde=' + encodeURIComponent(new Date(desde + 'T00:00:00-05:00').toISOString()) + '&hasta=' + encodeURIComponent(fin.toISOString()))
          }}>Buscar</button></div>}
        {candidatos?.estado === 'REQUIERE_REVISION' && <p role="alert" className="text-sm">{candidatos.motivo === 'ENTREGA_PENDIENTE' ? 'Completa la entrega antes de conciliar los pagos históricos. No se cambió ningún saldo.' : candidatos.motivo === 'RECIBO_REUTILIZADO' ? 'Esta factura ya tiene una conciliación histórica. Consulta el historial de conciliaciones; no se puede repetir el acto.' : 'La identidad de la factura requiere revisión. No se cambió ningún saldo.'}</p>}
        {candidatos?.estado === 'LECTURA' && (!candidatos.candidatos.length ? <p className="text-sm">No encontramos un pago con vínculo comprobado. Revisa los soportes antes de continuar.</p> : <fieldset disabled={busy} className="space-y-3">
          <label className="block text-sm font-medium">Segundo pago (R2) registrado en otra factura
            <select className={control} value={pago} onChange={e => setPago(e.target.value)}><option value="">Elige el pago</option>{candidatos.candidatos.map(c => <option key={c.pagoId} value={c.pagoId}>Factura {c.facturaOrigen.numero} · {money(c.montoCentavos)} · {c.receptor.nombre} · {fecha(c.fecha)}</option>)}</select></label>
          {seleccionado && <div className="break-words rounded-lg bg-gray-50 p-3 text-sm">
            <p>Factura {seleccionado.facturaOrigen.numero} · {money(seleccionado.montoCentavos)}</p>
            <p>{seleccionado.receptor.nombre} · {fecha(seleccionado.fecha)}</p>
          </div>}
          <h3 className="font-semibold">Pago histórico (R1)</h3>
          <label className="block text-sm font-medium">Quién recibió ese dinero<select className={control} value={receptor} onChange={e => setReceptor(e.target.value)}><option value="">Elige el repartidor</option>{trabajadores.map(t => <option key={t.id} value={t.id}>{t.nombre} {t.apellido}{!t.activo && ' · Inactivo'}</option>)}</select></label>
          <div className="grid min-w-0 gap-2 sm:grid-cols-2"><label className="block min-w-0 text-sm">Fecha<input type="date" className={control} value={dia} onChange={e => setDia(e.target.value)} /></label><label className="block min-w-0 text-sm">Hora (Colombia)<input type="time" className={control} value={hora} onChange={e => setHora(e.target.value)} /></label></div>
          <label className="block text-sm">Valor recibido en pesos<input className={control} inputMode="decimal" placeholder="Ej. 23000 o 23000,50" value={monto} onChange={e => setMonto(e.target.value)} /><span className="block text-xs text-muted-foreground mt-1">Escribe el valor sin separadores de miles.</span></label>
          <label className="block text-sm">Medio de pago<select className={control} value={metodo} onChange={e => setMetodo(e.target.value as typeof metodo)}><option>EFECTIVO</option><option>NEQUI</option><option>DAVIPLATA</option><option>TRANSFERENCIA</option></select></label>
          {campos.map(campo => <Soporte key={campo.clave} campo={campo} onChange={setters[campo.clave]} />)}
          <label className="flex items-start gap-2 rounded-lg border p-3 text-sm"><input type="checkbox" className="mt-1" checked={atestacion} onChange={e => setAtestacion(e.target.checked)} />Confirmo que revisé los tres soportes: el pago histórico fue recibido, no quedó registrado ni llegó a caja, y el segundo pago correspondía a esta factura.</label>
          <button type="button" disabled={!listo || busy} className={principal} onClick={revisar}>Revisar conciliación</button>
        </fieldset>)}
      </>}
      {busy && <p role="status" className="text-sm">Consultando… no cierres la ventana.</p>}
      <div className="flex justify-end"><button type="button" disabled={busy} className={boton} onClick={onClose}>{resultado || pendiente ? 'Cerrar' : 'Cancelar'}</button></div>
    </div>
  </Modal>
}
