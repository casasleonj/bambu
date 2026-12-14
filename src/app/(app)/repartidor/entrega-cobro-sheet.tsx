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
import { compressImage } from '@/lib/image-compress'
import { capturarGpsSilencioso } from '@/lib/gps-silencioso'
import { resolverEntrega } from '@/lib/entrega-quien'
import { calcularCobroEntrega, type DeudasRuta } from '@/lib/cobro-entrega'
import type { DeudaFiado } from '@/lib/fiados-cobro'
import { CANONICAL_CONSUMIDOR_FINAL_ID } from '@/lib/constants'
import type { GPSCoordinates } from '@/lib/gps'

export interface PedidoParaEntregar {
  id: string
  numero: number
  clienteId: string
  nombre: string
  saldo: number
  promesaPagoFecha?: string | null
  /** #1224: otras deudas del cliente cargadas al abrir la ruta (null = no debe nada más o no se cobra). */
  deudas?: DeudasRuta | null
  items: Array<{ producto: string; cantPedido: number; cantEntrega: number; cantRegaloPedido?: number; cantRegaloEntrega?: number }>
}

export const METODOS_COBRO = ['EFECTIVO', 'TRANSFERENCIA', 'NEQUI', 'DAVIPLATA', 'BONO'] as const

export const MOTIVOS_SIN_GPS = [
  'Sin señal de satélite',
  'Dentro de un edificio',
  'Permiso de ubicación denegado',
] as const

interface Props {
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

export function EntregaCobroSheet({ pedido, embarque, recibidoPor, preciosOcultos = false, onClose, onDone }: Props) {
  return (
    <Modal open={pedido !== null} onClose={onClose} className="bg-white rounded-t-2xl sm:rounded-xl shadow-xl max-w-md w-full max-h-[92vh] overflow-y-auto">
      {pedido && <Contenido key={pedido.id} pedido={pedido} embarque={embarque} recibidoPor={recibidoPor} preciosOcultos={preciosOcultos} onClose={onClose} onDone={onDone} />}
    </Modal>
  )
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

function Contenido({ pedido, embarque, recibidoPor, preciosOcultos, onClose, onDone }: Omit<Props, 'pedido'> & { pedido: PedidoParaEntregar }) {
  // Una clave por apertura de la hoja: el reintento tras un error o timeout la reutiliza.
  const offlineId = useRef(generateUUID()).current
  const fileRef = useRef<HTMLInputElement>(null)

  const [metodo, setMetodo] = useState<(typeof METODOS_COBRO)[number]>('EFECTIVO')
  const [monto, setMonto] = useState(String(pedido.saldo))
  const [foto, setFoto] = useState<string | null>(null)
  const [gps, setGps] = useState<GPSCoordinates | null>(null)
  const [gpsListo, setGpsListo] = useState(false)
  const [motivo, setMotivo] = useState('')
  const [enviando, setEnviando] = useState(false)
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
  const deudasEfectivas = metodo === 'BONO' ? null : deudas
  const cobro = useMemo(
    () => calcularCobroEntrega({
      saldo: cobra ? pedido.saldo : 0,
      monto: Number(monto),
      deudaAceptada: Boolean(pedido.promesaPagoFecha),
      esAnonimo: pedido.clienteId === CANONICAL_CONSUMIDOR_FINAL_ID,
      deudas: cobra ? deudasEfectivas : null,
    }),
    [cobra, pedido.saldo, pedido.promesaPagoFecha, pedido.clienteId, monto, deudasEfectivas],
  )
  const ruta = cobro.ruta
  const recibido = Number.isFinite(Number(monto)) ? Math.max(0, Number(monto)) : 0
  const primerNombre = pedido.nombre.split(' ')[0] || pedido.nombre

  const sinGpsPendiente = gpsListo && !gps && !motivo
  const puede = cobro.permitido && Boolean(foto) && gpsListo && !sinGpsPendiente && !enviando

  const textoBoton = !cobra
    ? 'Entregar'
    : ruta
      ? (recibido >= pedido.saldo ? `Cobrar ${formatCurrency(cobro.montoAplicado)} y entregar` : recibido > 0 ? 'Entregar y dejar parcial' : 'Entregar y dejar fiado')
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
    if (!puede || !foto) return
    const { embarqueEntregaId } = resolverEntrega({ embarqueId: embarque.id, embarqueEstado: embarque.estado, quien: 'REPARTIDOR' })
    setEnviando(true)
    try {
      const itemsEntregados = pedido.items
        .map((i) => ({ producto: i.producto, cantidad: Math.max(0, i.cantPedido - i.cantEntrega),
          ...((i.cantRegaloPedido ?? 0) > 0 ? { cantidadRegalo: Math.max(0, (i.cantRegaloPedido ?? 0) - (i.cantRegaloEntrega ?? 0)) } : {}),
        }))
        .filter((i) => i.cantidad + (i.cantidadRegalo ?? 0) > 0)
      const hayCobro = cobra && cobro.montoAplicado > 0
      const r = await fetchResilient<RespuestaEntrega>(
        `/api/pedidos/${pedido.id}/entrega`,
        {
          method: 'POST',
          localEndpoint: 'entregar-pedido',
          body: {
            itemsEntregados,
            pagos: hayCobro ? [{ metodo, monto: cobro.montoAplicado }] : [],
            ...(hayCobro ? { embarqueId: embarque.id } : {}),
            ...(embarqueEntregaId ? { embarqueEntregaId } : {}),
            fotoEntrega: foto,
            ...(gps ? { gpsLat: gps.lat, gpsLng: gps.lng, gpsAccuracy: gps.accuracy } : { gpsJustificacion: motivo, entregadoConGps: false }),
            offlineId,
          },
        },
      )
      if (r.status === 'ok') {
        if (r.data.pagosNoAplicados) {
          toast.warning('Este pedido ya estaba entregado: el cobro NO se registró. Avisa a la oficina.', { duration: 12000 })
        } else if (r.data.deduped) {
          toast.success('Este pedido ya estaba entregado.')
        } else {
          toast.success(mensajeGuardado(pedido.numero, r.data, recibidoPor), { duration: 8000 })
        }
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
      toast.error(r.error)
    } finally {
      setEnviando(false)
    }
  }

  return (
    <div data-testid="entrega-cobro-sheet">
      <div className="p-4 border-b flex justify-between items-center bg-emerald-50 rounded-t-2xl">
        <div>
          <h2 className="text-lg font-bold text-emerald-800">Entregar #{pedido.numero}</h2>
          <p className="text-xs text-emerald-700">{pedido.nombre}</p>
        </div>
        <button onClick={onClose} aria-label="Cerrar" className="text-gray-500 p-2 rounded-lg hover:bg-white/60">✕</button>
      </div>

      <div className="p-4 space-y-4">
        {cobra && (
          <section className="space-y-2">
            {ruta ? (
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div className="rounded-lg bg-sky-50 px-3 py-2">
                  <div className="text-xs text-sky-700">Pedido de hoy</div>
                  <div className="font-bold text-sky-900" data-testid="cobro-debe">{formatCurrency(pedido.saldo)}</div>
                </div>
                <div className="rounded-lg bg-amber-50 px-3 py-2">
                  <div className="text-xs text-amber-700">Debía antes</div>
                  <div className="font-bold text-amber-900" data-testid="cobro-debia-antes">{formatCurrency(ruta.deudaAntes - pedido.saldo)}</div>
                </div>
              </div>
            ) : (
              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-600">Debe</span>
                <span className="text-lg font-bold" data-testid="cobro-debe">{formatCurrency(pedido.saldo)}</span>
              </div>
            )}
            <label className="block text-sm font-medium text-gray-700" htmlFor="cobro-monto">{ruta ? 'Recibido' : 'Cobrado'}</label>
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
            {metodo !== 'EFECTIVO' && cobro.montoAplicado > 0 && (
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
                    {cobro.restante === 0 ? 'Pagado' : `Quedan ${formatCurrency(cobro.restante)}`}
                  </span>
                </div>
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
              {ruta ? <MensajeRuta cobro={cobro} saldoHoy={pedido.saldo} recibido={recibido} nombre={primerNombre} promesa={pedido.promesaPagoFecha ?? null} /> : (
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

        <button
          type="button"
          disabled={!puede}
          onClick={confirmar}
          data-testid="entrega-confirmar"
          className="w-full py-4 rounded-xl bg-emerald-600 text-white font-semibold text-base disabled:opacity-50"
        >
          {enviando ? 'Enviando…' : textoBoton}
        </button>
        {!cobro.permitido && (
          <button type="button" onClick={onClose} data-testid="entrega-no-entregar" className="w-full py-3 rounded-xl border text-sm text-gray-700">
            No entregar (se devuelve en el embarque)
          </button>
        )}
      </div>
    </div>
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

function MensajeRuta({ cobro, saldoHoy, recibido, nombre, promesa }: {
  cobro: ReturnType<typeof calcularCobroEntrega>; saldoHoy: number; recibido: number; nombre: string; promesa: string | null
}) {
  const ruta = cobro.ruta
  if (!ruta) return null
  if (cobro.estado === 'PAGADO') {
    return <p>El pedido de hoy queda pagado. {ruta.deudaDespues > 0 ? `${nombre} sigue debiendo ${formatCurrency(ruta.deudaDespues)}.` : `${nombre} queda sin deudas.`}</p>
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
