'use client'

import { useRef, useState } from 'react'
import { Modal } from '@/components/modal'
import { generateUUID } from '@/lib/uuid'
import { PRODUCT_CODES } from '@/modules/embarques/domain/value-objects/Carga'
import { toast } from 'sonner'
import { conservarComandoRuta,resolverComandoRuta,resultadoInciertoRuta,marcarRevisionComandoRuta } from '@/lib/db/comando-ruta'
import { useComandoRuta } from '@/hooks/use-comando-ruta'

const etiquetas: Record<(typeof PRODUCT_CODES)[number], string> = {
  PACA_AGUA: 'Pacas de agua', PACA_HIELO: 'Pacas de hielo',
  BOTELLON: 'Botellones', BOLSA_AGUA: 'Bolsas de agua', BOLSA_HIELO: 'Bolsas de hielo',
}

export function RecargaModal({ embarqueId, userId, onClose, onDone }: { embarqueId: string; userId:string; onClose: () => void; onDone: () => void }) {
  const [cantidades, setCantidades] = useState<Record<string, string>>({})
  const [confirmada, setConfirmada] = useState(false)
  const [cargando, setCargando] = useState(false)
  const [incierto, setIncierto] = useState(false)
  const [error, setError] = useState('')
  const offlineId = useRef(generateUUID())
  const enviando = useRef(false)
  const {lectura}=useComandoRuta(userId,embarqueId,'recarga')
  const guardada=lectura.estado==='propio'?lectura.comando:null
  const pendiente=incierto||Boolean(guardada)
  const ajena=lectura.estado==='ajeno'
  const carga = PRODUCT_CODES.map(producto => ({ producto, cantidad: Number(cantidades[producto] || 0) }))
  const valida = carga.some(i => i.cantidad > 0) && carga.every(i => Number.isSafeInteger(i.cantidad) && i.cantidad >= 0 && i.cantidad <= 10000)

  const registrar = async () => {
    if ((!guardada && (!valida || !confirmada)) || enviando.current || guardada?.enRevisionAt || ajena || lectura.estado==='error' || lectura.estado==='cargando') return
    enviando.current = true
    setCargando(true)
    setError('')
    try {
      const registro=guardada ?? await conservarComandoRuta({ownerId:userId,embarqueId,accion:'recarga',url:`/api/embarques/${embarqueId}/recarga`,offlineId:offlineId.current,body:{offlineId:offlineId.current,carga:carga.filter(i=>i.cantidad>0),mercanciaCargada:true},etiqueta:'Recarga física'})
      const r = await fetch(registro.url, {
        method: 'POST', headers: { 'Content-Type': 'application/json','X-Bambu-Owner-Id':userId },
        body: registro.body, credentials:'include', signal:AbortSignal.timeout(10000),
      })
      const data = await r.json()
      if (!r.ok || !data.success) {
        if(pendiente && !resultadoInciertoRuta(r.status) && !r.ok) await marcarRevisionComandoRuta(registro,'Recarga pendiente de revisar físicamente antes de registrar otra.')
        else if (pendiente || resultadoInciertoRuta(r.status) || (r.ok && !data.success)) setIncierto(true)
        else { await resolverComandoRuta(registro); offlineId.current=generateUUID() }
        setError(data.error?.message || 'No se pudo registrar la recarga'); return
      }
      await resolverComandoRuta(registro)
      toast.success('Recarga registrada. Ya se actualizó la carga del embarque.')
      onDone()
    } catch { setIncierto(true); setError('No se pudo confirmar el resultado. Reintenta sin cambiar los datos. No registres la misma carga otra vez.') }
    finally { enviando.current = false; setCargando(false) }
  }

  return <Modal open onClose={() => { if (!cargando && !pendiente) onClose() }} title="Registrar recarga">
    <div className="space-y-4">
      <p className="text-sm text-gray-700">Registra lo que realmente se cargó en este vehículo, no lo que solicita el repartidor. El sistema revisa el espacio disponible y conserva el mismo embarque.</p>
      {PRODUCT_CODES.map(producto => <label key={producto} className="flex items-center justify-between gap-3 text-sm">
        {etiquetas[producto]}
        <input type="number" min={0} max={10000} step={1} value={cantidades[producto] ?? ''} disabled={cargando || pendiente || ajena} onChange={e => {
          setConfirmada(false); setCantidades(prev => ({ ...prev, [producto]: e.target.value }))
        }} className="w-24 rounded-lg border p-2" />
      </label>)}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={confirmada} disabled={cargando || pendiente || ajena} onChange={e => setConfirmada(e.target.checked)} />
        Confirmo que estas unidades ya están cargadas en el vehículo.
      </label>
      {guardada?.enRevisionAt && <p role="alert" className="text-sm text-amber-800">Recarga en revisión. Comprueba la carga física con la oficina antes de registrar otra.</p>}
      {pendiente && !guardada?.enRevisionAt && <p role="status" className="text-amber-800 text-sm">Resultado sin confirmar. Reintenta exactamente esta recarga; no registres otra.</p>}
      {lectura.estado==='error' && <p role="alert" className="text-sm text-red-700">No se pudo comprobar el registro en este dispositivo. Cierra y vuelve a abrir antes de registrar.</p>}
      {ajena && <p role="alert" className="text-sm text-amber-800">Otra sesión tiene una recarga pendiente de verificar.</p>}
      {error && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-800">{error}</p>}
      <button type="button" disabled={(!guardada && (!valida || !confirmada)) || cargando || Boolean(guardada?.enRevisionAt) || ajena || lectura.estado==='cargando' || lectura.estado==='error'} onClick={registrar} className="w-full rounded-lg bg-blue-600 py-3 text-white disabled:opacity-50">
        {cargando ? 'Registrando…' : pendiente ? 'Verificar la misma recarga' : 'Registrar recarga'}
      </button>
      {pendiente && <button type="button" disabled={cargando} onClick={onClose} className="w-full rounded-lg border p-2">Salir y verificar después (se conserva la recarga)</button>}
    </div>
  </Modal>
}
