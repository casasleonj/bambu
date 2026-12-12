'use client'

import Link from 'next/link'
import { todayStringBogota } from '@/lib/dates'
import { DIAS_MAX_PRODUCCION_ATRASADA, motivoFechaProduccionInvalida } from '@/lib/produccion-fecha'

interface Props {
  fecha: string
  diaCerrado: boolean
  hayProduccion: boolean
  sinProduccion: boolean
  onSinProduccionChange: (v: boolean) => void
}

/** Enlace a Producción con la fecha del cierre (cierre atrasado incluido). */
export const hrefProduccionDelDia = (fecha: string) => `/produccion?fecha=${encodeURIComponent(fecha)}`

/**
 * Producción en el Inventario del cierre. Decisión del PO (2026-12-12, #1207): el cierre muestra solo los totales; las
 * producciones se registran y corrigen en Producción. Aquí queda la casilla «Ese día no se produjo» (igual que antes,
 * #1029) y un enlace a Producción con la fecha del cierre. Se quitaron la lista «Producciones del día», «Ver y corregir»
 * y «+ Agregar otra producción» (#645), porque repetían Producción.
 */
export function ProduccionDelCierre({ fecha, diaCerrado, hayProduccion, sinProduccion, onSinProduccionChange }: Props) {
  if (diaCerrado || hayProduccion) return null
  const motivoFecha = motivoFechaProduccionInvalida(fecha, todayStringBogota())

  if (motivoFecha) {
    return (
      <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800" data-testid="produccion-fecha-invalida">
        {motivoFecha === 'FECHA_FUTURA'
          ? 'Ese día aún no llega: no se puede registrar producción.'
          : `Solo se registra producción de hoy y de los ${DIAS_MAX_PRODUCCION_ATRASADA} días anteriores. Para fechas más antiguas, el registro requiere regularización.`}
      </p>
    )
  }

  return (
    <div className="space-y-3" data-testid="produccion-del-cierre">
      <label className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={sinProduccion} onChange={(e) => onSinProduccionChange(e.target.checked)} data-testid="sin-produccion" />
        <span><b>Ese día no se produjo</b> (domingo, festivo o día sin trabajo). Se puede cerrar sin producción: el conteo final que escribas arriba queda como conteo oficial y no hay comisión del sellador.</span>
      </label>
      {!sinProduccion && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted-foreground">Si sí hubo producción, regístrala en Producción con la fecha de este cierre.</p>
          <Link
            href={hrefProduccionDelDia(fecha)}
            className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-input bg-background px-4 text-sm font-semibold hover:bg-accent"
            data-testid="registrar-produccion-en-produccion"
          >
            Registrar la producción en Producción
          </Link>
        </div>
      )}
    </div>
  )
}
