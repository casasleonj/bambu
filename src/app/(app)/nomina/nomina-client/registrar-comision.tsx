'use client'

import { useId, useState, type ComponentProps } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { FechaColombia } from '@/components/ui/fecha-colombia'
import { parseDateParam, todayStringBogota } from '@/lib/dates'
import { ComisionesRepartidores } from '../../cierre/cierre-client/comisiones-repartidores'
import { useLecturaComisiones } from './historial-datos'

type Fila = ComponentProps<typeof ComisionesRepartidores>['repartidores'][number]
const esFila = z.custom<Fila>((v) => {
  if (!v || typeof v !== 'object') return false
  const fila = v as Record<string, unknown>
  return typeof fila.trabajadorId === 'string' && typeof fila.nombre === 'string'
    && ['total', 'pagado', 'pendiente'].every((k) => typeof fila[k] === 'number' && Number.isFinite(fila[k]))
    && Array.isArray(fila.revisiones)
})
const RespuestaDia = z.object({ fecha: z.string(), diaCerrado: z.boolean(), repartidores: z.array(esFila) })
const leerDia = (raw: unknown) => RespuestaDia.parse(raw)

/** Segunda entrada al mismo pago: Nómina no genera una liquidación para registrar una comisión diaria. */
export function RegistrarComisionNomina({ onPagado }: { onPagado: () => void }) {
  const panelId = useId()
  const fechaId = useId()
  const hoy = todayStringBogota()
  const [abierto, setAbierto] = useState(false)
  const [fecha, setFecha] = useState(hoy)
  const valida = !!fecha && parseDateParam(fecha, '') === fecha && fecha <= hoy
  const lectura = useLecturaComisiones(abierto && valida ? '/api/nomina/dia?fecha=' + encodeURIComponent(fecha) : null, leerDia)

  return <Card className="border-gray-200 bg-white p-3 sm:p-4">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <h2 className="text-base font-semibold">Comisiones del día</h2>
        <p className="mt-1 text-sm text-slate-600">Registra una comisión de reparto desde Nómina. Es el mismo pago de Caja, no otra liquidación.</p>
      </div>
      <Button type="button" className="min-h-11 w-full sm:w-auto" aria-expanded={abierto} aria-controls={panelId}
        onClick={() => setAbierto((prev) => !prev)}>{abierto ? 'Ocultar registro' : 'Registrar comisión'}</Button>
    </div>
    <div id={panelId} hidden={!abierto} className="mt-3 border-t pt-3">
      {abierto && <>
        <div className="mb-3 grid items-end gap-2 sm:grid-cols-[minmax(12rem,16rem)_1fr]">
          <div className="min-w-0">
            <label className="mb-1 block text-sm font-semibold" htmlFor={fechaId}>Día trabajado</label>
            <FechaColombia id={fechaId} value={fecha} onChange={setFecha} max={hoy} required />
          </div>
          <p className="text-xs text-slate-600">La fecha en que entregaste el dinero se confirma en el mismo modal de Caja. Fechas de Bogotá.</p>
        </div>
        {!valida && <p className="text-sm text-amber-800" role="status">Selecciona un día trabajado válido que no sea futuro.</p>}
        {valida && lectura.estado === 'carga' && <p className="text-sm text-slate-600" role="status">Cargando comisiones del día…</p>}
        {valida && lectura.estado === 'error' && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <p>{lectura.mensaje}</p><Button type="button" variant="outline" className="mt-2 min-h-11" onClick={lectura.reintentar}>Volver a consultar</Button>
        </div>}
        {valida && lectura.estado === 'datos' && (lectura.datos.fecha !== fecha
          ? <p role="alert" className="text-sm text-red-800">La consulta no corresponde al día elegido. Vuelve a abrir el registro.</p>
          : <>
            {lectura.datos.diaCerrado && <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Ese día de trabajo está cerrado. Esta vista solo permite consultarlo; no permite registrar ninguna comisión de ese día.
            </p>}
            <ComisionesRepartidores key={fecha} fecha={fecha} repartidores={lectura.datos.repartidores}
              puedePagar={!lectura.datos.diaCerrado} diaCerrado={lectura.datos.diaCerrado}
              onPagado={() => { lectura.reintentar(); onPagado() }} />
          </>)}
      </>}
    </div>
  </Card>
}
