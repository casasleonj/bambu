'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { FormularioProduccion, TURNOS_PRODUCCION } from '@/components/produccion/formulario-produccion'
import { todayStringBogota } from '@/lib/dates'
import { DIAS_MAX_PRODUCCION_ATRASADA, motivoFechaProduccionInvalida } from '@/lib/produccion-fecha'
import type { CierreData } from './types'

const etiquetaTurno = (t: string) => TURNOS_PRODUCCION.find((x) => x.valor === t)?.etiqueta ?? t

interface Props {
  fecha: string
  diaCerrado: boolean
  producciones: NonNullable<CierreData['producciones']>
  /** Stock esperado del día SIN la producción que se va a registrar: inicial + producido − vendido − pérdidas. */
  esperadoPrevio: { agua: number; hielo: number; botellon: number }
  botellonesVendidos: number
  sinProduccion: boolean
  onSinProduccionChange: (v: boolean) => void
  onGuardada: () => void
}

/**
 * Producción dentro del cierre (#645, 2c-2): lo que se registra aquí es el MISMO registro de la sección Producción.
 * #630 F4A: el formulario es el compartido (`FormularioProduccion`), el mismo de la sección Producción.
 * La fecha es la del cierre (cierre atrasado): hoy y hasta 30 días atrás, solo días sin cerrar.
 */
export function ProduccionDelCierre({ fecha, diaCerrado, producciones, esperadoPrevio, botellonesVendidos, sinProduccion, onSinProduccionChange, onGuardada }: Props) {
  const [abierto, setAbierto] = useState(false)

  const hoy = todayStringBogota()
  const motivoFecha = motivoFechaProduccionInvalida(fecha, hoy)
  const hayProducciones = producciones.length > 0
  const mostrarForm = !diaCerrado && !motivoFecha && !sinProduccion && (!hayProducciones || abierto)

  return (
    <div className="space-y-3" data-testid="produccion-del-cierre">
      {hayProducciones && (
        <div className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-900" data-testid="producciones-del-dia">
          <p className="font-semibold">✔ Producciones del día</p>
          <ul className="mt-1">
            {producciones.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-3 border-b border-green-100 py-1.5 last:border-0">
                <span>{p.trabajador} · {etiquetaTurno(p.turno)} · {p.prodAgua} agua, {p.prodHielo} hielo{p.botellonesLlenados > 0 ? `, ${p.botellonesLlenados} botellones` : ''}</span>
                <Link href="/produccion" className="font-semibold underline">Ver y corregir</Link>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs">Es el mismo registro que ves en la sección Producción.</p>
        </div>
      )}

      {diaCerrado && !hayProducciones && <p className="text-sm text-muted-foreground">Este día está cerrado.</p>}

      {!diaCerrado && motivoFecha && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800" data-testid="produccion-fecha-invalida">
          {motivoFecha === 'FECHA_FUTURA'
            ? 'Ese día aún no llega: no se puede registrar producción.'
            : `Solo se registra producción de hoy y de los ${DIAS_MAX_PRODUCCION_ATRASADA} días anteriores. Para fechas más antiguas, el registro requiere regularización.`}
        </p>
      )}

      {!diaCerrado && !motivoFecha && !hayProducciones && (
        <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <input type="checkbox" className="mt-1" checked={sinProduccion} onChange={(e) => onSinProduccionChange(e.target.checked)} data-testid="sin-produccion" />
          <span><b>Ese día no se produjo</b> (domingo, festivo o día sin trabajo). Se puede cerrar sin producción: no hay comisión del sellador y el stock inicial pasa igual al día siguiente.</span>
        </label>
      )}

      {!diaCerrado && !motivoFecha && hayProducciones && !abierto && (
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setAbierto(true)} data-testid="agregar-produccion">+ Agregar otra producción</Button>
      )}

      {mostrarForm && (
        <FormularioProduccion
          fecha={fecha}
          esperadoPrevio={esperadoPrevio}
          botellonesVendidos={botellonesVendidos}
          onCancelar={hayProducciones ? () => setAbierto(false) : undefined}
          onGuardada={() => { setAbierto(false); onGuardada() }}
        />
      )}
    </div>
  )
}
