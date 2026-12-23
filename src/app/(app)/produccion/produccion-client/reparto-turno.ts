// Refs #630 — línea del historial de Producción para «el sellador reparte» con monto por paca (solo informativa).
import { repartoInformativoDeTurno } from '@/lib/equipo-produccion'
import { formatCurrency } from '@/lib/utils'
import type { ProduccionRegistro } from './types'

/** «🔵 Reparto: Ana $36.000 · Luis lo decide Pedro · Pedro $144.000», o null si no hay montos (como hoy). */
export function textoRepartoTurno(r: Pick<ProduccionRegistro, 'formaPago' | 'items' | 'participantes' | 'comSellTotal' | 'trabajador'>): string | null {
  const info = repartoInformativoDeTurno({
    formaPago: r.formaPago,
    items: r.items,
    participantes: (r.participantes ?? []).map((p) => ({
      trabajadorId: p.trabajadorId, empaco: p.empaco, entubo: p.entubo, trabajador: p.trabajador,
      montoPacaAgua: p.montoPacaAgua, extraPacaAgua: p.extraPacaAgua,
      // Registros guardados sin hielo aparte: el hielo usa lo del agua (así se guardan desde la pantalla).
      montoPacaHielo: p.montoPacaHielo ?? p.montoPacaAgua, extraPacaHielo: p.extraPacaHielo ?? p.extraPacaAgua,
    })),
  })
  if (!info || r.comSellTotal == null) return null
  const sellador = r.trabajador.nombre
  const queda = Math.max(0, Math.round(Number(r.comSellTotal) * 100) - info.sumaCentavos) / 100
  const partes = info.partes.map((p) => `${p.nombre} ${p.centavos === null ? `lo decide ${sellador}` : formatCurrency(p.centavos / 100)}`)
  return `🔵 Reparto: ${[...partes, `${sellador} ${formatCurrency(queda)}`].join(' · ')}`
}
