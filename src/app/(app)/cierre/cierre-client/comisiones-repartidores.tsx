'use client'

import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ComisionRepartidorDetalle } from '@/components/comision-repartidor-detalle'
import type { ComisionRepartidor } from '@/lib/comision-repartidor-calculo'
import { Button } from '@/components/ui/button'
import { formatCurrency } from '@/lib/utils'
import { todayStringBogota } from '@/lib/dates'
import { calcularEntregaRedondeo } from '@/lib/redondeo-pago'
import { ConfirmarPagoComision, leyendaSaldoQueda, type VistaDescuento, type VistaRedondeo } from './confirmar-pago-comision'
import type { CierreData } from './types'
import type { ObservacionPagoCierre } from '@/lib/observacion-pago'

// #630 F4B-2: en la lista de producción una fila puede traer con quién trabajó (equipo del sellador).
type Repartidor = NonNullable<CierreData['comisionesAuto']>['repartidores'][number] & { equipo?: import('@/lib/comision-pagada').ComisionSelladorDia['equipo'] }

/** Cómo se presenta una fila de producción: sellador solo, sellador de un equipo o acompañante pagado por la oficina. */
export function etiquetaProduccion(equipo: Repartidor['equipo']): string {
  if (!equipo) return 'Sellador · comisión por lo producido'
  const otros = equipo.papel === 'AYUDANTE' ? equipo.companeros.filter((n) => n !== equipo.selladorNombre) : equipo.companeros
  const con = otros.length ? ` · con ${otros.join(' y ')}` : ''
  if (equipo.papel === 'AYUDANTE') return `Acompañó a ${equipo.selladorNombre} · le paga la oficina${con}`
  return equipo.oficinaPaga ? `Sellador · lo que queda del equipo${con}` : `Sellador · reparte él${con}`
}

/** #305: con qué se paga una comisión. Solo el efectivo se resta de la caja del día. */
export type MedioComision = 'EFECTIVO' | 'NEQUI' | 'TRANSFERENCIA' | 'DAVIPLATA'
export const MEDIOS_COMISION: { valor: MedioComision; etiqueta: string }[] = [
  { valor: 'EFECTIVO', etiqueta: 'Efectivo' },
  { valor: 'NEQUI', etiqueta: 'Nequi' },
  { valor: 'TRANSFERENCIA', etiqueta: 'Transferencia' },
  { valor: 'DAVIPLATA', etiqueta: 'Daviplata' },
]
const etiquetaMedio = (m: MedioComision) => MEDIOS_COMISION.find((x) => x.valor === m)?.etiqueta ?? m

interface IntentoComision {
  trabajadorId: string
  fecha: string
  fechaPagoReal: string
  montoEsperado: number
  /** #569: descuento de deudas que mostró la pantalla; el servidor responde 409 si ya es otro. */
  descuentoEsperado: number
  metodo: MedioComision
  concepto: 'PRODUCCION' | 'REPARTO'
  offlineId: string
  /** #1029 HU-06: saldo de redondeo y lo que se entrega según la pantalla; el servidor responde 409 si ya es otro. */
  saldoEsperado: number
  entregadoEsperado: number
  /** #1264: observación interna del intento; se reenvía idéntica al reintentar. */
  observacion: string
}

const num = (o: object, k: string): number | null => {
  const v: unknown = (o as Record<string, unknown>)[k]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** #1029 HU-06: la parte de redondeo de la vista previa; sin ella no se puede confirmar el pago. */
function vistaRedondeo(valor: unknown): VistaRedondeo | null {
  if (!valor || typeof valor !== 'object') return null
  const redondea: unknown = (valor as Record<string, unknown>).redondea
  const campos = ['saldoAnterior', 'objetivo', 'entregado', 'ajuste', 'saldoQueda'] as const
  const leidos = campos.map((k) => num(valor, k))
  if (typeof redondea !== 'boolean' || leidos.some((v) => v === null)) return null
  const [saldoAnterior, objetivo, entregado, ajuste, saldoQueda] = leidos as number[]
  return { redondea, saldoAnterior, objetivo, entregado, ajuste, saldoQueda }
}

/** Texto de un saldo de redondeo con su signo: «+$40» a favor del trabajador, «−$40» si él lo debe. */
const conSigno = (v: number) => `${v > 0 ? '+' : '−'}${formatCurrency(Math.abs(v))}`
const hayCentavos = (v: number | undefined) => v !== undefined && Math.round(v * 100) !== 0
const chipSaldo = (favor: boolean) => `rounded-full px-2 py-0.5 text-[11px] font-bold ${favor ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-900'}`

function respuestaPago(valor: unknown): { monto: number; metodo: MedioComision; fechaPagoReal: string | null; entregado: number | null; saldoRedondeo: number | null } | null {
  if (!valor || typeof valor !== 'object' || !('pago' in valor)) return null
  const p = valor.pago
  if (!p || typeof p !== 'object' || !('monto' in p) || typeof p.monto !== 'number' || !Number.isFinite(p.monto) || p.monto <= 0 || !('metodo' in p)
    || !MEDIOS_COMISION.some(m => m.valor === p.metodo) || !('fechaPagoReal' in p)
    || (p.fechaPagoReal !== null && typeof p.fechaPagoReal !== 'string')) return null
  return { monto: p.monto, metodo: p.metodo as MedioComision, fechaPagoReal: p.fechaPagoReal, entregado: num(p, 'entregado'), saldoRedondeo: num(valor, 'saldoRedondeo') }
}

function respuestaError(valor: unknown): { mensaje: string | null; codigo: string | null; entregado: number | null } {
  const vacio = { mensaje: null, codigo: null, entregado: null }
  if (!valor || typeof valor !== 'object' || !('error' in valor)) return vacio
  const e = valor.error
  if (!e || typeof e !== 'object') return vacio
  const impacto = 'impacto' in e && e.impacto && typeof e.impacto === 'object' ? e.impacto : null
  return { mensaje: 'message' in e && typeof e.message === 'string' ? e.message : null,
    codigo: 'code' in e && typeof e.code === 'string' ? e.code : null,
    entregado: impacto ? num(impacto, 'entregado') : null }
}

/** Quiénes se muestran: los que tienen comisión, algo pagado o algo por conciliar ese día. */
export const visiblesDeComision = (lista: Repartidor[]): Repartidor[] =>
  lista.filter((r) => r.total > 0 || r.pagado > 0 || (r.revisiones?.length ?? 0) > 0)

/**
 * Comisión de cada repartidor en el día (#499). La cifra la calcula el servidor; aquí solo se
 * ve y se confirma el día real del pago. El cierre resta el efectivo atribuido a su día.
 * Lo pendiente al cerrar no bloquea: se paga con la nómina.
 */
export function ComisionesRepartidores({
  fecha,
  repartidores,
  puedePagar,
  diaCerrado,
  onPagado,
  tipo = 'repartidor',
  mostrarAviso = true,
  observaciones = {},
}: {
  fecha: string
  repartidores: Repartidor[]
  /** #1264: observaciones internas de los pagos del día, lectura aparte del servidor (solo ADMIN/CONTADOR y día abierto). */
  observaciones?: ObservacionPagoCierre[]
  puedePagar: boolean
  diaCerrado: boolean
  onPagado: () => void
  /** #645: el sellador se paga con el mismo bloque; cambia solo el texto de la confirmación. */
  tipo?: 'repartidor' | 'sellador'
  /** #646: «Pagos al personal» muestra un solo aviso para todos los bloques; suelto cada bloque muestra el suyo. */
  mostrarAviso?: boolean
}) {
  const [pagando, setPagando] = useState<string | null>(null)
  const [revision, setRevision] = useState<{ r: Repartidor; medio: MedioComision; fechaInicial: string; fechaTrabajo: string; concepto: IntentoComision['concepto']; incierto: boolean; observacionInicial?: string } | null>(null)
  const [errorPago, setErrorPago] = useState<string | null>(null)
  const [vista, setVista] = useState<{ estado: 'cargando' | 'ok' | 'error'; datos: VistaDescuento | null }>({ estado: 'cargando', datos: null })
  const [medios, setMedios] = useState<Record<string, MedioComision>>({})
  const medioDe = (id: string): MedioComision => medios[id] ?? 'EFECTIVO'
  // Un mismo toque reintentado (por una falla de red) reusa la clave y no paga dos veces.
  const claves = useRef(new Map<string, IntentoComision>())
  const conceptoActual: IntentoComision['concepto'] = tipo === 'sellador' ? 'PRODUCCION' : 'REPARTO'
  const llaveDe = (id: string, trabajo = fecha, concepto = conceptoActual) => `${id}|${trabajo}|${concepto}`

  const cargarDescuento = useCallback(async (trabajadorId: string, bruto: number, metodo: MedioComision) => {
    setVista({ estado: 'cargando', datos: null })
    try {
      const res = await fetch(`/api/nomina/dia/descuento?trabajadorId=${encodeURIComponent(trabajadorId)}&bruto=${bruto}&metodo=${metodo}`)
      const cuerpo: unknown = await res.json().catch(() => null)
      if (!res.ok || !cuerpo || typeof cuerpo !== 'object' || !('descuento' in cuerpo) || typeof cuerpo.descuento !== 'number' || !('neto' in cuerpo) || typeof cuerpo.neto !== 'number') {
        setVista({ estado: 'error', datos: null }); return
      }
      // #1029 HU-06: sin el saldo de redondeo no se sabe cuánto entregar; se trata como error y no deja confirmar.
      const redondeo = vistaRedondeo('redondeo' in cuerpo ? cuerpo.redondeo : null)
      if (!redondeo) { setVista({ estado: 'error', datos: null }); return }
      setVista({ estado: 'ok', datos: { ...(cuerpo as VistaDescuento), redondeo } })
    } catch {
      setVista({ estado: 'error', datos: null })
    }
  }, [])

  const visibles = visiblesDeComision(repartidores)
  if (visibles.length === 0) {
    return <p className="text-sm text-muted-foreground" data-testid="comisiones-vacio">Sin comisión de repartidores este día.</p>
  }

  const pagar = (r: Repartidor) => {
    if (r.revisiones?.length) return
    const intento = claves.current.get(llaveDe(r.trabajadorId))
    setErrorPago(null)
    setRevision({ r: intento ? { ...r, pendiente: intento.montoEsperado } : r,
      medio: intento?.metodo ?? medioDe(r.trabajadorId), fechaInicial: intento?.fechaPagoReal ?? todayStringBogota(),
      fechaTrabajo: fecha, concepto: conceptoActual, incierto: !!intento, observacionInicial: intento?.observacion ?? '' })
    void cargarDescuento(r.trabajadorId, intento?.montoEsperado ?? r.pendiente, intento?.metodo ?? medioDe(r.trabajadorId))
  }

  const confirmarPago = async (fechaPagoReal: string, observacion = '') => {
    if (!revision || pagando) return
    const { r, medio, fechaTrabajo, concepto } = revision
    const llave = llaveDe(r.trabajadorId, fechaTrabajo, concepto)
    const intento = claves.current.get(llave) ?? { trabajadorId: r.trabajadorId, fecha: fechaTrabajo, fechaPagoReal,
      offlineId: `cp-${crypto.randomUUID()}`, montoEsperado: r.pendiente, descuentoEsperado: vista.datos?.descuento ?? 0, metodo: medio,
      concepto, saldoEsperado: vista.datos?.redondeo?.saldoAnterior ?? 0, entregadoEsperado: vista.datos?.redondeo?.entregado ?? 0,
      // #1264: la nota se teclea una vez y queda en el intento; el reintento manda la misma.
      observacion: observacion.trim() }
    claves.current.set(llave, intento)
    setRevision(actual => actual ? { ...actual, incierto: true } : null)
    setPagando(r.trabajadorId)
    setErrorPago(null)
    try {
      const res = await fetch('/api/nomina/dia/pagar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(intento),
      })
      const cuerpo: unknown = await res.json().catch(() => null)
      if (res.ok) {
        const pago = respuestaPago(cuerpo)
        if (!pago || pago.monto !== intento.montoEsperado || pago.metodo !== intento.metodo || pago.fechaPagoReal !== intento.fechaPagoReal
          || pago.entregado === null || Math.round(pago.entregado * 100) !== Math.round(intento.entregadoEsperado * 100)) {
          setErrorPago('No pudimos comprobar el resultado. Reintenta el mismo pago para consultarlo sin duplicarlo.')
          return
        }
        claves.current.delete(llave)
        setRevision(null)
        const desc = cuerpo && typeof cuerpo === 'object' && 'pago' in cuerpo && cuerpo.pago && typeof cuerpo.pago === 'object' && 'descuentoDeuda' in cuerpo.pago && typeof cuerpo.pago.descuentoDeuda === 'number' ? cuerpo.pago.descuentoDeuda : 0
        // #1029 HU-06: el mensaje dice lo entregado y qué pasa con la diferencia del redondeo, igual que la fila.
        const comoSePago = pago.metodo === 'EFECTIVO' ? 'en efectivo' : `por ${etiquetaMedio(pago.metodo)}`
        const leyenda = pago.saldoRedondeo !== null ? leyendaSaldoQueda(pago.saldoRedondeo) : null
        toast.success([
          `Pago registrado: ${formatCurrency(pago.entregado ?? pago.monto - desc)} ${comoSePago} a ${r.nombre}.`,
          desc > 0 ? `${formatCurrency(desc)} descontados de sus deudas.` : '',
          leyenda ? `${leyenda}.` : '',
        ].filter(Boolean).join(' '))
        onPagado()
      } else {
        const error = respuestaError(cuerpo)
        setErrorPago(error.mensaje ?? 'No pudimos comprobar el resultado. Reintenta el mismo pago.')
        if (res.status < 500) {
          claves.current.delete(llave)
          setRevision(actual => actual ? { ...actual, incierto: false } : null)
        }
        // Una actualización a «cerrado» desmontaría el formulario y borraría su explicación.
        // Un pendiente cambiado sí necesita refrescar sus cifras, como antes.
        if (error.codigo === 'MONTO_CAMBIO') onPagado()
        if (error.codigo === 'DESCUENTO_CAMBIO') void cargarDescuento(r.trabajadorId, intento.montoEsperado, intento.metodo)
        if (error.codigo === 'SALDO_REDONDEO_CAMBIO') {
          // Otro pago movió su saldo: no se pagó nada; se muestran las cifras nuevas y se refrescan las filas.
          setErrorPago(`El saldo de ${r.nombre} cambió mientras mirabas la pantalla (se registró otro pago). No se pagó nada.${error.entregado !== null ? ` Ahora se entregan ${formatCurrency(error.entregado)}.` : ''}`)
          void cargarDescuento(r.trabajadorId, intento.montoEsperado, intento.metodo)
          onPagado()
        }
      }
    } catch {
      setErrorPago('Sin respuesta de la conexión: no sabemos si se guardó. Reintenta el mismo pago; no se vuelve a descontar.')
    } finally {
      setPagando(null)
    }
  }

  const esSellador = tipo === 'sellador'
  return (
    <div className="space-y-2" data-testid={esSellador ? 'comisiones-selladores' : 'comisiones-repartidores'}>
      {visibles.map((r) => {
        const porConciliar = !!r.revisiones?.length
        // #1029 HU-06: lo que se entregaría hoy con el saldo de redondeo (sin deudas; la ventana muestra la cuenta exacta).
        const saldo = r.redondeo?.saldoActual ?? 0
        const previa = r.pendiente > 0 ? calcularEntregaRedondeo({ netoCentavos: Math.round(r.pendiente * 100), saldoAnteriorCentavos: Math.round(saldo * 100), metodo: medioDe(r.trabajadorId) }) : null
        const aPagar = previa ? previa.entregadoCentavos / 100 : r.pendiente
        const cuentaRedondeo = previa && (hayCentavos(saldo) || previa.entregadoCentavos !== previa.netoCentavos)
          ? `Comisión ${formatCurrency(r.pendiente)}${hayCentavos(saldo) ? ` ${saldo > 0 ? '+' : '−'} ${formatCurrency(Math.abs(saldo))} ${saldo > 0 ? 'a su favor' : 'que debe'}` : ''}${previa.redondea ? `, redondeado a ${formatCurrency(aPagar)}` : `, exacto por ${etiquetaMedio(medioDe(r.trabajadorId))}`}`
          : null
        const ultimo = r.pagado > 0 ? r.redondeo?.ultimo ?? null : null
        const entregadoDia = r.redondeo?.entregado
        return (
          <div key={r.trabajadorId} className="rounded-xl border border-slate-200 bg-white p-3" data-testid={`comision-${r.trabajadorId}`}>
            <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
              <span aria-hidden className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-base ${esSellador ? 'bg-violet-100' : 'bg-blue-100'}`}>{esSellador ? '🧴' : '🚚'}</span>
              <div className="min-w-[10rem] flex-1">
                <p className="font-bold text-slate-800">{r.nombre}</p>
                <p className="text-xs text-slate-500">
                  {esSellador ? etiquetaProduccion(r.equipo) : 'Repartidor · comisión por entregas'}
                  {' · '}{porConciliar ? 'subtotal identificado' : 'del día'} {formatCurrency(r.total)}
                </p>
              </div>
              <div className="flex w-full flex-wrap items-center gap-1 pl-12 sm:w-auto sm:flex-col sm:items-end sm:pl-0">
                {r.pagado > 0 && (
                  <span className="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-bold text-green-800" data-testid="comision-pagado">
                    Pagado {formatCurrency(r.pagado)}{entregadoDia !== undefined && Math.round(entregadoDia * 100) !== Math.round(r.pagado * 100) ? ` · entregado ${formatCurrency(entregadoDia)}` : ''}
                  </span>
                )}

                {ultimo && hayCentavos(ultimo.antes) && (
                  <span className={chipSaldo(ultimo.antes > 0)} data-testid="comision-saldo-aplicado">{conSigno(ultimo.antes)} del pago anterior</span>
                )}
                {ultimo && hayCentavos(ultimo.despues) && (
                  <span className={chipSaldo(ultimo.despues > 0)} data-testid="comision-saldo-queda">{conSigno(ultimo.despues)} para su próximo pago</span>
                )}
                {r.pendiente > 0 && !porConciliar && (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900" data-testid="comision-pendiente">
                    Pendiente {formatCurrency(r.pendiente)}
                  </span>
                )}
                {!ultimo && r.pendiente > 0 && hayCentavos(saldo) && (
                  <span className={chipSaldo(saldo > 0)} data-testid="comision-saldo">{saldo > 0 ? `+${formatCurrency(saldo)} a su favor del pago anterior` : `−${formatCurrency(-saldo)} que debe del pago anterior`}</span>
                )}
                {porConciliar && <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-800">⚠️ Por conciliar</span>}
              </div>
            </div>
            {(() => {
              // #1264: la nota de un pago del día se lee desde su fila, solo con el día abierto y con permiso de lectura.
              const nota = observaciones.find((o) => o.trabajadorId === r.trabajadorId && o.concepto === conceptoActual && o.observacion.trim().length > 0)
              if (!nota || diaCerrado) return null
              return <details className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2 text-sm" data-testid={`comision-observacion-${r.trabajadorId}`}>
                <summary className="cursor-pointer py-1 font-semibold text-blue-700">Ver observación</summary>
                <p className="mt-1 whitespace-pre-wrap break-words"><strong>Observación del pago:</strong> {nota.observacion}</p>
              </details>
            })()}
            {r.tarifas && r.fuentes && r.revisiones && <ComisionRepartidorDetalle calculo={r as ComisionRepartidor} />}
            {porConciliar && r.pendiente > 0 && (
              <p className="mt-2 text-xs text-red-800" data-testid="comision-pendiente">Pendiente identificado {formatCurrency(r.pendiente)}. Un administrador debe revisar las entregas antes de pagar.</p>
            )}
            {r.pendiente > 0 && puedePagar && !diaCerrado && !porConciliar && (
              <div className="mt-2 space-y-2" data-testid={`pago-comision-${r.trabajadorId}`}>
                <p className="text-sm font-medium text-slate-700" id={`medio-${r.trabajadorId}`}>¿Con qué le pagaste?</p>
                {/* Móvil: opciones a la vista (44 px o más). Escritorio: lista desplegable junto al botón. */}
                <div role="radiogroup" aria-labelledby={`medio-${r.trabajadorId}`} className="grid grid-cols-2 gap-2 sm:hidden">
                  {MEDIOS_COMISION.map((m) => (
                    <button
                      key={m.valor}
                      type="button"
                      role="radio"
                      aria-checked={medioDe(r.trabajadorId) === m.valor}
                      disabled={pagando === r.trabajadorId}
                      onClick={() => setMedios({ ...medios, [r.trabajadorId]: m.valor })}
                      data-testid={`comision-medio-${r.trabajadorId}-${m.valor}`}
                      className={`min-h-[44px] rounded-lg border px-3 text-sm font-medium disabled:opacity-60 ${medioDe(r.trabajadorId) === m.valor ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'bg-white hover:bg-muted/50'}`}
                    >
                      {m.etiqueta}{m.valor === 'EFECTIVO' && <span className="block text-[11px] font-normal text-slate-500">sale de la caja</span>}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={`Con qué se le paga a ${r.nombre}`}
                    className="hidden h-9 rounded-md border border-input bg-background px-2 text-sm sm:block"
                    value={medioDe(r.trabajadorId)}
                    disabled={pagando === r.trabajadorId}
                    onChange={(e) => setMedios({ ...medios, [r.trabajadorId]: e.target.value as MedioComision })}
                    data-testid={`comision-medio-select-${r.trabajadorId}`}
                  >
                    {MEDIOS_COMISION.map((m) => <option key={m.valor} value={m.valor}>{m.etiqueta}</option>)}
                  </select>
                  <Button size="sm" className="min-h-[44px] bg-green-600 hover:bg-green-700 sm:min-h-0" disabled={pagando === r.trabajadorId} onClick={() => pagar(r)} data-testid={`pagar-comision-${r.trabajadorId}`}>
                    {pagando === r.trabajadorId ? 'Pagando…' : `Pagar ${formatCurrency(aPagar)}${medioDe(r.trabajadorId) === 'EFECTIVO' ? '' : ` por ${etiquetaMedio(medioDe(r.trabajadorId))}`}`}
                  </Button>
                  {cuentaRedondeo
                    ? <span className="text-[11px] text-slate-500" data-testid={`comision-redondeo-${r.trabajadorId}`}>{cuentaRedondeo}</span>
                    : <span className="text-[11px] text-slate-500" data-testid={`comision-aviso-medio-${r.trabajadorId}`}>
                      {medioDe(r.trabajadorId) === 'EFECTIVO' ? 'Confirmarás de qué día salió el efectivo' : 'Solo el efectivo se resta de la caja del día'}
                    </span>}
                </div>
              </div>
            )}
          </div>
        )
      })}
      {mostrarAviso && visibles.some((r) => r.pendiente > 0 && !r.revisiones?.length) && (
        <p className="text-xs text-amber-800" data-testid="comisiones-aviso-pendiente">
          {avisoPendiente(diaCerrado, puedePagar)}
        </p>
      )}
      {revision && <ConfirmarPagoComision nombre={revision.r.nombre} monto={revision.r.pendiente} fechaTrabajo={revision.fechaTrabajo} porProduccion={revision.concepto === 'PRODUCCION'}
        medio={etiquetaMedio(revision.medio)} fechaInicial={revision.fechaInicial} ocupado={!!pagando}
        incierto={!pagando && revision.incierto} error={errorPago} observacionInicial={revision.observacionInicial}
        descuento={{ ...vista, onReintentar: () => void cargarDescuento(revision.r.trabajadorId, revision.r.pendiente, revision.medio) }}
        onClose={() => { setRevision(null); if (errorPago) onPagado() }} onConfirmar={confirmarPago} />}
    </div>
  )
}

/** Texto único del aviso de lo pendiente (también lo usa «Pagos al personal»). */
export function avisoPendiente(diaCerrado: boolean, puedePagar: boolean): string {
  return diaCerrado
    ? 'Lo pendiente no salió de la caja de este día: se paga con la nómina.'
    : puedePagar
      ? 'Si cierras con comisión pendiente, ese dinero no sale de la caja de hoy: se paga con la nómina.'
      : 'Un administrador debe pagar lo pendiente. Si cierras así, se paga con la nómina.'
}
