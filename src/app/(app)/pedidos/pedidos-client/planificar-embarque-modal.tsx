'use client'

import { useEffect, useState, useRef } from 'react'
import Link from 'next/link'
import { Modal } from '@/components/modal'
import { useAsignarEmbarque } from '@/hooks/use-asignar-embarque'
import { PRODUCT_CODES } from '@/modules/embarques/domain/value-objects/Carga'
import { AsignacionParcialEditor, calcularAsignacion, type CantidadesElegidas } from '../../embarques/asignacion-parcial'
import { generateUUID } from '@/lib/uuid'
import { calcularPesoDesdeCarga, totalUnidadesCarga, type StockSnapshot } from '@/lib/embarque-capacidad'
import type { CandidatoPlanificacion, LecturaPlanificacion } from '@/lib/planificar-embarque'
import { RecargaModal } from '../../embarques/[id]/mission-detail/recarga-modal'
import type { Embarque } from './types'

const PRODUCTOS: Record<keyof StockSnapshot, string> = {
  PACA_AGUA: 'Pacas de agua', PACA_HIELO: 'Pacas de hielo', BOTELLON: 'Botellones',
  BOLSA_AGUA: 'Bolsas de agua', BOLSA_HIELO: 'Bolsas de hielo',
}

function Cantidades({ valores }: { valores: StockSnapshot }) {
  const filas = PRODUCT_CODES.filter(p => valores[p] > 0)
  return <span>{filas.length ? filas.map(p => `${valores[p]} ${PRODUCTOS[p].toLowerCase()}`).join(' · ') : 'Ninguna unidad'}</span>
}

interface Props {
  pedidoId: string
  actorId: string | null
  userRole: string | null
  embarquesCache: Embarque[]
  onClose: () => void
  onDone: () => void
}

export function PlanificarEmbarqueModal({ pedidoId, actorId, userRole, embarquesCache, onClose, onDone }: Props) {
  const [lectura, setLectura] = useState<LecturaPlanificacion | null>(null)
  const [seleccion, setSeleccion] = useState('')
  const [cantidades,setCantidades]=useState<CantidadesElegidas>({})
  const [verParcial,setVerParcial]=useState(false)
  const [referencia,setReferencia]=useState(generateUUID)
  const [recarga, setRecarga] = useState<CandidatoPlanificacion | null>(null)
  const [consultando, setConsultando] = useState(true)
  const [error, setError] = useState('')
  const [epoch, setEpoch] = useState(0)
  const [rechazo, setRechazo] = useState('')
  const [offline, setOffline] = useState(false)
  const submittingRef = useRef(false)
  const { asignar, submitting } = useAsignarEmbarque({ ownerId: actorId ?? undefined })

  useEffect(() => {
    const ctrl = new AbortController()
    let viva = true
    void (async () => {
      try {
        const res = await fetch(`/api/pedidos/${encodeURIComponent(pedidoId)}/enviar`, {
          credentials: 'include', cache: 'no-store', signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(12_000)]),
        })
        const datos = await res.json()
        if (!res.ok || !datos.success) throw new Error(datos.error?.message || 'No se pudo consultar la disponibilidad.')
        if (!viva) return
        setLectura(datos)
        setError('')
        setOffline(false)
      } catch (e) {
        if (!viva) return
        setError(e instanceof Error ? e.message : 'No se pudo consultar la disponibilidad.')
        // Solo un fallo de transporte permite mantener un plan por sincronizar.
        // Un rechazo explícito del servidor nunca se trata como modo sin red.
        setOffline(e instanceof TypeError || (e instanceof DOMException && e.name === 'TimeoutError'))
      } finally {
        if (viva) setConsultando(false)
      }
    })()
    return () => { viva = false; ctrl.abort() }
  }, [pedidoId, epoch])

  function actualizar() {
    setConsultando(true)
    setLectura(null)
    setOffline(false)
    setEpoch(n => n + 1)
  }

  const candidatos = lectura?.embarques ?? []
  const elegido = candidatos.find(e => e.id === seleccion)
  const cacheElegido = !lectura && offline ? embarquesCache.find(e => e.id === seleccion && ['ABIERTO', 'EN_RUTA'].includes(e.estado)) : undefined
  const faltantes = elegido?.proyeccion.faltantesParaCargar
  const necesitaCarga = !!faltantes && totalUnidadesCarga(faltantes) > 0
  const parcial = lectura?.pedido&&elegido?.proyeccion.estadoCarga==='VERIFICADA' ? calcularAsignacion([lectura.pedido],cantidades,elegido.proyeccion.disponibles):null
  const reservas=parcial?.reservasParciales??[]
  const parcialValida=!!elegido&&!!parcial&&reservas.length>0&&!parcial.incorrecta&&parcial.faltantes.length===0 &&
    elegido.proyeccion.comprometidas+totalUnidadesCarga(parcial.totales)<=(lectura?.maxUnidades??0) &&
    (elegido.proyeccion.pesoActualKg??Infinity)+calcularPesoDesdeCarga(parcial.totales)<=elegido.trabajador.capacidadKg
  const puedeAsignar = !!actorId && !consultando && (
    (!!elegido && !error && (reservas.length?parcialValida:!necesitaCarga && !elegido.proyeccion.motivoLimite && elegido.proyeccion.estadoCarga !== 'NO_VERIFICADA')) || (!!cacheElegido && !reservas.length)
  )
  const disponibleParaRecarga = elegido && !error && necesitaCarga && !elegido.proyeccion.motivoLimite && elegido.proyeccion.estadoCarga === 'VERIFICADA'
  async function confirmar() {
    if (!puedeAsignar || submittingRef.current) return
    submittingRef.current = true
    setRechazo('')
    try {
      const resultado = reservas.length
        ? await asignar(pedidoId, seleccion, { reservaOperacionId: referencia, reservasParciales: reservas })
        : await asignar(pedidoId, seleccion)
      if (resultado.status !== 'error') {
        if (resultado.status === 'ok') onDone()
        onClose()
      } else {
        setRechazo(resultado.error)
        actualizar()
      }
    } catch {
      setRechazo('No se pudo confirmar la asignación. Verifica el estado antes de reintentar.')
      actualizar()
    } finally { submittingRef.current = false }
  }

  // No montar dos diálogos simultáneos; conservar el pedido y el embarque al
  // volver. Una recarga es un movimiento físico independiente, no asignación.
  if (recarga) return <RecargaModal embarqueId={recarga.id} userId={actorId ?? ''}
    propuestaCarga={recarga.proyeccion.faltantesParaCargar ?? undefined}
    onClose={() => { setRecarga(null); actualizar() }}
    onDone={() => { setRecarga(null); actualizar() }} />

  return <Modal open title="Planificar en embarque"
    className="w-full max-w-md min-w-0 bg-white rounded-xl shadow-xl p-4 sm:p-6"
    onClose={() => { if (!submitting) onClose() }} data-testid="planificar-embarque-modal">
    <div className="space-y-3 text-sm">
      {consultando && <p role="status">Consultando la disponibilidad del embarque…</p>}
      {lectura && !consultando && <p className="text-gray-600">Máximo configurado: <strong>{lectura.maxUnidades} unidades</strong>. La mercancía libre se verifica por producto.</p>}
      {rechazo && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-900">{rechazo}</p>}
      {error && !consultando && <div className="rounded-lg bg-amber-50 p-3" role="alert">
        <p>{error}</p>
        {offline && <p>Sin conexión: puedes preparar la asignación a un embarque conocido, pero queda pendiente de verificar al sincronizar. No prometas mercancía todavía.</p>}
        <button type="button" className="underline mt-1" onClick={actualizar}>Volver a consultar</button>
      </div>}
      {lectura && !consultando && !candidatos.length && <p className="text-gray-600">No hay embarques abiertos o en ruta. <Link className="text-blue-700 underline" href="/embarques">Ir a Embarques</Link>.</p>}
      <div role="list" className="space-y-2 max-h-[42vh] overflow-y-auto min-w-0">
        {candidatos.map(e => {
          const p = e.proyeccion
          const falta = p.faltantesParaCargar && totalUnidadesCarga(p.faltantesParaCargar) > 0
          return <button key={e.id} type="button" aria-pressed={e.id === seleccion} disabled={submitting || consultando}
            onClick={() => { setSeleccion(e.id); setRechazo(''); setCantidades({}); setVerParcial(false); setReferencia(generateUUID()) }}
            className={`block w-full text-left rounded-lg border-2 p-3 min-w-0 ${e.id === seleccion ? 'border-blue-600 bg-blue-50' : 'border-gray-200'}`}>
            <span className="flex flex-wrap justify-between gap-1 font-semibold">
              <span>{e.trabajador.nombre}</span><span>{e.estado === 'EN_RUTA' ? 'En ruta' : 'En preparación'}</span>
            </span>
            <span className="block text-gray-500 text-xs mt-1">{e.numeroViajeDia !== null ? `Embarque ${e.numeroViajeDia} · ` : ''}ID #{e.numero}{e.ruta ? ` · ${e.ruta.nombre}` : ''}</span>
            <span className="block mt-2">Compromisos: {p.comprometidas} → {p.unidadesProyectadas}/{lectura?.maxUnidades} unidades · {p.pesoComprometidoKg} kg / {e.trabajador.capacidadKg} kg</span>
            {p.disponibles && <span className="block text-gray-600 mt-1">Libre a bordo: <Cantidades valores={p.disponibles}/></span>}
            {p.motivoLimite && <span className="block font-medium text-red-700 mt-1">{p.motivoLimite === 'UNIDADES' ? 'Supera el máximo configurado' : 'Supera la capacidad de peso'}</span>}
            {!p.motivoLimite && p.estadoCarga === 'NO_VERIFICADA' && <span className="block text-amber-800 mt-1">Verifica la carga antes de asignar.</span>}
            {!p.motivoLimite && p.estadoCarga === 'SOLO_PLANIFICACION' && <span className="block text-amber-800 mt-1">Aún sin carga registrada. Solo planificación; verifica antes de salir.</span>}
            {!p.motivoLimite && p.estadoCarga === 'VERIFICADA' && (falta ? <span className="block text-amber-800 mt-1">Falta mercancía libre: <Cantidades valores={p.faltantesParaCargar!}/></span> : <span className="block text-green-700 mt-1">Hay mercancía libre para este pedido.</span>)}
          </button>
        })}
        {!lectura && offline && embarquesCache.filter(e => ['ABIERTO', 'EN_RUTA'].includes(e.estado)).map(e =>
          <button key={e.id} type="button" aria-pressed={e.id === seleccion} onClick={() => setSeleccion(e.id)}
            className={`block w-full text-left rounded-lg border p-3 ${e.id === seleccion ? 'border-blue-600 bg-blue-50' : 'border-gray-200'}`}>
            {e.trabajador.nombre} · ID #{e.numero} · {e.estado === 'EN_RUTA' ? 'En ruta' : 'Abierto'}<span className="block text-gray-500">Disponibilidad por comprobar</span>
          </button>
        )}
      </div>
      {elegido && parcial && lectura?.pedido && !consultando && (necesitaCarga||elegido.proyeccion.motivoLimite||verParcial||reservas.length>0) && <AsignacionParcialEditor pedidos={[lectura.pedido]} cantidades={cantidades} libre={elegido.proyeccion.disponibles} disabled={submitting} onChange={v=>{setCantidades(v);setReferencia(generateUUID())}}/>}
      {elegido && parcial && !necesitaCarga && !verParcial && !elegido.proyeccion.motivoLimite&&<button type="button" className="text-blue-700 underline" onClick={()=>setVerParcial(true)}>Asignar solo parte del pedido</button>}
      {elegido && necesitaCarga && !parcialValida && !consultando && !elegido.proyeccion.motivoLimite && <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2">
        <p className="font-semibold">La carga registrada no alcanza para este pedido.</p>
        {lectura?.stockDisponible && faltantes && <p>Bodega {lectura.tieneStockEstimado ? '(stock estimado)' : '(stock calculado)'}: {PRODUCT_CODES.filter(p => faltantes[p] > 0).map(p => `${lectura.stockDisponible![p]} ${PRODUCTOS[p].toLowerCase()}`).join(' · ')}. Eso no significa que la mercancía esté en el vehículo.</p>}
        {disponibleParaRecarga && userRole === 'ADMIN' && <button type="button" onClick={() => setRecarga(elegido)}
          className="w-full min-h-11 rounded-lg bg-blue-700 text-white font-medium px-3">
          Registrar mercancía físicamente cargada
        </button>}
        {userRole !== 'ADMIN' && <p>{elegido.estado === 'ABIERTO' ? 'Ajusta primero la carga del embarque.' : 'Pide a un administrador verificar y registrar la recarga física.'}</p>}
        <Link className="block text-blue-700 underline" href={`/embarques/${elegido.id}`}>Revisar embarque</Link>
      </div>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="flex-1 min-h-11 rounded-lg border px-3" disabled={submitting} onClick={onClose}>Cancelar</button>
        <button type="button" data-testid="confirmar-planificacion" className="flex-1 min-h-11 rounded-lg bg-blue-600 text-white px-3 disabled:opacity-50" disabled={!puedeAsignar || submitting} onClick={() => void confirmar()}>
          {submitting ? 'Guardando…' : offline ? 'Guardar por sincronizar' : 'Confirmar asignación'}
        </button>
      </div>
    </div>
  </Modal>
}
