'use client'

import { useState } from 'react'
import { Modal } from '@/components/modal'
import { Button } from '@/components/ui/button'
import { formatCurrency } from '@/lib/utils'
import { parseDateParam, todayStringBogota } from '@/lib/dates'
import { BloqueRedondeo, type VistaRedondeo } from '@/components/redondeo-pago'
import type { RepartoSelladorDia } from '@/lib/comision-pagada'
import { RepartoSellador } from './reparto-sellador'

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

export { leyendaSaldoQueda, type VistaRedondeo } from '@/components/redondeo-pago'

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
  /** #1264: texto de la observación que ya quedó en el intento (al reabrir en estado incierto). */
  observacionInicial?: string
  onClose: () => void
  /** #1264: la observación viaja con la confirmación (texto plano, ≤500; vacío = sin nota). */
  onConfirmar: (fechaPagoReal: string, motivo: string, observacion: string) => Promise<void>
  /** Solo comisiones. `cargando` bloquea la confirmación; `error` permite reintentar el cálculo. */
  descuento?: { estado: 'cargando' | 'ok' | 'error'; datos: VistaDescuento | null; onReintentar: () => void }
  /** Refs #630: «el sellador reparte» con montos; solo informativo, con lo que se le entrega. */
  reparto?: RepartoSelladorDia
}

export function ConfirmarPagoComision({ onConfirmar, ...props }: Omit<PropsConfirmarPago, 'onConfirmar'> & {
  onConfirmar: (fechaPagoReal: string, observacion: string) => Promise<void>
}) {
  return <ConfirmarPagoPersonal {...props} onConfirmar={(fecha, _motivo, observacion) => onConfirmar(fecha, observacion)} />
}

export function ConfirmarPagoSueldo({ id, onConfirmar, incierto = false, ...props }: Omit<PropsConfirmarPago, 'porProduccion' | 'incierto' | 'onConfirmar'> & {
  id: string
  /** #1264: en sueldo, tras un envío sin respuesta cierta el campo de observación queda en solo lectura. */
  incierto?: boolean
  onConfirmar: (fecha: string, motivo: string, observacion: string) => Promise<void>
}) {
  return <ConfirmarPagoPersonal {...props} porProduccion={false} incierto={incierto} sueldoId={id} onConfirmar={onConfirmar} />
}

function ConfirmarPagoPersonal({ nombre, monto, fechaTrabajo, porProduccion, medio, fechaInicial, ocupado, incierto, error, observacionInicial, onClose, onConfirmar, sueldoId, descuento, reparto }: Omit<PropsConfirmarPago, 'onConfirmar'> & {
  sueldoId?: string
  onConfirmar: (fecha: string, motivo: string, observacion: string) => Promise<void>
}) {
  const [fecha, setFecha] = useState(fechaInicial)
  const [motivo, setMotivo] = useState('')
  const [observacion, setObservacion] = useState(observacionInicial ?? '')
  const hoy = todayStringBogota()
  const sueldo = sueldoId !== undefined
  const titulo = sueldo ? 'Confirmar pago de sueldo' : 'Registrar pago de comisión'
  const valida = !!fecha && parseDateParam(fecha, '') === fecha && fecha <= hoy
  const requiereMotivo = sueldo && valida && fecha < hoy
  const descuentoListo = !descuento || descuento.estado === 'ok'
  const listo = valida && (!requiereMotivo || motivo.trim().length >= 3) && descuentoListo
  const efectivo = medio === 'Efectivo' || (sueldo && medio === 'Efectivo de la caja')
  // #1029 HU-06 parte 2: el efectivo «por fuera de la caja» también se entrega redondeado, pero no resta de la caja del cierre.
  const fueraDeCaja = sueldo && medio === 'Por fuera de la caja'
  const redondeo = descuento?.estado === 'ok' ? descuento.datos?.redondeo : undefined
  const saleDeCaja = redondeo ? redondeo.entregado : descuento?.datos?.neto
  return (
    <Modal open onClose={() => { if (!ocupado) onClose() }} title={titulo}
      overlayClassName="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/50 p-4 md:items-center" data-testid={sueldo ? "confirmar-pago-sueldo" : "confirmar-pago-comision"}>
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (listo && !ocupado) void onConfirmar(fecha, requiereMotivo ? motivo.trim() : '', observacion.trim()) }}>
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
            disabled={ocupado || incierto} className="mt-2 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-base disabled:opacity-70 disabled:bg-slate-100" data-testid={`sueldo-motivo-${sueldoId}`} />
          <span className="mt-1 block text-xs font-normal text-slate-500">Queda guardado con el pago.</span>
        </label>}
        {descuento && <BloqueDescuento d={descuento} monto={monto} soloRedondeo={sueldo} />}
        {redondeo && descuento?.datos && <BloqueRedondeo r={redondeo} neto={descuento.datos.neto} medio={medio}
          etiquetaNeto={sueldo ? 'Sueldo' : descuento.datos.descuento > 0 ? 'Neto después de deudas' : 'Comisión del día'}
          registro={sueldo ? 'La nómina' : 'La comisión'} fueraDeCaja={fueraDeCaja} />}
        {reparto && saleDeCaja !== undefined && <RepartoSellador reparto={reparto} selladorNombre={nombre} entregado={saleDeCaja} efectivo={efectivo} />}
        {/* #1264: observación interna opcional del pago. Texto plano, máximo 500; vacío o solo espacios = sin nota. */}
        <label className="block text-sm font-semibold text-slate-700">
          <span className="flex items-baseline justify-between gap-2">
            <span>Observaciones (opcional)</span>
            <span className="text-xs font-normal text-slate-500" data-testid={sueldo ? `sueldo-observacion-contador-${sueldoId}` : "comision-observacion-contador"}>{observacion.length} / 500</span>
          </span>
          <textarea rows={2} maxLength={500} value={observacion} onChange={event => setObservacion(event.target.value)}
            disabled={ocupado || incierto} placeholder="Opcional"
            className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base disabled:bg-slate-100 disabled:text-slate-600"
            data-testid={sueldo ? `sueldo-observacion-${sueldoId}` : "comision-observacion"} />
          <span className="mt-1 block text-xs font-normal text-slate-500">Nota interna del pago. Queda escrita con este pago y no se puede editar después. No aparece en PDF, Reporte Jefes ni mensajes al cliente.</span>
        </label>
        <p className="text-xs text-slate-500">{sueldo ? 'El período salarial se conserva.' : 'El día trabajado se conserva.'} La fecha y hora en que haces este registro se guardan por separado.</p>
        {valida && <div className={`rounded-xl border p-3 text-sm ${efectivo ? 'border-blue-100 bg-blue-50 text-blue-900' : 'border-green-100 bg-green-50 text-green-900'}`}>
          <p className="font-bold">{efectivo ? `Sale de la caja del ${mostrarDia(fecha)}${saleDeCaja !== undefined ? `: ${formatCurrency(saleDeCaja)}` : ''}` : 'No se descuenta del efectivo de la caja'}</p>
          <p className="mt-1">{efectivo ? 'Se cuenta el día en que entregaste los billetes y monedas.' : fueraDeCaja ? 'Queda registrado como pago en efectivo por fuera de la caja.' : `Queda registrado como pago por ${medio}.`}</p>
        </div>}
        {incierto && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {sueldo
            ? 'No sabemos si el pago se registró. Reintenta desde aquí; si ya estaba pagado, te mostraremos el registro guardado tal como quedó.'
            : 'Falta comprobar el resultado del envío anterior. El reintento conserva su fecha, medio, importe, clave y observación; no registra otro pago.'}
        </p>}
        {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button type="button" variant="outline" className="min-h-11 flex-1" disabled={ocupado} onClick={onClose}>{incierto ? 'Volver' : 'Cancelar'}</Button>
          <Button type="submit" className="min-h-11 flex-1" disabled={!listo || ocupado}>
            {ocupado ? 'Comprobando pago…' : incierto ? 'Comprobar el mismo pago'
              : redondeo ? (redondeo.redondea ? `Sí, le entregué ${formatCurrency(redondeo.entregado)}` : `Sí, le pagué ${formatCurrency(redondeo.entregado)}`)
              : descuento ? (efectivo || fueraDeCaja ? 'Sí, le entregué…' : 'Sí, le pagué…')
              : sueldo ? 'Confirmar pago' : 'Sí, ya le pagué'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function BloqueDescuento({ d, monto, soloRedondeo }: { d: NonNullable<PropsConfirmarPago['descuento']>; monto: number; soloRedondeo: boolean }) {
  if (d.estado === 'cargando') return <p role="status" className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600" data-testid="descuento-cargando">{soloRedondeo ? 'Calculando saldo de redondeo…' : 'Calculando descuento de deudas y saldo de redondeo…'}</p>
  if (d.estado === 'error' || !d.datos) {
    return <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800" data-testid="descuento-error">
      {soloRedondeo ? 'No se pudo calcular el saldo de redondeo.' : 'No se pudo calcular el descuento de deudas ni el saldo de redondeo.'} No se pagó nada.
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
