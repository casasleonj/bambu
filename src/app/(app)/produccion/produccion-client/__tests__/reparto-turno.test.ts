// @tests Refs #630 — línea «🔵 Reparto» del historial de Producción (solo informativa).
import { describe, it, expect } from 'vitest'
import { textoRepartoTurno } from '../reparto-turno'

const base = {
  formaPago: 'SELLADOR' as string | null,
  comSellTotal: '166850.00',
  trabajador: { id: 'jose', nombre: 'Jose' },
  items: [
    { producto: 'PACA_AGUA', producido: 460 }, { producto: 'PACA_HIELO', producido: 10 }, { producto: 'BOTELLON', producido: 0 },
  ],
}
const ayu = (id: string, nombre: string, monto: string, entubo = false) => ({ trabajadorId: id, empaco: !entubo, entubo, montoPacaAgua: monto, extraPacaAgua: '0', montoPacaHielo: monto, extraPacaHielo: '0', comision: '0', trabajador: { nombre } })

describe('textoRepartoTurno', () => {
  it('con montos: cada ayudante y lo que queda al sellador', () => {
    const t = textoRepartoTurno({ ...base, participantes: [ayu('j', 'Jhonatan', '90'), ayu('s', 'Sergio', '90'), ayu('m', 'Moisés', '60', true)] } as never)
    expect(t).toMatch(/^🔵 Reparto: Jhonatan \$\s?42\.300 · Sergio \$\s?42\.300 · Moisés \$\s?28\.200 · Jose \$\s?54\.050$/)
  })
  it('sin montos, en «la oficina paga» o sin ayudantes: nada (como hoy)', () => {
    expect(textoRepartoTurno({ ...base, participantes: [ayu('j', 'Jhonatan', '0')] } as never)).toBeNull()
    expect(textoRepartoTurno({ ...base, formaPago: 'OFICINA', participantes: [ayu('j', 'Jhonatan', '90')] } as never)).toBeNull()
    expect(textoRepartoTurno({ ...base, participantes: [] } as never)).toBeNull()
  })
  it('un ayudante sin monto: lo decide el sellador', () => {
    expect(textoRepartoTurno({ ...base, participantes: [ayu('j', 'Jhonatan', '90'), ayu('s', 'Sergio', '0')] } as never)).toContain('Sergio lo decide Jose')
  })
})
