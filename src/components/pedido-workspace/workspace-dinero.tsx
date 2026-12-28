'use client'

import { useState, type ReactNode } from 'react'
import { METODOS_PAGO } from '@/lib/metodos-pago'
import { formatImportePedido as formatCurrency } from '@/lib/precio-formato'
import type { DraftPago } from './types'
import { resolverCampoCobro } from './cobro-campo'

type Metodo = DraftPago['metodo']

export interface WorkspaceDineroProps {
  /** total calculado por el backend (preview); null mientras no hay cálculo. */
  total: number | null
  /** saldo que proyecta el backend con los pagos actuales. */
  saldoProyectado: number | null
  pagos: DraftPago[]
  /** método de "pagar completo" activo (el pago sigue al total), o null. */
  pagoCompleto: Metodo | null
  /** B-20: el total es una estimación local (sin conexión), no el del servidor. */
  totalEstimado?: boolean
  /** venta a CONSUMIDOR_FINAL: no puede quedar saldo (DEUDOR_REQUERIDO). */
  esAnonima: boolean
  disabled?: boolean
  onPagarCompleto: (metodo: Metodo) => void
  onSetPagos: (pagos: DraftPago[]) => void
  /** «Recibido en efectivo» controlado por el padre (para el aviso de cobro, #828). Sin esto, estado interno. */
  recibido?: string
  onRecibidoChange?: (valor: string) => void
  /**
   * #1243: lo que el pedido nuevo queda debiendo cuando el pago abona primero fiados anteriores del cliente.
   * Sin reparto queda `undefined` y el saldo es el de siempre.
   */
  saldoTrasReparto?: number
  /** #1243: el recuadro del reparto entre fiados (va antes del resumen del saldo). */
  children?: ReactNode
}

/**
 * Zona Dinero del PedidosWorkspace (P0 — docs/pedidos/HUB_REVISION_INTEGRAL_v1.0.md).
 *
 * Distingue lo que el negocio necesita separar:
 *   total de la venta ≠ dinero recibido ≠ cambio ≠ dinero aplicado.
 * Solo el **aplicado** viaja al backend como `pagos[]` (es lo que se persiste
 * como `Pago`). El excedente en efectivo es solo ayuda de caja (cambio): no se
 * envía ni se guarda como saldo a favor.
 *
 * #1083: pago simple con UN campo «Recibido» que al elegir el método ya trae el
 * total completo (regla en `cobro-campo.ts`); «Pago mixto» combina métodos.
 *
 * No calcula precios ni decide si se puede confirmar: el total, el saldo y el
 * bloqueo (DEUDOR_REQUERIDO, límite de fiados) vienen del preview del backend.
 */
export function WorkspaceDinero({
  total, saldoProyectado, pagos, pagoCompleto, totalEstimado = false, esAnonima, disabled, onPagarCompleto, onSetPagos,
  recibido: recibidoControlado, onRecibidoChange, saldoTrasReparto, children,
}: WorkspaceDineroProps) {
  const [recibidoInterno, setRecibidoInterno] = useState('')
  const [mixtoManual, setMixtoManual] = useState(false)
  const [topeAviso, setTopeAviso] = useState(false)
  // texto que la persona está tecleando mientras el pago es parcial (evita perder «0» o «0,»).
  const [campoTexto, setCampoTexto] = useState<string | null>(null)
  const recibido = recibidoControlado ?? recibidoInterno
  const setRecibido = onRecibidoChange ?? setRecibidoInterno

  // Mixto: lo pide la persona o ya hay más de un método aplicado.
  const mixto = mixtoManual || pagos.length > 1

  const aplicado = pagos.reduce((s, p) => s + (p.monto || 0), 0)
  const efectivoAplicado = pagos.filter((p) => p.metodo === 'EFECTIVO').reduce((s, p) => s + (p.monto || 0), 0)
  const recibidoNum = Number(recibido) || 0
  const cambio = recibidoNum - efectivoAplicado
  const metodosUsados = new Set(pagos.map((p) => p.metodo))
  const saldo = saldoTrasReparto ?? saldoProyectado ?? (total != null ? Math.max(0, total - aplicado) : null)
  const restante = total != null ? Math.max(0, total - aplicado) : 0
  const progreso = total != null && total > 0 ? Math.min(100, Math.round((aplicado / total) * 100)) : 0

  const metodoSimple: Metodo | null = !mixto && pagos.length === 1 ? pagos[0].metodo : null
  const infoSimple = METODOS_PAGO.find((m) => m.id === metodoSimple)
  // En pago simple el campo muestra lo escrito (excedente en efectivo) o, si no, lo aplicado.
  const valorCampo = campoTexto ?? (recibido !== '' ? recibido : pagos[0]?.monto ? String(pagos[0].monto) : '')

  const setMonto = (idx: number, valor: string) => {
    const monto = Math.max(0, Number(valor) || 0)
    onSetPagos(pagos.map((p, i) => (i === idx ? { ...p, monto } : p)))
  }
  const quitar = (idx: number) => onSetPagos(pagos.filter((_, i) => i !== idx))
  const agregar = (metodo: Metodo) => onSetPagos([...pagos, { metodo, monto: restante }])

  const elegirMetodo = (metodo: Metodo) => {
    setTopeAviso(false)
    setCampoTexto(null)
    setRecibido('')
    if (metodoSimple === metodo) {
      // tocar de nuevo el método elegido lo quita: la venta queda sin pago.
      onSetPagos([])
      return
    }
    onPagarCompleto(metodo)
  }

  const editarCampo = (valor: string) => {
    if (!metodoSimple) return
    if (total == null) { setRecibido(valor); return }
    const r = resolverCampoCobro(metodoSimple, total, valor)
    setTopeAviso(r.tope)
    if (r.accion === 'COMPLETO') {
      setCampoTexto(null)
      setRecibido(r.recibido)
      // no re-despachar si ya está completo: evita invalidar el preview al teclear el excedente.
      if (pagoCompleto !== metodoSimple) onPagarCompleto(metodoSimple)
    } else {
      setCampoTexto(valor)
      setRecibido('')
      onSetPagos(r.pagos)
    }
  }

  const activarMixto = () => {
    setMixtoManual(true)
    if (pagos.length === 0) onSetPagos([{ metodo: 'EFECTIVO', monto: 0 }])
  }
  const volverASimple = () => {
    setMixtoManual(false)
    setTopeAviso(false)
    setCampoTexto(null)
    setRecibido('')
    const primero = pagos[0]?.metodo ?? 'EFECTIVO'
    onPagarCompleto(primero)
  }

  return (
    <section data-testid="workspace-dinero" className="min-w-0 space-y-3 rounded-2xl border bg-white p-4 shadow-sm">
      <div className="flex items-end justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wide text-gray-500">💰 Cobro</h3>
        {total != null && (
          <span className="text-right" data-testid="dinero-total">
            {totalEstimado && <span className="mr-1 text-xs text-gray-500">Total estimado</span>}
            {!totalEstimado && <span className="sr-only">Total </span>}
            <span className="text-2xl font-extrabold tracking-tight text-gray-900">{formatCurrency(total)}</span>
          </span>
        )}
      </div>

      {!mixto && (
        <div className="space-y-2">
          {metodoSimple == null && <p className="text-xs text-gray-500">¿Cómo pagó? (o déjalo sin pago)</p>}
          <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Método de pago">
            {METODOS_PAGO.filter(m => m.id !== 'BONO').map((m) => {
              const activo = metodoSimple === m.id
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={disabled}
                  aria-pressed={activo}
                  data-testid={`dinero-pagar-completo-${m.id}`}
                  onClick={() => elegirMetodo(m.id as Metodo)}
                  className={`min-w-0 whitespace-nowrap rounded-xl border px-1 py-2 text-[11.5px] font-semibold tracking-tight transition disabled:opacity-50 ${
                    activo ? 'border-blue-300 bg-blue-50 text-blue-700' : 'bg-gray-50 text-gray-700 hover:bg-gray-100'
                  }`}
                >
                  <span aria-hidden>{m.emoji}</span> {m.nombre}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            disabled={disabled}
            data-testid="dinero-pago-parcial"
            onClick={activarMixto}
            className="text-xs font-bold text-blue-600 underline-offset-2 hover:underline"
          >
            ＋ Pago mixto (parcial o combinado)
          </button>
        </div>
      )}

      {metodoSimple && (
        <div className="space-y-2">
          <div className={`min-w-0 rounded-xl border px-3 py-2 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100`}>
            <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wide text-gray-500">
              <label htmlFor="dinero-recibido">
                {metodoSimple === 'EFECTIVO' ? 'Recibido en efectivo' : `Monto pagado · ${infoSimple?.nombre ?? metodoSimple}`}
              </label>
              {pagoCompleto && (
                <span title="Se ajusta solo si cambias productos o precios" className="shrink-0 rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-bold normal-case text-green-800" data-testid="dinero-sigue-total">
                  Completo
                </span>
              )}
            </div>
            <div className="mt-1 flex min-w-0 items-baseline gap-1">
              <span aria-hidden className="text-xl font-semibold text-gray-400">$</span>
              <input
                id="dinero-recibido"
                type="number"
                inputMode="numeric"
                min={0}
                disabled={disabled}
                data-testid="dinero-recibido"
                value={valorCampo}
                onChange={(e) => editarCampo(e.target.value)}
                placeholder={total != null ? String(total) : '0'}
                className="min-w-0 flex-1 appearance-none border-0 bg-transparent p-0 text-2xl font-extrabold text-gray-900 shadow-none outline-none ring-0 focus:outline-none focus-visible:outline-none! focus:ring-0"
              />
            </div>
          </div>
          {topeAviso && (
            <p role="status" className="text-xs text-amber-700" data-testid="dinero-tope">
              El pago no puede superar el total: no hay cambio con {infoSimple?.nombre ?? metodoSimple}.
            </p>
          )}
        </div>
      )}

      {mixto && (
        <div className="space-y-2">
          {pagos.map((p, idx) => {
            const info = METODOS_PAGO.find((m) => m.id === p.metodo)
            return (
              <div key={`${p.metodo}-${idx}`} className="min-w-0 rounded-xl border px-3 py-2">
                <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wide text-gray-500">
                  <label htmlFor={`dinero-monto-${idx}`}>
                    <span aria-hidden>{info?.emoji}</span> {info?.nombre ?? p.metodo}
                  </label>
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={`Quitar pago ${info?.nombre ?? p.metodo}`}
                    data-testid={`dinero-quitar-${idx}`}
                    onClick={() => quitar(idx)}
                    className="font-semibold normal-case text-gray-400 hover:text-red-500"
                  >
                    ✕ quitar
                  </button>
                </div>
                <div className="mt-1 flex min-w-0 items-baseline gap-1">
                  <span aria-hidden className="text-xl font-semibold text-gray-400">$</span>
                  <input
                    id={`dinero-monto-${idx}`}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    disabled={disabled}
                    data-testid={`dinero-pago-monto-${idx}`}
                    value={p.monto || ''}
                    onChange={(e) => setMonto(idx, e.target.value)}
                    className="min-w-0 flex-1 appearance-none border-0 bg-transparent p-0 text-2xl font-extrabold text-gray-900 shadow-none outline-none ring-0 focus:outline-none focus-visible:outline-none! focus:ring-0"
                  />
                </div>
              </div>
            )
          })}
          {restante > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-gray-500">Agregar método:</span>
              {METODOS_PAGO.filter((m) => m.id !== 'BONO' && !metodosUsados.has(m.id as Metodo)).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={disabled}
                  data-testid={`dinero-agregar-${m.id}`}
                  onClick={() => agregar(m.id as Metodo)}
                  className="rounded-full border border-dashed border-blue-300 bg-blue-50/40 px-2.5 py-1 text-xs font-bold text-blue-700 hover:bg-blue-50"
                >
                  {m.emoji} {m.nombre}
                </button>
              ))}
            </div>
          )}
          {efectivoAplicado > 0 && (
            <div className="flex items-center gap-2 text-sm">
              <label htmlFor="dinero-recibido" className="text-gray-600">Recibido en efectivo</label>
              <input
                id="dinero-recibido"
                type="number"
                inputMode="numeric"
                min={0}
                disabled={disabled}
                data-testid="dinero-recibido"
                value={recibido}
                onChange={(e) => setRecibido(e.target.value)}
                placeholder={String(efectivoAplicado)}
                className="w-28 min-w-0 rounded-lg border px-2 py-1 text-right"
              />
            </div>
          )}
          <button
            type="button"
            disabled={disabled}
            data-testid="dinero-volver-simple"
            onClick={volverASimple}
            className="text-xs font-bold text-blue-600 underline-offset-2 hover:underline"
          >
            ✓ Pago mixto · volver a pago simple
          </button>
        </div>
      )}

      {efectivoAplicado > 0 && recibidoNum > 0 && (
        cambio >= 0 ? (
          <div role="status" className="flex items-center justify-between rounded-xl bg-green-100 px-3 py-2 text-sm font-extrabold text-green-800">
            <span>Devolver al cliente</span>
            <span data-testid="dinero-cambio"><span className="sr-only">Cambio </span>{formatCurrency(cambio)}</span>
          </div>
        ) : (
          <div role="status" className="flex items-center justify-between rounded-xl bg-amber-100 px-3 py-2 text-sm font-extrabold text-amber-800">
            <span>Faltan en efectivo</span>
            <span data-testid="dinero-falta-efectivo"><span className="sr-only">Faltan </span>{formatCurrency(-cambio)}</span>
          </div>
        )
      )}

      {children}

      <div
        className="h-2 overflow-hidden rounded-full bg-gray-200"
        role="progressbar"
        aria-label="Cobrado del total"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progreso}
      >
        <div className="h-full rounded-full bg-green-600 transition-[width]" style={{ width: `${progreso}%` }} />
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
        <dt className="text-gray-500">Dinero aplicado</dt>
        <dd className="text-right font-medium" data-testid="dinero-aplicado">{formatCurrency(aplicado)}</dd>
        <dt className="text-gray-500">Saldo pendiente</dt>
        <dd
          className={`text-right font-semibold ${saldo && saldo > 0 ? 'text-red-600' : 'text-green-700'}`}
          data-testid="dinero-saldo"
        >
          {saldo == null ? '—' : saldo > 0 ? formatCurrency(saldo) : 'Pagado'}
        </dd>
      </dl>

      {esAnonima && saldo != null && saldo > 0 && (
        <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800" data-testid="dinero-deudor-requerido">
          Venta sin cliente: registra el pago completo. Si queda debiendo, toma la operación como pedido con el cliente identificado.
        </p>
      )}
    </section>
  )
}
