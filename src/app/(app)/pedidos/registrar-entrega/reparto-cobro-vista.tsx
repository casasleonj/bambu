// #1203: cómo se reparte el dinero de la entrega cuando el cliente tiene otras deudas
// (maquetas aprobadas: cifras, una tarjeta por pedido del más antiguo al más nuevo y el saldo a favor).
import type { RepartoCobroEntrega } from '@/lib/fiados-cobro'
import { pesos, saldoActual, type DeudasCliente, type PedidoParaEntrega } from './logica'

const CHIP = 'whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold'
const VERDE = `${CHIP} bg-emerald-100 text-emerald-800`
const AMBAR = `${CHIP} bg-amber-100 text-amber-800`
const AZUL = `${CHIP} bg-blue-100 text-blue-800`
const VIOLETA = `${CHIP} bg-violet-100 text-violet-800`

const fechaCorta = (iso: string) =>
  new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', timeZone: 'America/Bogota' }).format(new Date(iso)).replace('.', '')

interface Fila { id: string; numero: number; fecha?: string; hoy: boolean; debe: number; recibe: number }

function Tarjeta({ f }: { f: Fila }) {
  const quedan = Math.max(0, Math.round((f.debe - f.recibe) * 100) / 100)
  const avance = f.debe > 0 ? Math.min(100, Math.round((f.recibe / f.debe) * 100)) : 0
  return (
    <li className={`rounded-lg border p-3 ${f.hoy ? 'border-blue-300 bg-blue-50/40' : 'border-gray-200 bg-white'}`} data-testid={`re-reparto-${f.numero}`}>
      <div className="flex items-center justify-between gap-2 text-sm">
        <span>
          <b>#{f.numero}</b>
          {f.hoy ? <span className={`${AZUL} ml-1`}>Hoy</span> : f.fecha ? <span className="text-gray-600"> · {fechaCorta(f.fecha)}</span> : null}
        </span>
        {quedan <= 0 ? <span className={VERDE}>Pagado · {pesos(f.debe)}</span> : <span className={AMBAR}>Quedan {pesos(quedan)}</span>}
      </div>
      <div className="my-2 h-2 overflow-hidden rounded-full bg-amber-200" aria-hidden>
        <div className="h-full bg-emerald-500" style={{ width: `${avance}%` }} />
      </div>
      <span className="text-xs text-gray-600">
        {f.hoy && f.recibe <= 0 ? 'No alcanza el dinero para el pedido de hoy' : `Recibe ${pesos(f.recibe)} de ${pesos(f.debe)}`}
      </span>
    </li>
  )
}

export function RepartoCobroEntregaVista({ pedido, deudas, reparto, monto }: { pedido: PedidoParaEntrega; deudas: DeudasCliente; reparto: RepartoCobroEntrega; monto: number }) {
  const aplicado = new Map([...reparto.anteriores, ...reparto.posteriores].map((a) => [a.pedidoId, a.montoAplicado]))
  const fila = (d: DeudasCliente['anteriores'][number]): Fila => ({ id: d.id, numero: d.numero, fecha: d.fecha, hoy: false, debe: d.exigible ?? d.saldo, recibe: aplicado.get(d.id) ?? 0 })
  const filas: Fila[] = [
    ...deudas.anteriores.map(fila),
    { id: pedido.id, numero: pedido.numero, hoy: true, debe: saldoActual(pedido), recibe: reparto.alPedido },
    ...deudas.posteriores.map(fila),
  ]
  const centavos = (n: number) => Math.round(n * 100)
  const deudaTotal = filas.reduce((s, f) => s + centavos(f.debe), 0)
  const pagado = centavos(monto) - centavos(reparto.sobrante)
  const quedaDebiendo = (deudaTotal - pagado) / 100
  const otras = (pagado - centavos(reparto.alPedido)) / 100
  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="re-reparto">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <div className="rounded-lg bg-blue-50 p-2 text-blue-900"><small className="block text-xs">Recibido</small><b>{pesos(monto)}</b></div>
        {quedaDebiendo <= 0 ? (
          <div className="rounded-lg bg-emerald-50 p-2 text-emerald-800"><small className="block text-xs">Paga todo lo que debe</small><b>{pesos(pagado / 100)}</b></div>
        ) : (
          <div className="rounded-lg bg-emerald-50 p-2 text-emerald-800"><small className="block text-xs">Paga deudas viejas</small><b>{pesos(otras)}</b></div>
        )}
        {reparto.sobrante > 0 ? (
          <div className="rounded-lg bg-violet-50 p-2 text-violet-800"><small className="block text-xs">Saldo a favor</small><b>{pesos(reparto.sobrante)}</b></div>
        ) : quedaDebiendo > 0 ? (
          <div className="rounded-lg bg-amber-50 p-2 text-amber-900"><small className="block text-xs">Queda debiendo</small><b>{pesos(quedaDebiendo)}</b></div>
        ) : null}
      </div>
      <span className="text-sm font-semibold text-gray-800">Se aplica del más antiguo al más nuevo</span>
      <ul className="flex flex-col gap-2">{filas.map((f) => <Tarjeta key={f.id} f={f} />)}</ul>
      {reparto.sobrante > 0 && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-violet-200 bg-violet-50 p-3 text-sm text-violet-900" data-testid="re-saldo-favor">
          <span><b>Sobran {pesos(reparto.sobrante)}</b><br /><span className="text-xs">Quedan a favor de {pedido.nombreCliente} para su próximo pedido.</span></span>
          <span className={VIOLETA}>Saldo a favor</span>
        </div>
      )}
    </div>
  )
}
