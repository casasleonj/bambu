import { FechaDeclaradaVentaLibreControl } from './fecha-declarada-venta-libre-control'
import { useMemo, useState } from 'react'
import { useProductosDomicilio } from '@/hooks/use-productos-domicilio'
import { useClienteSearch } from '@/hooks/use-cliente-search'
import { meetsMinSearchLength } from '@/lib/cliente-search'
import { ClienteResultado } from '@/components/pedido-form-unified/cliente-resultado'
import type { Cliente as ClienteBusqueda } from '@/components/pedido-form-unified/types'
import { formatCurrency } from '@/lib/utils'
import type { VentaLibre, PagoItem, Cliente } from './types'
import { calcularMontoPagado } from './types'
import { CobroPedidoEditor } from './cobro-pedido-editor'
import { CONSUMIDOR_FINAL_ID, totalVentaLibre, validarVentaLibre, type PreciosVentaLibre } from './cierre-logic'

interface ProductoVentaCampo {
  key: keyof VentaLibre & string
  label: string
  codigo: string
}

const ALL_PRODUCTOS_VENTA: ProductoVentaCampo[] = [
  { key: 'cPacaAgua', label: 'Paca de agua', codigo: 'PACA_AGUA' },
  { key: 'cPacaHielo', label: 'Paca de hielo', codigo: 'PACA_HIELO' },
  // El botellón es UNA sola línea: la venta libre se resuelve a precio de domicilio.
  { key: 'cBotellonDom', label: 'Botellón', codigo: 'BOTELLON' },
  { key: 'cBolsaAgua', label: 'Bolsa de agua', codigo: 'BOLSA_AGUA' },
  { key: 'cBolsaHielo', label: 'Bolsa de hielo', codigo: 'BOLSA_HIELO' },
]

interface VentaLibreRowV2Props {
  venta: VentaLibre
  index: number
  clientes: Cliente[]
  precios: PreciosVentaLibre
  /** QA ronda 4: el precio real (volumen y cliente) todavía no llega; no se muestra ni se cobra el estimado. */
  precioPendiente?: boolean
  precioError?: boolean
  onReintentarPrecio?: () => void
  puedeDeclararFecha?: boolean
  onUpdate: (index: number, field: keyof VentaLibre, value: unknown) => void
  onAgregarPago?: (ventaIndex: number) => void
  onEliminarPago?: (ventaIndex: number, pagoIndex: number) => void
  onUpdatePago?: (ventaIndex: number, pagoIndex: number, field: keyof PagoItem, value: string | number) => void
  onRemove: (index: number) => void
}

export function VentaLibreRowV2({
  venta,
  index,
  clientes,
  precios,
  precioPendiente = false,
  onUpdate,
  precioError = false,
  onReintentarPrecio,
  puedeDeclararFecha = false,
  onRemove,
}: VentaLibreRowV2Props) {
  const { productos: productosDomicilio } = useProductosDomicilio()
  const domicilioCodes = new Set(productosDomicilio.map((p) => p.codigo))
  const productos = ALL_PRODUCTOS_VENTA.filter((p) => domicilioCodes.has(p.codigo))
  const [termino, setTermino] = useState('')

  const listaLocal = useMemo<ClienteBusqueda[]>(
    () => clientes.map((c) => ({ ...c, apellido: c.apellido ?? undefined })),
    [clientes],
  )
  const { resultados, buscando, error, reintentar } = useClienteSearch(termino, listaLocal)

  const total = totalVentaLibre(venta, precios)
  const pagado = calcularMontoPagado(venta.pagos)
  const saldo = Math.max(0, total - pagado)
  // QA ronda 5: mientras llega el precio real no se juzga el pago contra el estimado.
  const motivos = precioPendiente ? [] : validarVentaLibre(venta, total)
  const anonima = venta.anonima || venta.clienteId === CONSUMIDOR_FINAL_ID
  const hayCliente = Boolean(venta.clienteId) && !anonima
  const [elegido, setElegido] = useState<ClienteBusqueda | null>(null)
  const buscandoCliente = venta.seleccionClientePendiente || !venta.clienteId

  function elegir(c: ClienteBusqueda, negocioId?: string) {
    const nombre = `${c.nombre}${c.apellido ? ` ${c.apellido}` : ''}`
    const negocio = c.negocios?.find(n => n.id === negocioId)
    if (!negocio && c.negocios?.length && negocioId === undefined) {
      setElegido(c)
      return
    }
    onUpdate(index, 'clienteId', c.id)
    onUpdate(index, 'clienteNombre', nombre)
    onUpdate(index, 'negocioId', negocio?.id)
    onUpdate(index, 'negocioNombre', negocio?.nombre)
    onUpdate(index, 'anonima', false)
    onUpdate(index, 'clienteBloqueado', Boolean(c.bloqueado))
    onUpdate(index, 'seleccionClientePendiente', false)
    setElegido(null)
    setTermino('')
  }

  function ventaAlPaso() {
    onUpdate(index, 'clienteId', CONSUMIDOR_FINAL_ID)
    onUpdate(index, 'clienteNombre', '')
    onUpdate(index, 'anonima', true)
    onUpdate(index, 'clienteBloqueado', false)
    onUpdate(index, 'negocioId', undefined)
    onUpdate(index, 'negocioNombre', undefined)
    onUpdate(index, 'seleccionClientePendiente', false)
    setElegido(null)
    setTermino('')
  }

  function cambiarCliente() {
    onUpdate(index, 'seleccionClientePendiente', true)
  }

  function cancelarBusqueda() {
    onUpdate(index, 'seleccionClientePendiente', false)
    setElegido(null)
    setTermino('')
  }

  function cobrarTotal() {
    if (total <= 0 || saldo <= 0) return
    const pagos = [...venta.pagos]
    const i = pagos.findIndex(p => p.metodo === 'EFECTIVO')
    if (i < 0) pagos.push({ metodo: 'EFECTIVO', monto: saldo })
    else pagos[i] = { ...pagos[i], monto: pagos[i].monto + saldo }
    onUpdate(index, 'pagos', pagos)
  }

  return (
    <div className="mb-3 min-w-0 space-y-3 rounded-lg border p-3" data-testid={`venta-libre-v2-${index}`}>
      {!buscandoCliente ? (
        <div className="flex items-center justify-between gap-2">
          {hayCliente ? <div>
            <div className="text-sm font-semibold">{venta.negocioNombre || venta.clienteNombre}</div>
            {venta.negocioNombre && <div className="text-xs text-gray-500">{venta.clienteNombre}</div>}
            {venta.clienteBloqueado && <div className="text-xs font-medium text-red-700">Cliente bloqueado: no se le puede dejar saldo.</div>}
          </div> : <div className="text-xs text-gray-600">Pago completo obligatorio.</div>}
          <button type="button" onClick={cambiarCliente} className="min-h-11 rounded-lg border bg-white px-3 text-sm">
            {hayCliente ? 'Cambiar cliente' : 'Añadir cliente (opcional)'}
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          {elegido ? <div className="space-y-2">
            <p className="text-sm font-medium">¿A nombre de quién?</p>
            <button type="button" className="block min-h-11 rounded-lg border px-3" onClick={() => elegir(elegido, '')}>{elegido.nombre} {elegido.apellido}</button>
            {elegido.negocios?.map(n => <button type="button" key={n.id} className="block min-h-11 rounded-lg border px-3" onClick={() => elegir(elegido, n.id)}>{n.nombre}</button>)}
          </div> : <>
            <label className="block text-sm font-medium text-gray-700" htmlFor={`vl-buscar-${index}`}>
              ¿A quién se le vendió?
            </label>
            <input id={`vl-buscar-${index}`} type="search" value={termino}
              onChange={e => setTermino(e.target.value)} placeholder="Nombre, apellido, tienda o celular"
              className="h-11 min-w-0 w-full rounded-lg border px-3 text-sm" autoComplete="off" />
            {meetsMinSearchLength(termino.trim()) && <div className="rounded-lg border bg-white" data-testid="vl-resultados">
              {resultados.map(c => <ClienteResultado key={c.id} cliente={c} term={termino.trim()} onSelect={(sel, negocio) => elegir(sel, negocio?.id)} />)}
              {!resultados.length && !buscando && !error && <p className="p-3 text-sm text-gray-500">Sin resultados para «{termino.trim()}».</p>}
              {buscando && <p className="p-3 text-sm text-gray-400">Buscando…</p>}
              {error && <p className="p-3 text-sm text-amber-700">No se pudo buscar. <button type="button" onClick={reintentar} className="underline">Reintentar</button></p>}
            </div>}
          </>}
          {venta.clienteId && <button type="button" onClick={cancelarBusqueda} className="min-h-11 px-3 text-sm">Cancelar búsqueda</button>}
          {(!venta.clienteId || hayCliente) && <button type="button" onClick={ventaAlPaso} className="min-h-11 rounded-lg border bg-white px-3 text-sm">Dejar sin cliente</button>}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {productos.map(({ key, label, codigo }) => (
          <div key={key} className="min-w-0">
            <label className="text-xs text-gray-500" htmlFor={`vl-${index}-${key}`}>{label}</label>
            <input
              id={`vl-${index}-${key}`}
              type="number"
              inputMode="numeric"
              min={0}
              value={venta[key] as number}
              onChange={(e) => onUpdate(index, key, Math.max(0, parseInt(e.target.value, 10) || 0))}
              className="h-11 min-w-0 w-full rounded-lg border px-2 text-sm"
            />
            <div className="text-[11px] text-gray-400">{precioPendiente && (venta[key] as number) > 0 ? (precioError ? 'por verificar' : 'calculando…') : precios[codigo as keyof PreciosVentaLibre] ? `${formatCurrency(precios[codigo as keyof PreciosVentaLibre] as number)} c/u` : 'precio al guardar'}</div>
          </div>
        ))}
      </div>

      <div className="space-y-2 rounded-lg bg-gray-50 p-3">
        <div className="flex justify-between text-sm"><span>Total</span><b data-testid="vl-total">{precioPendiente ? (precioError ? 'Por verificar' : 'Calculando…') : formatCurrency(total)}</b></div>
        <p className="text-[11px] text-gray-500">Precio de domicilio según cantidad y cliente. Se verifica al confirmar.</p>
        <CobroPedidoEditor pagos={venta.pagos} onChange={pagos => onUpdate(index, 'pagos', pagos)} titulo="Pago de la venta" />
        {!precioPendiente && total > 0 && saldo > 0.01 && <button type="button" onClick={cobrarTotal} className="min-h-11 text-sm font-medium text-blue-600" data-testid="vl-cobrar-total">Cobrar saldo restante en efectivo</button>}
        {onReintentarPrecio && !precioPendiente && total > 0 && <button type="button" className="min-h-11 text-xs text-blue-700 underline" onClick={onReintentarPrecio}>Actualizar precio</button>}
        {precioError && <p role="status" className="text-sm text-amber-700">Precio no disponible. Conserva las cantidades anotadas. <button type="button" onClick={onReintentarPrecio} className="underline">Reintentar</button></p>}

        <div className={`rounded-lg p-2 text-sm font-semibold ${saldo > 0.01 ? 'bg-amber-100 text-amber-900' : 'bg-green-100 text-green-800'}`} data-testid="vl-saldo">
          {precioPendiente ? (precioError ? 'Precio por verificar' : 'Calculando el precio…') : saldo > 0.01 ? `Queda por cobrar ${formatCurrency(saldo)}${hayCliente && !venta.anonima ? ` → fiado de ${venta.clienteNombre}` : ''}` : total > 0 ? 'Pagado completo' : 'Sin productos todavía'}
        </div>
      </div>

      {puedeDeclararFecha && <FechaDeclaradaVentaLibreControl
        index={index}
        valor={venta.fechaDeclaradaVenta}
        onChange={(valor) => onUpdate(index, 'fechaDeclaradaVenta', valor)}
      />}

      {motivos.length > 0 && (
        <ul className="space-y-1 text-sm text-red-700" data-testid="vl-motivos">
          {motivos.map((m) => (
            <li key={m}>• {m}</li>
          ))}
        </ul>
      )}

      <button type="button" onClick={() => onRemove(index)} className="min-h-11 rounded-lg px-3 text-sm text-red-600 hover:bg-red-50">
        Eliminar venta
      </button>
    </div>
  )
}
