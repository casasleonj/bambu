'use client'

import { useEffect, useState } from 'react'
import { MoneyDisplay } from '@/components/money-display'

type Factura = { id: string; numero: string }
type Item = { id: string; createdAt: string; monto: string; pendienteRevisionR1: string; pendienteRevisionR2: string; facturaOrigen: Factura; facturaDestino: Factura;
  caso: { id: string; estado: string; trabajador: { nombre: string; activo: boolean } | null };
  soportes: { id: string; tipo: string; referencia: string }[] }
const estados: Record<string, string> = { ABIERTA: 'En revisión', EN_INVESTIGACION: 'En investigación', CERRADA: 'Cerrado', RESUELTA_CON_CARGO: 'Resuelto con cargo', RESUELTA_SIN_CARGO: 'Resuelto sin cargo' }
const soportes: Record<string, string> = { RECIBO_R1: 'Recibo histórico', CAJA_R1: 'Revisión de caja', INTENCION_R2: 'Segundo pago' }

async function leer(siguiente?: string) {
  const r = await fetch('/api/cartera/conciliaciones/historial' + (siguiente ? '?cursor=' + encodeURIComponent(siguiente) : ''), { cache: 'no-store', signal: AbortSignal.timeout(15000) })
  if (!r.ok) throw new Error()
  return await r.json() as { items: Item[]; siguiente: string | null }
}

export function ConciliacionesLista({ userRole, onOpenFactura }: { userRole?: string | null; onOpenFactura?: (id: string) => void }) {
  const [items, setItems] = useState<Item[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const cargar = async (siguiente?: string) => {
    setLoading(true); setError(false)
    try {
      const d = await leer(siguiente)
      setItems(prev => siguiente ? [...prev, ...d.items.filter(x => !prev.some(p => p.id === x.id))] : d.items)
      setCursor(d.siguiente)
    } catch { setError(true) } finally { setLoading(false) }
  }
  useEffect(() => {
    let vivo = true
    leer().then(d => { if (vivo) { setItems(d.items); setCursor(d.siguiente) } })
      .catch(() => { if (vivo) setError(true) }).finally(() => { if (vivo) setLoading(false) })
    return () => { vivo = false }
  }, [])
  return <section className="space-y-3" aria-label="Conciliaciones registradas">
    <h3 className="font-semibold">Conciliaciones registradas</h3>
    <p className="text-sm text-gray-600">Consulta los pagos corregidos y el estado de sus casos. Un caso en revisión no es un cargo.</p>
    {error && <p role="alert" className="text-sm text-amber-900">No pudimos consultar las conciliaciones. <button type="button" className="min-h-11 underline" onClick={() => cargar()}>Reintentar</button></p>}
    {loading && <p role="status" className="text-sm">Consultando…</p>}
    {!loading && !error && items.length === 0 && <p className="text-sm text-gray-600">Aún no hay conciliaciones registradas.</p>}
    {items.map(x => <article key={x.id} className="space-y-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2"><strong><MoneyDisplay value={Number(x.monto)} userRole={userRole} /></strong><span>{estados[x.caso.estado] ?? 'Consultar estado del caso'}</span></div>
      <p>{new Date(x.createdAt).toLocaleString('es-CO', { timeZone: 'America/Bogota' })}</p>
      <div className="flex flex-wrap gap-2">{[x.facturaOrigen,x.facturaDestino].map(f => <button key={f.id} type="button" className="min-h-11 text-blue-700 underline" onClick={() => onOpenFactura?.(f.id)}>Factura {f.numero}</button>)}</div>
      <p>Receptor histórico: {x.caso.trabajador?.nombre ?? 'Sin identificar'}{x.caso.trabajador?.activo === false && ' · Inactivo'}</p>
      {(Number(x.pendienteRevisionR1) > 0 || Number(x.pendienteRevisionR2) > 0) && <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
        <b>Porción pendiente de revisión</b>
        {Number(x.pendienteRevisionR1) > 0 && <p>Pago histórico (R1): <MoneyDisplay value={Number(x.pendienteRevisionR1)} userRole={userRole} /></p>}
        {Number(x.pendienteRevisionR2) > 0 && <p>Pago registrado (R2): <MoneyDisplay value={Number(x.pendienteRevisionR2)} userRole={userRole} /></p>}
        <p>No se reconoció ni se trasladó este valor automáticamente.</p>
      </div>}
      <p className="text-sm text-gray-600">Faltante histórico. Su revisión y autorización son independientes de esta conciliación; aquí no se crea ni se aplica un cargo.</p>
      <details><summary className="min-h-11 cursor-pointer py-3">Soportes privados ({x.soportes.length})</summary>
        {x.soportes.map(s => <a key={s.id} href={'/api/cartera/conciliaciones/soportes/' + encodeURIComponent(s.id)} className="block min-h-11 break-words py-2 text-blue-700 underline" download>{soportes[s.tipo] ?? 'Soporte'} · {s.referencia}</a>)}
      </details>
    </article>)}
    {cursor && <button type="button" disabled={loading} className="min-h-11 rounded-lg border px-4 text-sm" onClick={() => cargar(cursor)}>Cargar más</button>}
  </section>
}
