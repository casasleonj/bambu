'use client'

/**
 * Hoja «Entregado» del repartidor (issue #318): entrega + cobro en un solo toque.
 *
 * - El GPS se toma solo al abrir; si no se logra, se pide un motivo de una lista corta
 *   (queda registrado para revisión, no bloquea al repartidor frente al cliente).
 * - La foto es obligatoria.
 * - El estado de pago NO se elige: se anticipa («pagado / parcial / fiado») a partir
 *   de lo cobrado. Dejar deuda solo es posible si la oficina ya la aceptó (regla del
 *   servidor, opción A del PO); si no, la hoja explica que no se entrega.
 * - Sin red, `fetchResilient` encola el envío con el mismo `offlineId`: al volver la
 *   señal no se cobra dos veces.
 * - #1224: si el cliente ya debía otros pedidos, lo recibido paga primero el fiado más
 *   antiguo (como en la oficina) y la hoja muestra el reparto. Si lo recibido cubre lo de
 *   hoy, la deuda no sube y se entrega sin promesa. Cada abono queda con el repartidor
 *   que lo recibió y el embarque. Las deudas se cargan al abrir la ruta (sirven sin
 *   señal) y se actualizan al abrir la hoja si hay red; el servidor reparte de nuevo con
 *   la deuda real al guardar.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import Image from 'next/image'
import { toast } from 'sonner'
import { Modal } from '@/components/modal'
import { fetchResilient } from '@/lib/fetch-resilient'
import { generateUUID } from '@/lib/uuid'
import { formatCurrency } from '@/lib/utils'
import { importeLineaCentavos } from '@/shared/domain/unit-price'
import { compressImage } from '@/lib/image-compress'
import { capturarGpsSilencioso } from '@/lib/gps-silencioso'
import { resolverEntrega } from '@/lib/entrega-quien'
import { calcularCobroEntrega, type DeudasRuta } from '@/lib/cobro-entrega'
import type { DeudaFiado } from '@/lib/fiados-cobro'
import { CANONICAL_CONSUMIDOR_FINAL_ID } from '@/lib/constants'
import type { GPSCoordinates } from '@/lib/gps'
import { conservarComandoRuta,resolverComandoRuta,resultadoInciertoRuta,marcarRevisionComandoRuta } from '@/lib/db/comando-ruta'
import { useComandoRuta } from '@/hooks/use-comando-ruta'

export interface PedidoParaEntregar {
  id: string
  numero: number
  clienteId: string
  nombre: string
  saldo: number
  totalPagado?: number
  promesaPagoFecha?: string | null
  /** #1224: otras deudas del cliente cargadas al abrir la ruta (null = no debe nada más o no se cobra). */
  deudas?: DeudasRuta | null
  reservaNoVerificada?:boolean
  items: Array<{ cantidadMision?:number;regaloMision?:number;producto: string; cantPedido: number; cantEntrega: number; cantRegaloPedido?: number; cantRegaloEntrega?: number; precio?: number }>
}

export const METODOS_COBRO = ['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA', 'BONO'] as const

export const MOTIVOS_SIN_GPS = [
  'Sin señal de satélite',
  'Dentro de un edificio',
  'Permiso de ubicación denegado',
] as const

interface Props {
  userId?:string
  pedido: PedidoParaEntregar | null
  embarque: { id: string; estado: string; numero?: number }
  /** #1224: nombre del repartidor que recibe el dinero (queda en cada abono). */
  recibidoPor?: string
  /** La config oculta precios al repartidor: no cobra, solo entrega. */
  preciosOcultos?: boolean
  onClose: () => void
  /** `offline` = quedó encolado para enviarse al volver la señal. */
  onDone: (r: { pedidoId: string; offline: boolean }) => void
}

export function EntregaCobroSheet({ pedido, embarque, userId='', recibidoPor, preciosOcultos = false, onClose, onDone }: Props) {
  return pedido ? <Contenido key={pedido.id} pedido={pedido} embarque={embarque} userId={userId} recibidoPor={recibidoPor} preciosOcultos={preciosOcultos} onClose={onClose} onDone={onDone} /> : null
}

type LecturaDeudas = 'ruta' | 'cargando' | 'lista' | 'cambio' | 'error' | 'sin-senal'

interface RespuestaEntrega {
  success: boolean
  deduped?: boolean
  pagosNoAplicados?: boolean
  cobroOtrasDeudas?: {
    pagosAplicados: Array<{ pedidoId: string; numero: number; montoAplicado: number }>
    saldoFavorAcreditado: number
  }
}

const huellaDeudas = (d: DeudasRuta | null) =>
  JSON.stringify(d ? [...d.anteriores, ...d.posteriores].map((x) => [x.id, x.exigible ?? x.saldo]) : [])
const diaCorto = (iso: string) =>
  new Date(iso).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', timeZone: 'America/Bogota' }).replace('.', '')

function Contenido({ pedido, embarque, userId='', recibidoPor, preciosOcultos, onClose, onDone }: Omit<Props, 'pedido'> & { pedido: PedidoParaEntregar }) {
  // Una clave por apertura de la hoja: el reintento tras un error o timeout la reutiliza.
  const offlineIdRef = useRef(generateUUID())
  const fileRef = useRef<HTMLInputElement>(null)
  const enviandoRef = useRef(false)

  const [metodo, setMetodo] = useState<(typeof METODOS_COBRO)[number]>('EFECTIVO')
  const [monto,setMonto]=useState(()=>{
    if(!pedido.items.some(i=>i.cantidadMision!==undefined))return String(pedido.saldo)
    if(preciosOcultos||pedido.reservaNoVerificada||pedido.items.some(i=>!Number.isFinite(i.precio)))return '0'
    const asignado=pedido.items.reduce((t,i)=>t+importeLineaCentavos(i.precio!,i.cantEntrega+(i.cantidadMision??Math.max(0,i.cantPedido-i.cantEntrega))),0)
    return String(Math.min(pedido.saldo,Math.max(0,(asignado-Math.round((pedido.totalPagado??0)*100))/100)))
  })
  const [cantidades, setCantidades] = useState<Record<string, number>>({})
  const [regalos, setRegalos] = useState<Record<string, number>>({})
  const [editarCantidades, setEditarCantidades] = useState(false)
  const [yaNoQuiere, setYaNoQuiere] = useState(false)
  const [aceptadoPor, setAceptadoPor] = useState('')
  const [motivoReduccion, setMotivoReduccion] = useState('El cliente ya no necesita las unidades pendientes')
  const [mixto, setMixto] = useState(false)
  const [partes, setPartes] = useState<Record<string, string>>({})
  const lineas = pedido.items.map(i => ({
    ...i,
    pendiente: Math.max(0, i.cantPedido - i.cantEntrega),
    asignada: Math.min(Math.max(0,i.cantPedido-i.cantEntrega),i.cantidadMision??Infinity),
    regaloPendiente: Math.max(0, (i.cantRegaloPedido ?? 0) - (i.cantRegaloEntrega ?? 0)),
    regaloAsignado: Math.min(Math.max(0,(i.cantRegaloPedido??0)-(i.cantRegaloEntrega??0)),i.regaloMision??Infinity),
  }))
  const seleccion = lineas.map(i => ({
    producto: i.producto,
    cantidad: cantidades[i.producto] ?? i.asignada,
    cantidadRegalo: regalos[i.producto] ?? i.regaloAsignado,
  }))
  const incompleta = seleccion.some((i, n) => i.cantidad !== lineas[n].pendiente || i.cantidadRegalo !== lineas[n].regaloPendiente)
  const faltaPagada = seleccion.some((i, n) => i.cantidad < lineas[n].pendiente)
  const reduccionValida = !faltaPagada || !yaNoQuiere || (aceptadoPor.trim().length >= 2 && motivoReduccion.trim().length >= 3)
  const preciosConocidos = !preciosOcultos && lineas.every(i => Number.isFinite(i.precio)) && Number.isFinite(pedido.totalPagado)
  const saldoEntrega = preciosConocidos && faltaPagada
    ? Math.min(pedido.saldo, Math.max(0, (lineas.reduce((t, i, n) => t + importeLineaCentavos(i.precio, i.cantEntrega + seleccion[n].cantidad), 0) - Math.round((pedido.totalPagado ?? 0) * 100)) / 100))
    : pedido.saldo
  const saldoEntregaPrevio = preciosConocidos
    ? Math.max(0, (lineas.reduce((t, i) => t + importeLineaCentavos(i.precio, i.cantEntrega), 0) - Math.round((pedido.totalPagado ?? 0) * 100)) / 100)
    : 0
  const nuevoExigible = Math.max(0, saldoEntrega - saldoEntregaPrevio)
  const importeMixto = METODOS_COBRO.filter(m => m !== 'BONO').reduce((t, m) => t + Math.round(Number(partes[m] || 0) * 100), 0) / 100
  const montoEfectivo = mixto ? importeMixto : Number(monto)
  const partesValidas = !mixto || Object.values(partes).every(v => Number.isFinite(Number(v)) && Number(v) >= 0)
  const cambiarCantidad = (producto: string, valor: number, regalo = false) => {
    const linea = lineas.find(i => i.producto === producto)
    if (!linea || !Number.isSafeInteger(valor) || valor < 0 || valor > (regalo ? linea.regaloAsignado : linea.asignada)) return
    if (regalo) setRegalos(prev => ({ ...prev, [producto]: valor }))
    else setCantidades(prev => ({ ...prev, [producto]: valor }))
    // El regalo no cambia el precio ni el dinero ya anotado. Para cantidades
    // pagadas, el pedido completo usa el saldo contractual autorizado.
    if (!regalo && preciosConocidos) {
      const cantidadesNuevas = seleccion.map((i,n)=>lineas[n].producto===producto?valor:i.cantidad)
      const completa = lineas.every((i,n)=>cantidadesNuevas[n]===i.pendiente)
      const valorEntrega = lineas.reduce((t, i, n) => t + importeLineaCentavos(i.precio, i.cantEntrega + cantidadesNuevas[n]), 0)
      setMonto(String(completa ? pedido.saldo : Math.min(pedido.saldo, Math.max(0, (valorEntrega - Math.round((pedido.totalPagado ?? 0) * 100)) / 100))))
      setPartes({})
    }
  }
  const [foto, setFoto] = useState<string | null>(null)
  const [gps, setGps] = useState<GPSCoordinates | null>(null)
  const [gpsListo, setGpsListo] = useState(false)
  const [motivo, setMotivo] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [incierto, setIncierto] = useState(false)
  const payloadRef = useRef<unknown>(null)
  const {lectura:lecturaPendiente}=useComandoRuta(userId,embarque.id,'entregar-pedido',true,pedido.id)
  const guardada=lecturaPendiente.estado==='propio'?lecturaPendiente.comando:null
  const ajena=lecturaPendiente.estado==='ajeno'
  const otroPedido=Boolean(guardada && guardada.targetId!==pedido.id)
  const pendiente=incierto||Boolean(guardada)
  const [deudas, setDeudas] = useState<DeudasRuta | null>(pedido.deudas ?? null)
  const [lectura, setLectura] = useState<LecturaDeudas>('ruta')
  const [intento, setIntento] = useState(0)

  useEffect(() => {
    let vivo = true
    void capturarGpsSilencioso(5000).then((c) => {
      if (!vivo) return
      setGps(c)
      setGpsListo(true)
    })
    return () => { vivo = false }
  }, [])

  const cobra = !preciosOcultos && pedido.saldo > 0

  // #1224: al abrir, si hay red, se vuelve a leer lo que debe el cliente (la oficina pudo cobrarle algo después de
  // cargar la ruta, u otra entrega de hoy le dejó un fiado). Sin red se usa lo cargado al abrir la ruta.
  useEffect(() => {
    if (!cobra || pedido.clienteId === CANONICAL_CONSUMIDOR_FINAL_ID) return
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLectura('sin-senal')
      return
    }
    let vivo = true
    setLectura('cargando')
    fetch(`/api/pedidos/${pedido.id}/entrega/deudas`, { credentials: 'include' })
      .then(async (res) => {
        const data = (await res.json()) as { success?: boolean; deudas?: DeudasRuta | null }
        if (!vivo) return
        if (!res.ok || !data.success) { setLectura('error'); return }
        const nuevas = data.deudas ?? null
        const antes = pedido.deudas ?? null
        setDeudas(nuevas)
        setLectura(antes && huellaDeudas(antes) !== huellaDeudas(nuevas) ? 'cambio' : 'lista')
      })
      .catch(() => { if (vivo) setLectura('error') })
    return () => { vivo = false }
  }, [cobra, pedido.id, pedido.clienteId, pedido.deudas, intento])

  // El BONO no se reparte (va al pedido de hoy, como antes): sin reparto en la hoja.
  const deudasEfectivas = !mixto && metodo === 'BONO' ? null : deudas
  const cobro = useMemo(
    () => calcularCobroEntrega({
      saldo: cobra ? saldoEntrega : 0,
      monto: montoEfectivo,
      saldoContractual: cobra ? pedido.saldo : 0,
      umbralNuevaDeuda: nuevoExigible,
      deudaAceptada: Boolean(pedido.promesaPagoFecha),
      esAnonimo: pedido.clienteId === CANONICAL_CONSUMIDOR_FINAL_ID,
      deudas: cobra ? deudasEfectivas : null,
    }),
    [cobra, saldoEntrega, pedido.saldo, nuevoExigible, pedido.promesaPagoFecha, pedido.clienteId, montoEfectivo, deudasEfectivas],
  )
  const ruta = cobro.ruta
  const recibido = Number.isFinite(montoEfectivo) ? Math.max(0, montoEfectivo) : 0
  const primerNombre = pedido.nombre.split(' ')[0] || pedido.nombre

  const sinGpsPendiente = gpsListo && !gps && !motivo
  const puede = !pedido.reservaNoVerificada && cobro.permitido && partesValidas && reduccionValida && (!mixto || recibido === cobro.montoAplicado) && seleccion.some(i => i.cantidad + i.cantidadRegalo > 0) && Boolean(foto) && gpsListo && !sinGpsPendiente && !enviando

  const textoBoton = !cobra
    ? 'Entregar'
    : ruta
      ? (recibido >= saldoEntrega ? `Cobrar ${formatCurrency(cobro.montoAplicado)} y entregar` : recibido > 0 ? 'Entregar y dejar parcial' : 'Entregar y dejar fiado')
      : cobro.estado === 'PAGADO'
        ? `Cobrar ${formatCurrency(cobro.montoAplicado)} y entregar`
        : cobro.estado === 'PARCIAL' ? 'Entregar y dejar parcial' : 'Entregar y dejar fiado'

  const onFoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      setFoto(await compressImage(file, { maxDimension: 1280, quality: 0.8 }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo procesar la foto')
    }
  }

  const confirmar = async () => {
    if ((!pendiente && (!puede || !foto)) || enviandoRef.current || guardada?.enRevisionAt || otroPedido || ajena || lecturaPendiente.estado==='error' || lecturaPendiente.estado==='cargando') return
    enviandoRef.current = true
    const { embarqueEntregaId } = resolverEntrega({ embarqueId: embarque.id, embarqueEstado: embarque.estado, quien: 'REPARTIDOR' })
    setEnviando(true)
    try {
      const itemsEntregados = seleccion.map((i, n) => ({
        producto: i.producto, cantidad: i.cantidad,
        ...((lineas[n].cantRegaloPedido ?? 0) > 0 ? { cantidadRegalo: i.cantidadRegalo } : {}),
      })).filter(i => i.cantidad + (i.cantidadRegalo ?? 0) > 0)
      const hayCobro = cobra && cobro.montoAplicado > 0
      const pagos = !hayCobro ? [] : mixto
        ? METODOS_COBRO.filter(m => m !== 'BONO').map(m => ({ metodo: m, monto: Math.round(Number(partes[m] || 0) * 100) / 100 })).filter(p => p.monto > 0)
        : [{ metodo, monto: cobro.montoAplicado }]
      const payload = guardada ? JSON.parse(guardada.body) : (payloadRef.current ?? {
            itemsEntregados,
            ...(faltaPagada && yaNoQuiere ? { reduccionSolicitada: { aceptadoPor, motivo: motivoReduccion } } : {}),
            clienteEsperado: pedido.clienteId,
            ...(!preciosOcultos ? { saldoEsperado: pedido.saldo } : {}),
            cantidadesEsperadas: pedido.items.map(i => ({
              producto: i.producto, cantPedido: i.cantPedido, cantEntrega: i.cantEntrega,
              cantRegaloPedido: i.cantRegaloPedido ?? 0, cantRegaloEntrega: i.cantRegaloEntrega ?? 0,
              ...(!preciosOcultos && i.precio !== undefined ? { precio: i.precio } : {}),
            })),
            pagos,
            ...(hayCobro ? { embarqueId: embarque.id } : {}),
            ...(embarqueEntregaId ? { embarqueEntregaId } : {}),
            fotoEntrega: foto,
            ...(gps ? { gpsLat: gps.lat, gpsLng: gps.lng, gpsAccuracy: gps.accuracy } : { gpsJustificacion: motivo, entregadoConGps: false }),
            offlineId:offlineIdRef.current,
      })
      const registro=guardada ?? await conservarComandoRuta({ownerId:userId,embarqueId:embarque.id,accion:'entregar-pedido',url:`/api/pedidos/${pedido.id}/entrega`,body:payload,offlineId:offlineIdRef.current,targetId:pedido.id,etiqueta:`Entrega #${pedido.numero}${embarque.numero?' · Embarque #'+embarque.numero:''}`})
      payloadRef.current = payload
      const r = await fetchResilient<RespuestaEntrega>(
        registro.url,
        { method: 'POST', localEndpoint: 'entregar-pedido', body: payload, ownerId:userId },
      )
      if (r.status === 'ok') {
        if(!r.data?.success){setIncierto(true);toast.error('No se pudo confirmar la entrega.');return}
        if (r.data.pagosNoAplicados) {
          await marcarRevisionComandoRuta(registro,'El cobro no se registró; la entrega ya consta. Revisa con la oficina.')
          toast.warning('Este pedido ya estaba entregado: el cobro NO se registró. Avisa a la oficina.')
          return
        } else if (r.data.deduped) {
          toast.success('Esta entrega ya estaba registrada. No se duplicó el cobro.')
        } else {
          toast.success(mensajeGuardado(pedido.numero, r.data, recibidoPor), { duration: 8000 })
        }
        await resolverComandoRuta(registro)
        onDone({ pedidoId: pedido.id, offline: false })
        return
      }
      if (r.status === 'offline') {
        toast.info(ruta
          ? 'Sin conexión. La entrega quedó guardada y se enviará al volver la señal. El reparto entre pedidos se confirma al enviarse.'
          : 'Sin conexión. La entrega quedó guardada y se enviará al volver la señal.')
        onDone({ pedidoId: pedido.id, offline: true })
        return
      }
      if (pendiente && !resultadoInciertoRuta(r.statusCode)) await marcarRevisionComandoRuta(registro,'La entrega requiere revisión de oficina; no registres otro cobro.')
      else if (pendiente || resultadoInciertoRuta(r.statusCode)) setIncierto(true)
      else { await resolverComandoRuta(registro);payloadRef.current = null;offlineIdRef.current=generateUUID() }
      toast.error(r.error)
    } catch {
      if (payloadRef.current) setIncierto(true)
      toast.error('No se pudo confirmar la entrega. Verifica el mismo registro.')
    } finally {
      enviandoRef.current = false
      setEnviando(false)
    }
  }

  return (
    <Modal open onClose={() => { if (!pendiente && !enviando) onClose() }} className="bg-white rounded-t-2xl sm:rounded-xl shadow-xl max-w-md w-full max-h-[92vh] overflow-y-auto">
    <div data-testid="entrega-cobro-sheet">
      <div className="p-4 border-b flex justify-between items-center bg-emerald-50 rounded-t-2xl">
        <div>
          <h2 className="text-lg font-bold text-emerald-800">Entregar #{pedido.numero}</h2>
          <p className="text-xs text-emerald-700">{pedido.nombre}</p>
        </div>
        <button disabled={pendiente || enviando} onClick={onClose} aria-label="Cerrar" className="text-gray-500 p-2 rounded-lg hover:bg-white/60">✕</button>
      </div>

      <div className="p-4 space-y-4">
        {guardada?.enRevisionAt && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-sm">Entrega en revisión. Consulta a la oficina y continúa otros pedidos sin volver a cobrar este.</p>}
        {pendiente && !guardada?.enRevisionAt && <p role="status" className="rounded-lg bg-amber-50 p-2 text-sm">No sabemos si la entrega quedó guardada. Verifica el mismo registro sin cambiar los datos.</p>}
        {lecturaPendiente.estado==='error' && <p role="alert" className="text-sm text-red-700">No se pudo comprobar el registro en este dispositivo. Cierra y vuelve a abrir antes de confirmar.</p>}
        {(ajena || otroPedido) && <p role="alert" className="text-sm text-amber-800">Hay otra entrega pendiente de verificar en la ruta. Sal y revisa la operación antes de registrar esta.</p>}
        <fieldset disabled={pendiente || ajena || enviando} className="space-y-4 min-w-0">
        {pedido.reservaNoVerificada&&<p role="alert" className="rounded bg-amber-50 p-2">No se pudo verificar lo asignado. Actualiza la ruta.</p>}
        {pedido.items.some(i=>i.cantidadMision!==undefined)&&<div className="rounded border border-blue-200 bg-blue-50 p-2 text-sm" data-testid="asignacion-parcial-ruta"><b>Para esta entrega:</b>{lineas.map(i=><p key={i.producto}>{i.producto.replaceAll('_',' ').toLowerCase()}: {i.asignada}{i.pendiente>i.asignada?` · quedan ${i.pendiente-i.asignada} para otra entrega`:''}</p>)}</div>}
        {(preciosConocidos || preciosOcultos) && (
          <section className="space-y-2 text-sm">
            <button type="button" className="w-full rounded-lg border px-3 py-2 text-left" onClick={() => setEditarCantidades(v => !v)} data-testid="entrega-editar-cantidades">
              {editarCantidades ? 'Ocultar cantidades' : '¿Recibió menos?'}
            </button>
            {editarCantidades && lineas.map((i, n) => (
              <div key={i.producto} className="space-y-1">
                <label className="flex items-center justify-between gap-2">
                  <span>{i.producto.replaceAll('_', ' ').toLowerCase()} · {i.asignada} asignadas</span>
                  <input type="number" min={0} max={i.asignada} step={1} value={seleccion[n].cantidad} onChange={e => cambiarCantidad(i.producto, Number(e.target.value))} className="w-20 rounded-lg border px-2 py-2" data-testid={`entrega-cantidad-${i.producto}`} />
                </label>
                {i.regaloPendiente > 0 && <label className="flex items-center justify-between gap-2">
                  <span>{i.regaloPendiente} de regalo</span><input type="number" min={0} max={i.regaloAsignado} step={1} value={seleccion[n].cantidadRegalo} onChange={e => cambiarCantidad(i.producto, Number(e.target.value), true)} className="w-20 rounded-lg border px-2 py-2" />
                </label>}
              </div>
            ))}
            {faltaPagada && !pedido.items.some(i=>i.cantidadMision!==undefined) && <fieldset className="space-y-2 rounded-lg border p-3">
              <legend className="font-medium">¿Qué pasa con lo que falta?</legend>
              <label className="flex gap-2 items-center"><input type="radio" checked={!yaNoQuiere} onChange={() => setYaNoQuiere(false)} /> Se las llevo después</label>
              <label className="flex gap-2 items-center"><input type="radio" checked={yaNoQuiere} onChange={() => setYaNoQuiere(true)} /> El cliente ya no las quiere</label>
              {yaNoQuiere && <div className="space-y-2">
                <label className="block">¿Quién lo confirmó?<input value={aceptadoPor} onChange={e => setAceptadoPor(e.target.value)} maxLength={120} className="w-full rounded-lg border px-2 py-2" data-testid="entrega-reduccion-aceptado" /></label>
                <label className="block">Motivo<input value={motivoReduccion} onChange={e => setMotivoReduccion(e.target.value)} maxLength={500} className="w-full rounded-lg border px-2 py-2" /></label>
                <p className="text-amber-800">Se envía la solicitud a la oficina. Solo se entregan las unidades indicadas; la oficina revisa la reducción.</p>
              </div>}
            </fieldset>}
            {incompleta && !yaNoQuiere && <p className="rounded-lg bg-sky-50 p-2" data-testid="entrega-pendiente">Entregas solo lo indicado. Lo que falta queda pendiente para otra entrega; no es fiado por mercancía sin entregar.</p>}
          </section>
        )}
        {cobra && (
          <section className="space-y-2">
            {ruta ? (
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div className="rounded-lg bg-sky-50 px-3 py-2">
                  <div className="text-xs text-sky-700">Pedido de hoy</div>
                  <div className="font-bold text-sky-900" data-testid="cobro-debe">{formatCurrency(saldoEntrega)}</div>
                </div>
                <div className="rounded-lg bg-amber-50 px-3 py-2">
                  <div className="text-xs text-amber-700">Debía antes</div>
                  <div className="font-bold text-amber-900" data-testid="cobro-debia-antes">{formatCurrency(ruta.deudaAntes - saldoEntrega)}</div>
                </div>
              </div>
            ) : (
              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-600">Debe</span>
                <span className="text-lg font-bold" data-testid="cobro-debe">{formatCurrency(saldoEntrega)}</span>
              </div>
            )}
            {!mixto && <><label className="block text-sm font-medium text-gray-700" htmlFor="cobro-monto">{ruta ? 'Recibido' : 'Cobrado'}</label>
            <input
              id="cobro-monto"
              data-testid="cobro-monto"
              inputMode="decimal"
              value={monto}
              onChange={(e) => setMonto(e.target.value.replace(/[^0-9.]/g, ''))}
              className="w-full rounded-lg border px-3 py-3 text-lg"
            />
            <div className="flex flex-wrap gap-2">
              {METODOS_COBRO.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMetodo(m)}
                  data-testid={`cobro-metodo-${m}`}
                  className={`px-3 py-2 rounded-full text-xs font-medium border ${metodo === m ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-gray-700'}`}
                >
                  {m}
                </button>
              ))}
            </div>
            </>}
            <button type="button" onClick={() => { setMixto(v => !v); setPartes({}) }} className="rounded-lg border px-3 py-2 text-sm" data-testid="cobro-mixto">{mixto ? 'Usar un solo medio' : 'Combinar medios de pago'}</button>
            {mixto && <div className="space-y-2">
              {METODOS_COBRO.filter(m => m !== 'BONO').map(m => <label key={m} className="flex items-center justify-between gap-2 text-sm">
                {m}<input inputMode="decimal" value={partes[m] ?? ''} onChange={e => setPartes(prev => ({ ...prev, [m]: e.target.value.replace(/[^0-9.]/g, '') }))} className="w-32 rounded-lg border px-2 py-2" data-testid={`cobro-mixto-${m}`} />
              </label>)}
              <p>Total recibido: <strong>{formatCurrency(recibido)}</strong></p>
              {recibido !== cobro.montoAplicado && <p className="text-red-700">Verifica los montos de cada medio antes de guardar.</p>}
            </div>}
            {((mixto && METODOS_COBRO.some(m => m !== 'EFECTIVO' && m !== 'BONO' && Number(partes[m]) > 0)) || (!mixto && metodo !== 'EFECTIVO')) && cobro.montoAplicado > 0 && (
              <p className="text-xs text-gray-500">Se registra como reportado; la oficina lo confirma.</p>
            )}

            <EstadoLectura lectura={lectura} hayReparto={Boolean(ruta)} nombre={primerNombre} onReintentar={() => setIntento((n) => n + 1)} />

            {ruta && (
              <div className="space-y-1" data-testid="cobro-reparto">
                <p className="text-xs font-medium text-gray-600">Se abona del más antiguo al de hoy</p>
                {deudasEfectivas?.anteriores.map((d) => <FilaDeuda key={d.id} deuda={d} aplicado={aplicadoA(ruta.reparto.anteriores, d.id)} />)}
                <div className="flex justify-between items-center rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm" data-testid="cobro-reparto-hoy">
                  <span><strong>#{pedido.numero}</strong> <span className="text-sky-700">· Hoy</span></span>
                  <span className={cobro.restante === 0 ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                    {cobro.restante === 0 ? (incompleta ? 'Lo entregado está pagado' : 'Pagado') : `Quedan ${formatCurrency(cobro.restante)}`}
                  </span>
                </div>
                {ruta.reparto.alPedido > saldoEntrega && (
                  <p className="text-xs text-gray-600">Anticipo para lo que aún falta: {formatCurrency(ruta.reparto.alPedido - saldoEntrega)}.</p>
                )}
                {deudasEfectivas?.posteriores.map((d) => <FilaDeuda key={d.id} deuda={d} aplicado={aplicadoA(ruta.reparto.posteriores, d.id)} />)}
                {ruta.reparto.sobrante > 0 && (
                  <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800" data-testid="cobro-sobrante">
                    Quedan {formatCurrency(ruta.reparto.sobrante)} a favor de {primerNombre}.
                  </p>
                )}
              </div>
            )}

            <div
              data-testid="cobro-mensaje"
              className={`text-sm rounded-lg px-3 py-2 space-y-1 ${cobro.permitido ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}
            >
              {ruta ? <MensajeRuta cobro={cobro} saldoHoy={nuevoExigible} recibido={recibido} parcial={incompleta} nombre={primerNombre} promesa={pedido.promesaPagoFecha ?? null} /> : (
                <p>
                  {cobro.estado !== 'PAGADO' && <strong>Quedan {formatCurrency(cobro.restante)}. </strong>}
                  {cobro.mensaje}
                </p>
              )}
              {!cobro.permitido && recibido > 0 && (
                <p data-testid="cobro-devolver"><strong>Sin entrega no se registra el pago: devuélvele los {formatCurrency(recibido)} a {primerNombre}.</strong></p>
              )}
            </div>

            {cobro.montoAplicado > 0 && recibidoPor && (
              <p className="text-xs text-gray-600" data-testid="cobro-recibido-por">
                🧾 Recibido por <strong>{recibidoPor}</strong>{embarque.numero ? <> · embarque <strong>#{embarque.numero}</strong></> : null}. Este dinero cuenta en tu cuadre del embarque.
              </p>
            )}
          </section>
        )}

        <section>
          <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onFoto} data-testid="entrega-foto-input" />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            data-testid="entrega-foto-btn"
            className={`w-full py-3 rounded-lg border-2 border-dashed text-sm font-medium ${foto ? 'border-green-300 bg-green-50 text-green-700' : 'border-gray-300 bg-gray-50 text-gray-600'}`}
          >
            {foto ? '📷 Foto lista (toca para cambiarla)' : '📷 Tomar foto de la entrega'}
          </button>
          {foto && (
            <div className="relative mt-2 h-28 rounded-lg overflow-hidden">
              <Image src={foto} alt="Entrega" fill unoptimized className="object-cover" />
            </div>
          )}
        </section>

        <section className="text-xs" data-testid="entrega-gps-estado">
          {!gpsListo && <p className="text-gray-500">📍 Tomando ubicación…</p>}
          {gpsListo && gps && <p className="text-green-700">📍 Ubicación lista</p>}
          {gpsListo && !gps && (
            <div className="space-y-1">
              <p className="text-amber-700">📍 No se pudo tomar la ubicación. Elige el motivo para continuar (queda registrado):</p>
              <select
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                data-testid="entrega-gps-motivo"
                className="w-full rounded-lg border px-3 py-2 text-sm"
              >
                <option value="">Selecciona un motivo…</option>
                {MOTIVOS_SIN_GPS.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
          )}
        </section>

        </fieldset>
        <button
          type="button"
          disabled={enviando || Boolean(guardada?.enRevisionAt) || otroPedido || ajena || lecturaPendiente.estado==='cargando' || lecturaPendiente.estado==='error' || (!pendiente && !puede)}
          onClick={confirmar}
          data-testid="entrega-confirmar"
          className="w-full py-4 rounded-xl bg-emerald-600 text-white font-semibold text-base disabled:opacity-50"
        >
          {enviando ? 'Enviando…' : pendiente ? 'Verificar la misma entrega' : textoBoton}
        </button>
        {pendiente && <button type="button" disabled={enviando} onClick={onClose} className="w-full rounded-lg border p-2 text-sm">Salir y verificar después (se conserva la entrega)</button>}
        {!pendiente && !ajena && !cobro.permitido && (
          <button type="button" onClick={onClose} data-testid="entrega-no-entregar" className="w-full py-3 rounded-xl border text-sm text-gray-700">
            No entregar (se devuelve en el embarque)
          </button>
        )}
      </div>
    </div>
    </Modal>
  )
}

const aplicadoA = (aplicaciones: Array<{ pedidoId: string; montoAplicado: number }>, id: string) =>
  aplicaciones.find((a) => a.pedidoId === id)?.montoAplicado ?? 0

function FilaDeuda({ deuda, aplicado }: { deuda: DeudaFiado; aplicado: number }) {
  const debe = deuda.exigible ?? deuda.saldo
  const queda = Math.max(0, Math.round((debe - aplicado) * 100) / 100)
  return (
    <div className="flex justify-between items-center rounded-lg border px-3 py-2 text-sm" data-testid={`cobro-reparto-${deuda.numero}`}>
      <span><strong>#{deuda.numero}</strong> <span className="text-gray-500">· {diaCorto(deuda.fecha)}</span></span>
      <span className={queda === 0 ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
        {queda === 0 ? `Pagado · ${formatCurrency(aplicado)}` : aplicado > 0 ? `Recibe ${formatCurrency(aplicado)} · quedan ${formatCurrency(queda)}` : `Quedan ${formatCurrency(queda)}`}
      </span>
    </div>
  )
}

function MensajeRuta({ cobro, saldoHoy, recibido, nombre, promesa, parcial }: {
  cobro: ReturnType<typeof calcularCobroEntrega>; saldoHoy: number; recibido: number; nombre: string; promesa: string | null; parcial: boolean
}) {
  const ruta = cobro.ruta
  if (!ruta) return null
  if (cobro.estado === 'PAGADO') {
    return <p>{parcial ? 'Lo entregado queda pagado.' : 'El pedido de hoy queda pagado.'} {ruta.deudaDespues > 0 ? `${nombre} sigue debiendo ${formatCurrency(ruta.deudaDespues)}.` : `${nombre} queda sin deudas.`}</p>
  }
  if (recibido >= saldoHoy) {
    return <p>El pedido de hoy queda como fiado de {nombre}, pero su deuda no sube: queda en {formatCurrency(ruta.deudaDespues)}. Puedes entregar.</p>
  }
  if (!cobro.permitido) {
    return (
      <p>
        Con {formatCurrency(recibido)} la deuda de {nombre} sube a {formatCurrency(ruta.deudaDespues)}. La oficina no autorizó dejarle más deuda.
        Para entregar necesitas al menos {formatCurrency(saldoHoy)}.
      </p>
    )
  }
  return (
    <p>
      {promesa ? `La oficina autorizó fiar este pedido hasta el ${diaCorto(promesa)}. ` : ''}
      {nombre} queda debiendo {formatCurrency(ruta.deudaDespues)}.
    </p>
  )
}

function EstadoLectura({ lectura, hayReparto, nombre, onReintentar }: { lectura: LecturaDeudas; hayReparto: boolean; nombre: string; onReintentar: () => void }) {
  if (lectura === 'cargando') return <p className="text-xs text-gray-500" data-testid="cobro-deudas-cargando">Revisando lo que debe {nombre}…</p>
  if (lectura === 'sin-senal' && hayReparto) {
    return <p className="text-xs text-violet-700" data-testid="cobro-deudas-sin-senal">Sin señal: se usa lo que debía al abrir la ruta. El reparto entre pedidos se confirma al enviarse.</p>
  }
  if (lectura === 'cambio') {
    return <p className="text-xs rounded-lg bg-amber-50 px-3 py-2 text-amber-800" data-testid="cobro-deudas-cambio">La oficina registró otro pago o deuda de {nombre}. El reparto cambió: revísalo antes de entregar.</p>
  }
  if (lectura === 'error') {
    return (
      <div className="text-xs rounded-lg bg-gray-50 px-3 py-2 text-gray-700 space-y-1" data-testid="cobro-deudas-error">
        <p>No se pudo leer lo que debe {nombre}. {hayReparto ? 'Se muestra lo que debía al abrir la ruta.' : ''} El reparto lo hace el sistema al guardar.</p>
        <button type="button" onClick={onReintentar} className="underline font-medium">Reintentar</button>
      </div>
    )
  }
  return null
}

function mensajeGuardado(numero: number, data: RespuestaEntrega, recibidoPor?: string): string {
  const otros = data.cobroOtrasDeudas
  const quien = recibidoPor ? ` Recibido por ${recibidoPor}.` : ''
  if (!otros || (!otros.pagosAplicados.length && otros.saldoFavorAcreditado <= 0)) return `Entregado #${numero}.${quien}`
  const abonado = otros.pagosAplicados.reduce((s, p) => s + p.montoAplicado, 0)
  const partes = [`Entregado #${numero}.`]
  if (otros.pagosAplicados.length) partes.push(`${formatCurrency(abonado)} pagaron ${otros.pagosAplicados.map((p) => `#${p.numero}`).join(', ')}.`)
  if (otros.saldoFavorAcreditado > 0) partes.push(`Quedan ${formatCurrency(otros.saldoFavorAcreditado)} a favor del cliente.`)
  return partes.join(' ') + quien
}
