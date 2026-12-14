'use client'

import { useState } from 'react'
import { Modal } from '@/components/modal'
import { Button } from '@/components/ui/button'
import { formatCurrency } from '@/lib/utils'
import { parseDateParam, todayStringBogota } from '@/lib/dates'

const mostrarDia = (fecha: string) => new Date(`${fecha}T12:00:00-05:00`).toLocaleDateString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short', year: 'numeric' })

/** #673 / #1029: mismo formulario de confirmación para pagos al personal, sin compartir sus reglas de negocio. */
/** #569: descuento de deudas que se aplicará al pagar esta comisión (lo calcula el servidor). */
export interface VistaDescuento {
  bruto: number
  descuento: number
  neto: number
  vencidoSinCobrar: number
  autorizacion: { porcentaje: number; referencia: string } | null
  sinAutorizacionConDeuda: boolean
  /** #1029 HU-06: saldo de redondeo y lo que se entrega (lo calcula el servidor). Ausente en respuestas antiguas. */
  redondeo?: VistaRedondeo
}

/** #1029 HU-06: lo que se entrega con el saldo de redondeo aplicado. Saldo positivo: a favor del trabajador. */
export interface VistaRedondeo {
  redondea: boolean
  saldoAnterior: number
  objetivo: number
  entregado: number
  ajuste: number
  saldoQueda: number
}

/** Leyenda de lo que pasa con la diferencia del redondeo (fila, ventana y mensaje de confirmación dicen lo mismo). */
export function leyendaSaldoQueda(saldoQueda: number): string | null {
  const c = Math.round(saldoQueda * 100)
  if (c < 0) return `Se pagaron ${formatCurrency(-saldoQueda)} de más; se descuentan de su próximo pago`
  if (c > 0) return `Faltaron ${formatCurrency(saldoQueda)}; se suman a su próximo pago`
  return null
}

type PropsConfirmarPago = {
  nombre: string
  monto: number
  fechaTrabajo: string
  porProduccion: boolean
  medio: string
  fechaInicial: string
  ocupado: boolean
  incierto: boolean
  error: string | null
  onClose: () => void
  onConfirmar: (fechaPagoReal: string) => Promise<void>
  /** Solo comisiones. `cargando` bloquea la confirmación; `error` permite reintentar el cálculo. */
  descuento?: { estado: 'cargando' | 'ok' | 'error'; datos: VistaDescuento | null; onReintentar: () => void }
}

export function ConfirmarPagoComision(props: PropsConfirmarPago) {
  return <ConfirmarPagoPersonal {...props} onConfirmar={(fecha) => props.onConfirmar(fecha)} />
}

export function ConfirmarPagoSueldo({ id, onConfirmar, ...props }: Omit<PropsConfirmarPago, 'porProduccion' | 'incierto' | 'onConfirmar'> & {
  id: string
  onConfirmar: (fecha: string, motivo: string) => Promise<void>
}) {
  return <ConfirmarPagoPersonal {...props} porProduccion={false} incierto={false} sueldoId={id} onConfirmar={onConfirmar} />
}

function ConfirmarPagoPersonal({ nombre, monto, fechaTrabajo, porProduccion, medio, fechaInicial, ocupado, incierto, error, onClose, onConfirmar, sueldoId, descuento }: Omit<PropsConfirmarPago, 'onConfirmar'> & {
  sueldoId?: string
  onConfirmar: (fecha: string, motivo: string) => Promise<void>
}) {
  const [fecha, setFecha] = useState(fechaInicial)
  const [motivo, setMotivo] = useState('')
  const hoy = todayStringBogota()
  const sueldo = sueldoId !== undefined
  const titulo = sueldo ? 'Confirmar pago de sueldo' : 'Registrar pago de comisión'
  const valida = !!fecha && parseDateParam(fecha, '') === fecha && fecha <= hoy
  const requiereMotivo = sueldo && valida && fecha < hoy
  const descuentoListo = !descuento || descuento.estado === 'ok'
  const listo = valida && (!requiereMotivo || motivo.trim().length >= 3) && descuentoListo
  const efectivo = medio === 'Efectivo' || (sueldo && medio === 'Efectivo de la caja')
  const redondeo = descuento?.estado === 'ok' ? descuento.datos?.redondeo : undefined
  const saleDeCaja = redondeo ? redondeo.entregado : descuento?.datos?.neto
  return (
    <Modal open onClose={() => { if (!ocupado) onClose() }} title={titulo}
      overlayClassName="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/50 p-4 md:items-center" data-testid={sueldo ? "confirmar-pago-sueldo" : "confirmar-pago-comision"}>
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (listo && !ocupado) void onConfirmar(fecha, requiereMotivo ? motivo.trim() : '') }}>
        <h3 className="text-lg font-bold text-slate-900">{titulo}</h3>
        <div className="rounded-xl border border-blue-100 bg-blue-50 p-3">
          <p className="font-bold text-slate-800">{nombre} · {formatCurrency(monto)}</p>
          <p className="mt-1 text-sm text-slate-600">{sueldo ? 'Sueldo correspondiente al' : 'Por el trabajo del'} {mostrarDia(fechaTrabajo)}.</p>
          <p className="mt-1 text-xs text-slate-600">{sueldo ? 'El período salarial no cambia.' : porProduccion ? 'Comisión por lo producido: pacas y botellones llenados.' : 'Comisión por las entregas del día de trabajo.'}</p>
          <p className="mt-1 text-sm font-semibold text-blue-900">Medio elegido: {medio}</p>
        </div>
        <label className="block text-sm font-semibold text-slate-700">
          Día en que se entregó el dinero
          <input type="date" required max={hoy} value={fecha} onChange={event => setFecha(event.target.value)} disabled={ocupado || incierto}
            className="mt-2 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-base disabled:opacity-70" data-testid={sueldo ? `sueldo-fecha-${sueldoId}` : "comision-fecha-pago"} />
        </label>
        {requiereMotivo && <label className="block text-sm font-semibold text-slate-700">
          ¿Por qué se anota con otra fecha?
          <input type="text" required minLength={3} maxLength={500} value={motivo} onChange={event => setMotivo(event.target.value)}
            disabled={ocupado} className="mt-2 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-base" data-testid={`sueldo-motivo-${sueldoId}`} />
          <span className="mt-1 block text-xs font-normal text-slate-500">Queda guardado con el pago.</span>
        </label>}
        {descuento && <BloqueDescuento d={descuento} monto={monto} />}
        {redondeo && descuento?.datos && <BloqueRedondeo r={redondeo} neto={descuento.datos.neto} conDeudas={descuento.datos.descuento > 0} medio={medio} />}
        <p className="text-xs text-slate-500">{sueldo ? 'El período salarial se conserva.' : 'El día trabajado se conserva.'} La fecha y hora en que haces este registro se guardan por separado.</p>
        {valida && <div className={`rounded-xl border p-3 text-sm ${efectivo ? 'border-blue-100 bg-blue-50 text-blue-900' : 'border-green-100 bg-green-50 text-green-900'}`}>
          <p className="font-bold">{efectivo ? `Sale de la caja del ${mostrarDia(fecha)}${saleDeCaja !== undefined ? `: ${formatCurrency(saleDeCaja)}` : ''}` : 'No se descuenta del efectivo de la caja'}</p>
          <p className="mt-1">{efectivo ? 'Se cuenta el día en que entregaste los billetes y monedas.' : `Queda registrado como pago por ${medio}.`}</p>
        </div>}
        {incierto && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          Falta comprobar el resultado del envío anterior. El reintento conserva su fecha, medio, importe y clave; no registra otro pago.
        </p>}
        {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button type="button" variant="outline" className="min-h-11 flex-1" disabled={ocupado} onClick={onClose}>{incierto ? 'Volver' : 'Cancelar'}</Button>
          <Button type="submit" className="min-h-11 flex-1" disabled={!listo || ocupado}>
            {ocupado ? 'Comprobando pago…' : incierto ? 'Comprobar el mismo pago' : sueldo ? 'Confirmar pago'
              : descuento && !redondeo ? (efectivo ? 'Sí, le entregué…' : 'Sí, le pagué…')
              : redondeo ? (efectivo ? `Sí, le entregué ${formatCurrency(redondeo.entregado)}` : `Sí, le pagué ${formatCurrency(redondeo.entregado)}`) : 'Sí, ya le pagué'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function BloqueDescuento({ d, monto }: { d: NonNullable<PropsConfirmarPago['descuento']>; monto: number }) {
  if (d.estado === 'cargando') return <p role="status" className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600" data-testid="descuento-cargando">Calculando descuento de deudas y saldo de redondeo…</p>
  if (d.estado === 'error' || !d.datos) {
    return <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800" data-testid="descuento-error">
      No se pudo calcular el descuento de deudas ni el saldo de redondeo. No se pagó nada.
      <button type="button" className="ml-2 font-semibold underline" onClick={d.onReintentar}>Reintentar</button>
    </div>
  }
  const v = d.datos
  if (v.descuento <= 0 && !v.sinAutorizacionConDeuda) return null
  if (v.descuento <= 0) {
    return <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="descuento-sin-autorizacion">
      Este trabajador tiene deuda pendiente pero <b>no tiene autorización registrada</b>: se paga completo. Registra la autorización en Trabajadores → Deudas para descontar en próximos pagos.
    </p>
  }
  return (
    <div className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950" data-testid="descuento-deuda">
      <div className="flex justify-between"><span>Comisión (bruto)</span><b>{formatCurrency(monto)}</b></div>
      <div className="flex justify-between"><span>Descuento de deudas{v.autorizacion ? ` (${v.autorizacion.porcentaje} %)` : ''}</span><b>− {formatCurrency(v.descuento)}</b></div>
      <div className="flex justify-between text-base"><b>Neto a pagar</b><b>{formatCurrency(v.neto)}</b></div>
      <p className="text-xs">El descuento no entra a la caja: reduce la deuda y cuenta como comisión liquidada.{v.vencidoSinCobrar > 0 ? ` Quedan ${formatCurrency(v.vencidoSinCobrar)} vencidos por el tope.` : ''}</p>
    </div>
  )
}

/** #1029 HU-06: la cuenta del redondeo antes de pagar. Con deudas, parte del neto (el descuento ya se aplicó antes de redondear). */
function BloqueRedondeo({ r, neto, conDeudas, medio }: { r: VistaRedondeo; neto: number; conDeudas: boolean; medio: string }) {
  const conSaldo = Math.round(r.saldoAnterior * 100) !== 0
  const leyenda = leyendaSaldoQueda(r.saldoQueda)
  return (
    <div className="space-y-1 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950" data-testid="redondeo-cuenta">
      <div className="flex justify-between"><span>{conDeudas ? 'Neto después de deudas' : 'Comisión del día'}</span><b>{formatCurrency(neto)}</b></div>
      {conSaldo && <>
        <div className="flex justify-between" data-testid="redondeo-saldo-anterior">
          <span>{r.saldoAnterior > 0 ? 'A su favor del pago anterior' : 'Debe del pago anterior'}</span>
          <b>{r.saldoAnterior > 0 ? '+' : '−'} {formatCurrency(Math.abs(r.saldoAnterior))}</b>
        </div>
        <div className="flex justify-between"><span>Le toca exacto</span><b>{formatCurrency(r.objetivo)}</b></div>
      </>}
      <div className="flex justify-between border-t border-blue-200 pt-1 text-base">
        <b>{r.redondea ? 'Se entrega en efectivo' : `Se paga por ${medio}`}</b><b data-testid="redondeo-entregado">{formatCurrency(r.entregado)}</b>
      </div>
      {leyenda && <p className="pt-1"><span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900" data-testid="redondeo-leyenda">{leyenda}</span></p>}
      {r.redondea
        ? <p className="text-xs text-blue-900">No hay monedas de $50: se entrega en múltiplos de $100. La comisión queda registrada exacta.</p>
        : conSaldo && <p className="text-xs text-blue-900">Por {medio} se paga exacto con el saldo aplicado; el saldo queda en cero.</p>}
    </div>
  )
}
