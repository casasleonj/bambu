import Link from 'next/link'
import { etiquetaViajeJornada } from '@/lib/embarque-jornada'
import { derivarEstadoUI, derivarSiguientePaso, stepParaAccion, toUIEstadoInput } from '@/lib/embarque-ui-estado'
import type { Embarque } from '../types'
import { ResumenCargaFisica } from '../resumen-carga-fisica'
import { ResumenComercial } from './resumen-comercial'
import { derivarActividad } from './activity'
import { formatMontoConciliacion } from '@/lib/embarque-caja-diferencia'

/**
 * Tarjeta del Command Center (Fase 3).
 *
 * Evolución de `embarque-card.tsx`: además del badge de fase + capacidad,
 * muestra la fila de actividad (`_count` del ledger nuevo) y un CTA con el
 * siguiente paso derivado (`derivarSiguientePaso`). El CTA navega al detalle,
 * donde la acción real se ejecuta (Fases 4/5). Nada acá persiste estado.
 */
export function CommandCard({ embarque }: { embarque: Embarque }) {
  const cap = embarque.capacidadInfo
  const uiInput = toUIEstadoInput(embarque)
  const uiEstado = derivarEstadoUI(uiInput)
  const siguiente = derivarSiguientePaso(uiInput)
  const actividad = derivarActividad(embarque)

  // Preparation Flow (Fase 4): la tarjeta enlaza directo a ejecutar el
  // siguiente paso (`?step=`) durante preparación. En ruta la tarjeta
  // abre el detalle para gestionar pedidos/recargas; cerrar es una acción explícita.
  const step = siguiente.accion === 'CERRAR' ? null : stepParaAccion(siguiente.accion)
  const href = step ? `/embarques/${embarque.id}?step=${step}` : `/embarques/${embarque.id}`

  return (
    <Link
      href={href}
      className="block bg-white p-4 rounded-xl shadow hover:shadow-md transition border"
      data-testid="embarque-card"
    >
      <div className="flex justify-between items-start mb-2 min-w-0 gap-2">
        <div className="min-w-0">
          <p className="text-lg font-bold text-gray-800">
            {embarque.trabajador.nombre}
          </p>
          <p className="text-sm text-gray-600">
            {etiquetaViajeJornada(embarque)}
          </p>
          {embarque.ruta && <p className="text-xs text-blue-600 font-medium truncate">{embarque.ruta.nombre}</p>}
        </div>
        <span className={`shrink-0 px-2 py-1 rounded-full text-xs font-medium ${uiEstado.badgeClass}`}>
          {uiEstado.label}
        </span>
      </div>

      {cap && (
        <div className={`flex items-center gap-2 px-3 py-2 rounded-lg border mb-2 ${cap.color}`}>
          <span className="text-lg">{cap.icon}</span>
          <div>
            <p className="text-sm font-medium">{cap.label}</p>
            <p className="text-xs">{cap.total} u. · {cap.pesoKg.toFixed(1)}kg / {cap.capacidadKg}kg</p>
          </div>
        </div>
      )}

      <div className="text-sm text-gray-600">
        <span>{embarque._count?.pedidos ?? embarque.pedidos?.length ?? 0} pedidos vinculados</span>
      </div>
      {embarque.resumenFisico !== undefined && <div className="mt-2"><ResumenCargaFisica resumen={embarque.resumenFisico} compacto /></div>}

      {embarque.resumenFisico?.comercial && <ResumenComercial resumen={embarque.resumenFisico.comercial}/>}

      {actividad.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mt-2" data-testid="command-card-actividad">
          {actividad.map((a) => (
            <span
              key={a.label}
              className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full ${
                a.alerta ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'
              }`}
            >
              {a.alerta && <span aria-hidden="true">⚠️</span>}
              {a.monto === undefined ? `${a.count} ${a.label}` : `${a.label}: ${formatMontoConciliacion(a.monto)}`}
            </span>
          ))}
        </div>
      )}

      {siguiente.label && (
        <div
          data-testid="command-card-cta"
          className="mt-3 flex items-center gap-1.5 text-sm font-medium text-blue-700"
        >
          <span aria-hidden="true">➜</span>
          <span>{siguiente.accion === 'CERRAR' ? 'Ver y gestionar embarque' : siguiente.label}</span>
        </div>
      )}
      <p className="mt-2 text-xs text-gray-500">ID #{embarque.numero}{embarque.jornadaDespacho && ` · ${embarque.jornadaDespacho.slice(0, 10)}`}</p>
    </Link>
  )
}
