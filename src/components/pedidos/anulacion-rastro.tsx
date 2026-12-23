'use client'

import { useEffect, useState } from 'react'
import { formatCurrency } from '@/lib/utils'
import { diaCorto } from '@/components/pedidos/anular-pedido-dialog'

interface Rastro {
  decision: 'CONSERVA' | 'NO_CORRESPONDE'
  motivo: string
  fecha: string
  por: string | null
  diasCerrados: string[]
  comision: Array<{ nombre: string; dia: string; comision: number; sobrepago: number }>
  porRevisar: Array<{ nombre: string; monto: number; estado: 'PENDIENTE' | 'PERDONADA' | 'PASADA_A_DEUDA' | string }>
}

const ESTADO: Record<string, string> = { PENDIENTE: 'por revisar en Nómina', PERDONADA: 'perdonada', PASADA_A_DEUDA: 'pasada a deuda' }

/** #1029 HU-05: en el detalle de un pedido anulado con revisión, quién lo anuló, por qué y qué pasó con la comisión. */
export function AnulacionRastro({ pedidoId }: { pedidoId: string }) {
  const [rastro, setRastro] = useState<Rastro | null>(null)
  useEffect(() => {
    let vigente = true
    fetch(`/api/pedidos/${pedidoId}/anulacion`, { credentials: 'include', signal: AbortSignal.timeout(15_000) })
      .then(r => r.ok ? r.json() : null)
      .then((c: { data?: { anulacion?: Rastro | null }; anulacion?: Rastro | null } | null) => {
        if (vigente) setRastro(c?.data?.anulacion ?? c?.anulacion ?? null)
      })
      .catch(() => { /* sin rastro: se muestra solo «Pedido anulado.» */ })
    return () => { vigente = false }
  }, [pedidoId])
  if (!rastro) return null
  return (
    <div className="mt-3 space-y-1 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm" data-testid="anulacion-rastro">
      <p><strong>Anulado</strong> el {diaCorto(rastro.fecha)}{rastro.por ? ` por ${rastro.por}` : ''} · Motivo: {rastro.motivo}</p>
      {rastro.comision.map(f => {
        const pr = rastro.porRevisar.find(p => p.nombre === f.nombre)
        return (
          <p key={`${f.nombre}-${f.dia}`}>
            Comisión de {f.nombre} ({formatCurrency(f.comision)}): <strong>{rastro.decision === 'CONSERVA' ? 'le corresponde' : 'no le corresponde'}</strong>
            {rastro.decision === 'NO_CORRESPONDE' && pr ? ` · ${formatCurrency(pr.monto)} ${ESTADO[pr.estado] ?? pr.estado}` : ''}
          </p>
        )
      })}
      {rastro.diasCerrados.length > 0 && (
        <p className="text-gray-600">Entregado el {rastro.diasCerrados.map(diaCorto).join(' y el ')}, día ya cerrado: ese cierre no cambió.</p>
      )}
    </div>
  )
}
