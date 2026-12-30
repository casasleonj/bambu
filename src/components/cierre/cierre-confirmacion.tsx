'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Modal } from '@/components/modal'
import { Button } from '@/components/ui/button'
import { AyudaTermino } from '@/components/ui/ayuda-termino'
import { formatCurrency } from '@/lib/utils'

/** #601: lo que se confirma es el conteo del efectivo contra el efectivo que debe haber. */
export interface ResumenConfirmacionCierre {
  fecha: string; debeHaber: number; contado: number; diferencia: number;
  /** #631: lo cobrado (efectivo y digital) y lo fiado del día, para que quien cierra los vea antes de confirmar. */
  cobrado?: { efectivo: number; digital: number }
  fiado?: { total: number; pedidos: number }
  /** #885: «Entregado hoy», para ver las tres cifras antes de confirmar. */
  entregado?: number
  /** #1029 HU-03-B: inventario final que se guarda; `marca` = no cuadra y queda para revisar. */
  inventario?: { nombre: string; valor: number; calculado: boolean; marca?: string; sinFaltanteComprobado?: true }[]
}

export function CierreConfirmacion({ resumen, onResolver }: {
  resumen: ResumenConfirmacionCierre; onResolver: (confirmado: boolean) => void;
}) {
  const [revisado, setRevisado] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    return () => { opener?.focus() }
  }, [])
  // Fuera de `space-y`: sus márgenes recortaban 24px del backdrop fijo.
  const portalRoot = typeof document === 'undefined' ? null : document.body
  if (!portalRoot) return null
  const fecha = new Date(`${resumen.fecha}T12:00:00-05:00`).toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Bogota' })
  const { diferencia } = resumen
  const textoDiferencia = diferencia === 0 ? 'Cuadra' : diferencia > 0 ? `Sobra ${formatCurrency(diferencia)}` : `Falta ${formatCurrency(Math.abs(diferencia))}`
  return createPortal(
    <Modal open onClose={() => onResolver(false)} title="Confirmar cierre del día"
      overlayClassName="fixed inset-0 z-[80] flex items-start md:items-center justify-center overflow-y-auto bg-black/50 p-4"
      className="bg-white rounded-2xl p-6 w-full max-w-[470px] max-h-[90vh] overflow-y-auto mx-auto mt-10 md:mt-0 shadow-2xl">
      <div ref={bodyRef} onKeyDown={event => {
        if (event.key !== 'Tab') return
        const elements = bodyRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')
        if (!elements?.length) return
        event.stopPropagation()
        if (event.shiftKey && document.activeElement === elements[0]) { event.preventDefault(); elements[elements.length - 1].focus() }
        else if (!event.shiftKey && document.activeElement === elements[elements.length - 1]) { event.preventDefault(); elements[0].focus() }
      }}>
        <h2 className="text-xl font-bold text-slate-800">Confirmar cierre del día</h2>
        <p className="mt-1 text-sm text-slate-500">{fecha}</p>
        <dl className="mt-5 divide-y divide-slate-100 text-sm">
          {[
            ['Efectivo que debe haber', formatCurrency(resumen.debeHaber)],
            ['Efectivo contado', formatCurrency(resumen.contado)],
            ['Diferencia', textoDiferencia],
          ].map(([label, value]) => <div key={label} className={`flex justify-between gap-4 py-3 ${label === 'Diferencia' ? 'font-bold text-blue-900' : ''}`}>
            <dt className="text-slate-500">{label}{label === 'Efectivo que debe haber' && <AyudaTermino texto="Solo billetes y monedas: la base con que empezó el día + lo cobrado en efectivo − gastos y comisiones pagadas. No incluye Nequi, transferencias ni lo fiado." />}</dt><dd className="font-semibold tabular-nums whitespace-nowrap">{value}</dd>
          </div>)}
        </dl>
        {(resumen.cobrado || resumen.fiado || resumen.entregado !== undefined) && (
          <p data-testid="cierre-confirmacion-cobrado" className="mt-3 rounded-lg bg-blue-50 p-3 text-xs leading-relaxed text-blue-900">
            {resumen.entregado !== undefined && <span data-testid="cierre-confirmacion-entregado">Entregado hoy: <b>{formatCurrency(resumen.entregado)}</b>. </span>}
            {resumen.cobrado && <>Cobrado hoy: <b>{formatCurrency(resumen.cobrado.efectivo + resumen.cobrado.digital)}</b> (efectivo {formatCurrency(resumen.cobrado.efectivo)}{resumen.cobrado.digital !== 0 ? <> · digital {formatCurrency(resumen.cobrado.digital)}</> : null}). </>}
            {resumen.fiado && (resumen.fiado.pedidos > 0
              ? <>Al cerrar, pasan a Fiados: <b>{formatCurrency(resumen.fiado.total)}</b> en {resumen.fiado.pedidos} pedido{resumen.fiado.pedidos === 1 ? '' : 's'}.</>
              : <>Al cerrar, ningún pedido pasa a Fiados.</>)}
          </p>
        )}
        {resumen.inventario && resumen.inventario.length > 0 && (
          <div className="mt-3" data-testid="cierre-confirmacion-inventario">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Inventario final que se guarda</p>
            {resumen.inventario.map((l) => (
              <div key={l.nombre}>
                <div className="flex justify-between gap-4 py-1.5 text-sm">
                  <span className="text-slate-500">{l.nombre}</span>
                  <span className="font-semibold tabular-nums">{l.valor}{l.calculado && <span className="ml-2 rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700">Calculado</span>}</span>
                </div>
                {l.marca && <p className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900">{l.sinFaltanteComprobado ? <>{l.nombre}: {l.marca}. No confirma un faltante físico.</> : <>{l.nombre} no cuadra: {l.marca}.</>} Queda en «Casos por revisar» con tu explicación.</p>}
              </div>
            ))}
          </div>
        )}
        <p className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-relaxed text-slate-500">Después de cerrar no podrás cambiar pedidos, gastos ni el conteo de este día. El cierre se registra una sola vez.</p>
        <label className="mt-5 flex items-start gap-3 text-sm leading-relaxed text-slate-600">
          <input type="checkbox" checked={revisado} onChange={e => setRevisado(e.target.checked)} className="mt-1 accent-blue-600" />
          Revisé la fecha, los importes y el conteo del efectivo.
        </label>
        <div className="mt-5 grid grid-cols-2 gap-3 border-t pt-4">
          <Button variant="outline" onClick={() => onResolver(false)}>Volver a revisar</Button>
          <Button disabled={!revisado} onClick={() => { if (revisado) onResolver(true) }}>{resumen.inventario?.some((l) => l.marca) ? 'Sí, cerrar y marcar' : 'Confirmar cierre'}</Button>
        </div>
      </div>
    </Modal>, portalRoot,
  )
}

/** Congela el resumen revisado: un poll no cambia los valores del diálogo abierto. */
export function useConfirmacionCierre() {
  const [pending, setPending] = useState<{ resumen: ResumenConfirmacionCierre; resolve: (value: boolean) => void } | null>(null)
  const resolverRef = useRef<((value: boolean) => void) | null>(null)
  const confirm = useCallback((resumen: ResumenConfirmacionCierre) => new Promise<boolean>(resolve => {
    resolverRef.current = resolve
    setPending({ resumen, resolve })
  }), [])
  useEffect(() => () => { resolverRef.current?.(false); resolverRef.current = null }, [])
  const resolver = (value: boolean) => { pending?.resolve(value); resolverRef.current = null; setPending(null) }
  return { confirm, modal: pending ? <CierreConfirmacion resumen={pending.resumen} onResolver={resolver} /> : null }
}
