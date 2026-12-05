'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '@/components/modal'
import { MoneyDisplay } from '@/components/money-display'
import { CATEGORIAS_TRASLADO, ETIQUETA_CATEGORIA, ROLES_TRABAJADOR_ADMINISTRATIVOS, type CategoriaTraslado } from '@/lib/fiado-traslado-motivo'
import { clasificarRespuesta, importeConfirmado, type ResultadoTraslado } from './trasladar-fiado-vista'
import type { Pedido } from './types'

interface Trabajador { id: string; nombre: string; apellido?: string | null; rol?: string }
type Paso = 'datos' | 'confirmar' | 'enviando' | 'listo'

interface Props {
  pedido: Pedido
  monto: number
  userRole?: string | null
  onClose: () => void
  /** Se llama cuando el servidor pudo haber cambiado (éxito o saldo cambió) para recargar Fiados. */
  onCambio: () => void
}

const nombreTrabajador = (t: Trabajador) => [t.nombre, t.apellido].filter(Boolean).join(' ')

/** #865 F3b: traslado de UN pedido en dos pasos. Idempotente: la misma `key` se reutiliza al reintentar. */
export function TrasladarFiadoDialog({ pedido, monto, userRole, onClose, onCambio }: Props) {
  const [trabajadores, setTrabajadores] = useState<Trabajador[] | null>(null)
  const [errorLista, setErrorLista] = useState(false)
  const [workerId, setWorkerId] = useState('')
  const [categoria, setCategoria] = useState<CategoriaTraslado | ''>('')
  const [detalle, setDetalle] = useState('')
  const [escrito, setEscrito] = useState('')
  const [paso, setPaso] = useState<Paso>('datos')
  const [resultado, setResultado] = useState<ResultadoTraslado | null>(null)
  const key = useRef(crypto.randomUUID())

  useEffect(() => {
    let vivo = true
    fetch('/api/trabajadores?activo=true', { signal: AbortSignal.timeout(10_000) })
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { trabajadores?: Trabajador[] }) => { if (vivo) setTrabajadores(d.trabajadores ?? []) })
      .catch(() => { if (vivo) setErrorLista(true) })
    return () => { vivo = false }
  }, [])

  const elegido = useMemo(() => trabajadores?.find(t => t.id === workerId), [trabajadores, workerId])
  // D10: si el responsable es administrativo se necesita una segunda aprobación que aún no existe: se avisa y no se continúa.
  const necesitaSegunda = Boolean(elegido?.rol && ROLES_TRABAJADOR_ADMINISTRATIVOS.includes(elegido.rol))
  const puedeContinuar = Boolean(elegido) && !necesitaSegunda && categoria !== '' && (categoria !== 'OTRO' || detalle.trim().length > 0)

  const enviar = async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setResultado({ tipo: 'reintentable', mensaje: 'Necesitas conexión para trasladar. No se guarda para después.' })
      setPaso('listo')
      return
    }
    setPaso('enviando')
    try {
      const res = await fetch(`/api/pedidos/${pedido.id}/trasladar-fiado`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workerId, category: categoria, detail: detalle.trim() || undefined, key: key.current, version: pedido.versionTraslado }),
        signal: AbortSignal.timeout(20_000),
      })
      const json = await res.json().catch(() => null) as { monto?: number; error?: { message?: string; code?: string } } | null
      const r = clasificarRespuesta(res.status, json?.error?.code, json?.monto, json?.error?.message ?? 'No se pudo trasladar.')
      setResultado(r)
      if (r.tipo === 'ok' || r.tipo === 'saldo-cambio') onCambio()
    } catch {
      setResultado({ tipo: 'reintentable', mensaje: 'No se pudo confirmar el traslado. Revisa tu conexión y reintenta: no se duplicará.' })
    }
    setPaso('listo')
  }

  const titulo = `Trasladar pedido #${pedido.numero} a trabajador`
  return <Modal open onClose={paso === 'enviando' ? () => undefined : onClose} title={titulo} data-testid="trasladar-fiado-dialog" className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-4 shadow-xl">
    <div className="space-y-4">
      <h2 className="text-lg font-bold">{titulo}</h2>
      <p className="text-sm text-gray-600">Saldo a trasladar: <strong><MoneyDisplay value={monto} userRole={userRole} /></strong> · de {pedido.nombreCli}</p>

      {paso === 'datos' && <>
        {errorLista && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">No se pudo cargar la lista de trabajadores. Cierra y reintenta.</p>}
        <label className="block text-sm font-medium">Trabajador responsable
          <select aria-label="Trabajador responsable" value={workerId} onChange={e => setWorkerId(e.target.value)} disabled={!trabajadores} className="mt-1 min-h-11 w-full rounded-lg border p-2 text-sm">
            <option value="">{trabajadores ? 'Elige una persona' : 'Cargando…'}</option>
            {trabajadores?.map(t => <option key={t.id} value={t.id}>{nombreTrabajador(t)}</option>)}
          </select></label>
        {necesitaSegunda && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">El responsable es administrativo: este traslado necesita la aprobación de otro administrador, y esa aprobación aún no está disponible. Elige otra persona.</p>}
        <fieldset className="space-y-1"><legend className="text-sm font-medium">Motivo (obligatorio)</legend>
          {CATEGORIAS_TRASLADO.map(c => <label key={c} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="radio" name="categoria-traslado" checked={categoria === c} onChange={() => setCategoria(c)} />{ETIQUETA_CATEGORIA[c]}</label>)}</fieldset>
        <label className="block text-sm font-medium">{categoria === 'OTRO' ? 'Describe el motivo (obligatorio)' : 'Detalle (opcional)'}
          <textarea aria-label="Detalle del motivo" value={detalle} onChange={e => setDetalle(e.target.value)} rows={3} maxLength={3900} className="mt-1 w-full rounded-lg border p-2 text-sm" /></label>
        <p className="text-sm text-gray-600">Autoriza: <strong>Tú ({userRole ?? 'sesión actual'})</strong></p>
        <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"><strong>Esta acción no se deshace.</strong> La deuda pasa del cliente al trabajador y queda registrada con quién la autorizó.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="min-h-11 rounded-lg border px-4" onClick={onClose}>Cancelar</button>
          <button type="button" className="min-h-11 rounded-lg bg-blue-600 px-4 text-white disabled:opacity-50" disabled={!puedeContinuar} onClick={() => setPaso('confirmar')}>Continuar</button>
        </div></>}

      {paso === 'confirmar' && <>
        <p className="text-sm">Vas a pasar <strong><MoneyDisplay value={monto} userRole={userRole} /></strong> a <strong>{elegido ? nombreTrabajador(elegido) : ''}</strong>. Para confirmar, escribe el importe exacto.</p>
        <label className="block text-sm font-medium">Importe a trasladar
          <input aria-label="Importe a trasladar" inputMode="decimal" value={escrito} onChange={e => setEscrito(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border p-2 text-sm" /></label>
        {escrito && !importeConfirmado(escrito, monto) && <p role="status" className="text-sm text-red-700">El importe no coincide.</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="min-h-11 rounded-lg border px-4" onClick={() => setPaso('datos')}>Atrás</button>
          <button type="button" className="min-h-11 rounded-lg bg-red-600 px-4 text-white disabled:opacity-50" disabled={!importeConfirmado(escrito, monto)} onClick={enviar}>Trasladar</button>
        </div></>}

      {paso === 'enviando' && <p role="status" className="rounded-lg border p-4 text-center text-sm">Trasladando… no cierres esta pantalla.</p>}

      {paso === 'listo' && resultado && <>
        {resultado.tipo === 'ok' && <p role="status" className="rounded-lg border border-green-300 bg-green-50 p-3 text-sm text-green-900">Listo. Se trasladó <MoneyDisplay value={resultado.monto || monto} userRole={userRole} /> a {elegido ? nombreTrabajador(elegido) : 'el trabajador'}.</p>}
        {resultado.tipo === 'saldo-cambio' && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">El saldo cambió mientras confirmabas. No se trasladó nada; revisa el saldo actualizado y vuelve a intentarlo.</p>}
        {resultado.tipo === 'no-activado' && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">El traslado todavía no está activado. No se cambió nada.</p>}
        {(resultado.tipo === 'rechazo' || resultado.tipo === 'reintentable') && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">{resultado.mensaje}</p>}
        <div className="flex justify-end gap-2">
          {resultado.tipo === 'reintentable' && <button type="button" className="min-h-11 rounded-lg bg-blue-600 px-4 text-white" onClick={enviar}>Reintentar</button>}
          <button type="button" className="min-h-11 rounded-lg border px-4" onClick={onClose}>Cerrar</button>
        </div></>}
    </div>
  </Modal>
}
