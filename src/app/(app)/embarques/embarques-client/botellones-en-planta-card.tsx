'use client'

import { useEffect, useState } from 'react'
import type { BotellonEnPlanta } from '@/app/api/botellones/en-planta/route'

const TZ = 'America/Bogota'
const diaBogota = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
const horaBogota = new Intl.DateTimeFormat('es-CO', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false })
const DIAS_DEMORADO = 3

function diaNumero(fecha: Date): number {
  return Date.parse(`${diaBogota.format(fecha)}T00:00:00Z`) / 86_400_000
}

/** Cuándo se recogió, en días del calendario de Bogotá; demorado si lleva más de 3 días en la planta. */
export function describirRecogida(recogidoAt: string, ahora: Date = new Date()): { texto: string; demorado: boolean } {
  const recogido = new Date(recogidoAt)
  const dias = Math.round(diaNumero(ahora) - diaNumero(recogido))
  const hora = horaBogota.format(recogido)
  if (dias <= 0) return { texto: `hoy ${hora}`, demorado: false }
  if (dias === 1) return { texto: `ayer ${hora}`, demorado: false }
  return { texto: `hace ${dias} días`, demorado: dias > DIAS_DEMORADO }
}

type Estado = { tipo: 'cargando' } | { tipo: 'error' } | { tipo: 'listo'; botellones: BotellonEnPlanta[] }

/**
 * #353: botellones de clientes recogidos vacíos que siguen en la planta. Cada uno sale de la lista al entregarse su
 * pedido, que devuelve el mismo botellón lleno al cliente.
 */
export function BotellonesEnPlantaCard() {
  const [estado, setEstado] = useState<Estado>({ tipo: 'cargando' })

  useEffect(() => {
    let vigente = true
    fetch('/api/botellones/en-planta', { credentials: 'include' })
      .then(async (res) => {
        const data = (await res.json()) as { success?: boolean; botellones?: BotellonEnPlanta[] }
        if (!vigente) return
        if (!res.ok || !data.success || !Array.isArray(data.botellones)) { setEstado({ tipo: 'error' }); return }
        setEstado({ tipo: 'listo', botellones: data.botellones })
      })
      .catch(() => { if (vigente) setEstado({ tipo: 'error' }) })
    return () => { vigente = false }
  }, [])

  if (estado.tipo === 'cargando') {
    return (
      <div className="bg-white rounded-xl shadow p-4 mb-4 space-y-2" data-testid="botellones-planta-cargando" aria-busy="true">
        <div className="h-3.5 w-2/5 rounded bg-gray-200 animate-pulse" />
        <div className="h-11 rounded-lg bg-gray-100 animate-pulse" />
        <div className="h-11 rounded-lg bg-gray-100 animate-pulse" />
      </div>
    )
  }

  if (estado.tipo === 'error') {
    return (
      <div className="bg-white rounded-xl shadow p-4 mb-4" data-testid="botellones-planta">
        <p className="text-sm text-red-700">No se pudo cargar la lista de botellones en la planta.</p>
      </div>
    )
  }

  const { botellones } = estado
  const total = botellones.reduce((s, b) => s + b.cantidad, 0)
  const clientes = new Set(botellones.map((b) => b.cliente)).size
  const ahora = new Date()

  return (
    <div className="bg-white rounded-xl shadow p-4 mb-4" data-testid="botellones-planta">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
        <h3 className="text-sm font-semibold text-gray-800">
          {total === 0
            ? 'Botellones de clientes en la planta'
            : `${total} ${total === 1 ? 'botellón' : 'botellones'} de ${clientes} ${clientes === 1 ? 'cliente' : 'clientes'}`}
        </h3>
        <span className="text-xs text-gray-600">Salen al entregar su pedido</span>
      </div>
      {botellones.length === 0 ? (
        <p className="text-sm text-gray-600">No hay botellones de clientes en la planta.</p>
      ) : (
        <>
          <ul className="space-y-1.5">
            {botellones.map((b) => {
              const { texto, demorado } = describirRecogida(b.recogidoAt, ahora)
              return (
                <li
                  key={b.pedidoId}
                  data-testid={`botellon-planta-${b.pedidoId}`}
                  className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 ${demorado ? 'border-amber-200 bg-amber-50' : 'border-gray-200'}`}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-800 truncate">{b.cliente}</p>
                    <p className={`text-xs ${demorado ? 'text-amber-800' : 'text-gray-600'}`}>
                      Pedido {b.numero} · recogido {texto}{b.recogidoPor ? ` por ${b.recogidoPor}` : ''}
                    </p>
                  </div>
                  <span className="text-base font-bold text-gray-800">{b.cantidad}</span>
                </li>
              )
            })}
          </ul>
          <p className="mt-2 text-xs text-gray-600">En amarillo, los que llevan más de 3 días en la planta.</p>
        </>
      )}
    </div>
  )
}
