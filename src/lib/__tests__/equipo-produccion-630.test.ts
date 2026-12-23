// @tests #630 F4B-2 — reparto de la comisión del sellador con su equipo.
import { describe, it, expect } from 'vitest'
import {
  formaPagoEfectiva, listaNombres, parteParticipanteCentavos, partesDe, partesDeProduccion, repartirEquipo,
  type ProduccionParaReparto,
} from '@/lib/equipo-produccion'
import { filasDesdeEntrada, mismoEquipo, recalcularFilas } from '@/lib/equipo-produccion-db'
import { huellaCreacionProduccion } from '@/lib/produccion-idempotencia'
import { EquipoTurnoSchema, ProduccionCreateSchema, ProduccionUpdateSchema } from '@/lib/validators'

const ayudante = (trabajadorId: string, monto: number, extra = 0, empaco = true, entubo = false) => ({
  trabajadorId, empaco, entubo, montoPacaAgua: monto, montoPacaHielo: monto, extraPacaAgua: extra, extraPacaHielo: extra,
})

// Caso de la maqueta aprobada: sellador Pedro a $475 por paca, 400 pacas de agua = $190.000.
// Ana $100 + $50 extra (empacó y entubó), Luis $130 (solo empacó).
const pacas = { agua: 400, hielo: 0 }

describe('parteParticipanteCentavos', () => {
  it('suma el extra solo si hizo las dos tareas', () => {
    expect(parteParticipanteCentavos(ayudante('ana', 100, 50, true, true), pacas).total).toBe(6_000_000)
    expect(parteParticipanteCentavos(ayudante('ana', 100, 50, true, false), pacas).total).toBe(4_000_000)
  })
  it('agua y hielo por separado', () => {
    const p = { ...ayudante('x', 100), montoPacaHielo: 80 }
    expect(parteParticipanteCentavos(p, { agua: 10, hielo: 5 })).toEqual({ agua: 100_000, hielo: 40_000, total: 140_000 })
  })
})

describe('repartirEquipo', () => {
  it('oficina: cada uno su parte y el sellador lo que queda', () => {
    const r = repartirEquipo({ formaPago: 'OFICINA', pacas, comAgua: 190_000, comHielo: 0,
      participantes: [ayudante('ana', 100, 50, true, true), ayudante('luis', 130)] })
    expect(r.partes.map((p) => p.totalCentavos)).toEqual([6_000_000, 5_200_000])
    expect(r.restoSelladorCentavos).toBe(7_800_000)
    expect(r.excesoCentavos).toBe(0)
  })
  it('detecta cuando las partes pasan del total', () => {
    const r = repartirEquipo({ formaPago: 'OFICINA', pacas, comAgua: 190_000, comHielo: 0,
      participantes: [ayudante('ana', 300), ayudante('luis', 200)] })
    expect(r.excesoCentavos).toBe(1_000_000)
    expect(r.restoSelladorCentavos).toBe(0)
  })
  it('el sellador reparte: las partes son 0 aunque lleguen montos', () => {
    const r = repartirEquipo({ formaPago: 'SELLADOR', pacas, comAgua: 190_000, comHielo: 0, participantes: [ayudante('ana', 999)] })
    expect(r.sumaPartesCentavos).toBe(0)
    expect(r.restoSelladorCentavos).toBe(19_000_000)
  })
  it('justo en el total se permite', () => {
    const r = repartirEquipo({ formaPago: 'OFICINA', pacas, comAgua: 190_000, comHielo: 0, participantes: [ayudante('ana', 475)] })
    expect(r.excesoCentavos).toBe(0)
    expect(r.restoSelladorCentavos).toBe(0)
  })
})

function produccion(formaPago: string | null, participantes: ReturnType<typeof ayudante>[]): ProduccionParaReparto {
  return {
    id: 'p1', turno: 'MANANA', fecha: new Date('2026-12-12T05:00:00Z'), trabajadorId: 'pedro', formaPago,
    // 400 pacas × $475 + 10 botellones × $500
    comSellTotal: 195_000 as unknown as ProduccionParaReparto['comSellTotal'],
    trabajador: { nombre: 'Pedro' },
    items: [
      { id: 'i-agua', producto: 'PACA_AGUA', producido: 400, comSellador: 190_000 as unknown as ProduccionParaReparto['items'][number]['comSellador'] },
      { id: 'i-bot', producto: 'BOTELLON', producido: 10, comSellador: 5_000 as unknown as ProduccionParaReparto['items'][number]['comSellador'] },
      { id: 'i-hielo', producto: 'PACA_HIELO', producido: 0, comSellador: 0 as unknown as ProduccionParaReparto['items'][number]['comSellador'] },
    ],
    participantes: participantes.map((x, i) => ({
      id: `pp${i}`, trabajadorId: x.trabajadorId, empaco: x.empaco, entubo: x.entubo,
      montoPacaAgua: x.montoPacaAgua, montoPacaHielo: x.montoPacaHielo, extraPacaAgua: x.extraPacaAgua, extraPacaHielo: x.extraPacaHielo,
      trabajador: { nombre: x.trabajadorId === 'ana' ? 'Ana' : 'Luis' },
    })) as unknown as ProduccionParaReparto['participantes'],
  }
}

describe('partesDeProduccion', () => {
  it('registro anterior (sin forma de pago): todo al sellador, sin equipo', () => {
    const partes = partesDeProduccion(produccion(null, []))
    expect(partes).toHaveLength(1)
    expect(partes[0]).toMatchObject({ trabajadorId: 'pedro', papel: 'SELLADOR', totalCentavos: 19_500_000, companeros: [] })
  })
  it('el sellador reparte: solo el sellador cobra, pero se sabe con quién trabajó', () => {
    const partes = partesDeProduccion(produccion('SELLADOR', [ayudante('ana', 0), ayudante('luis', 0)]))
    expect(partes).toHaveLength(1)
    expect(partes[0]).toMatchObject({ totalCentavos: 19_500_000, companeros: ['Ana', 'Luis'], formaPago: 'SELLADOR' })
  })
  it('oficina paga: ayudantes con su parte, el sellador con lo que queda más los botellones, y todo suma lo mismo', () => {
    const partes = partesDeProduccion(produccion('OFICINA', [ayudante('ana', 100, 50, true, true), ayudante('luis', 130)]))
    const por = Object.fromEntries(partes.map((p) => [p.trabajadorId, p.totalCentavos]))
    expect(por).toEqual({ pedro: 7_800_000 + 500_000, ana: 6_000_000, luis: 5_200_000 })
    expect(partes.reduce((s, p) => s + p.totalCentavos, 0)).toBe(19_500_000)
    // Cada desglose suma su total (la evidencia del pago queda cuadrada).
    for (const p of partes) expect(p.items.reduce((s, i) => s + i.importeCentavos, 0)).toBe(p.totalCentavos)
    // Los botellones quedan enteros para el sellador.
    expect(partes.find((p) => p.trabajadorId === 'pedro')?.items.find((i) => i.producto === 'BOTELLON')?.importeCentavos).toBe(500_000)
    expect(partes.find((p) => p.trabajadorId === 'ana')?.companeros).toEqual(['Pedro', 'Luis'])
  })
  it('partesDe filtra por persona', () => {
    const p = produccion('OFICINA', [ayudante('ana', 100)])
    expect(partesDe([p], 'ana').map((x) => x.totalCentavos)).toEqual([4_000_000])
    expect(partesDe([p], 'nadie')).toEqual([])
  })
})

describe('validación y huella', () => {
  const base = {
    turno: 'MANANA', trabajadorId: 'pedro', botellonesLlenados: 0,
    items: [{ producto: 'PACA_AGUA', producido: 400 }, { producto: 'PACA_HIELO', producido: 0 }],
  }
  it('exige marcar al menos una tarea y no repetir ayudantes', () => {
    expect(EquipoTurnoSchema.safeParse({ formaPago: 'OFICINA', participantes: [{ trabajadorId: 'a', empaco: false, entubo: false }] }).success).toBe(false)
    expect(EquipoTurnoSchema.safeParse({ formaPago: 'OFICINA', participantes: [
      { trabajadorId: 'a', empaco: true, entubo: false }, { trabajadorId: 'a', empaco: true, entubo: false }] }).success).toBe(false)
    expect(EquipoTurnoSchema.safeParse({ formaPago: 'OFICINA', participantes: [{ trabajadorId: 'a', empaco: true, entubo: false, montoPorPaca: 1.5 }] }).success).toBe(false)
  })
  it('el alta sin equipo conserva la misma huella de antes', () => {
    const sin = ProduccionCreateSchema.parse(base)
    const conEquipo = ProduccionCreateSchema.parse({ ...base, equipo: { formaPago: 'SELLADOR', participantes: [] } })
    const f = new Date('2026-12-12T05:00:00Z')
    expect(huellaCreacionProduccion(sin, f)).not.toBe(huellaCreacionProduccion(conEquipo, f))
    expect(huellaCreacionProduccion(sin, f)).toBe(huellaCreacionProduccion(ProduccionCreateSchema.parse(base), f))
  })
  it('el orden de los ayudantes no cambia la huella', () => {
    const a = { trabajadorId: 'ana', empaco: true, entubo: true, montoPorPaca: 100, extraPorPaca: 50 }
    const l = { trabajadorId: 'luis', empaco: true, entubo: false, montoPorPaca: 130 }
    const f = new Date('2026-12-12T05:00:00Z')
    const h1 = huellaCreacionProduccion(ProduccionCreateSchema.parse({ ...base, equipo: { formaPago: 'OFICINA', participantes: [a, l] } }), f)
    const h2 = huellaCreacionProduccion(ProduccionCreateSchema.parse({ ...base, equipo: { formaPago: 'OFICINA', participantes: [l, a] } }), f)
    expect(h1).toBe(h2)
  })
  it('la corrección acepta solo el equipo', () => {
    expect(ProduccionUpdateSchema.safeParse({ equipo: { formaPago: 'SELLADOR', participantes: [] } }).success).toBe(true)
  })
})

describe('filas, comparación y recálculo', () => {
  it('sin hielo usa el del agua; en forma SELLADOR también se guardan (reparto informativo)', () => {
    const oficina = filasDesdeEntrada({ formaPago: 'OFICINA', participantes: [{ trabajadorId: 'a', empaco: true, entubo: true, montoPorPaca: 100, extraPorPaca: 50 }] })
    expect(oficina[0]).toMatchObject({ montoPacaAgua: 100, montoPacaHielo: 100, extraPacaAgua: 50, extraPacaHielo: 50 })
    const sellador = filasDesdeEntrada({ formaPago: 'SELLADOR', participantes: [{ trabajadorId: 'a', empaco: true, entubo: false, montoPorPaca: 100, extraPorPaca: 0 }] })
    expect(sellador[0]).toMatchObject({ montoPacaAgua: 100, montoPacaHielo: 100, extraPacaAgua: 0 })
  })
  it('mismoEquipo ignora el orden', () => {
    const filas = [ayudante('ana', 100), ayudante('luis', 130)]
    expect(mismoEquipo({ formaPago: 'OFICINA', filas }, { formaPago: 'OFICINA', filas: [...filas].reverse() })).toBe(true)
    expect(mismoEquipo({ formaPago: 'OFICINA', filas }, { formaPago: 'SELLADOR', filas })).toBe(false)
    expect(mismoEquipo({ formaPago: 'OFICINA', filas }, { formaPago: 'OFICINA', filas: [ayudante('ana', 101), ayudante('luis', 130)] })).toBe(false)
  })
  it('si bajan las pacas, se recalcula y puede pasarse del total', () => {
    const r = recalcularFilas('OFICINA', [ayudante('ana', 100)], { agua: 200, hielo: 0 }, { comAgua: 95_000, comHielo: 0 })
    expect(r.filas[0].comision).toBe(20_000)
    expect(r.excesoCentavos).toBe(0)
    const malo = recalcularFilas('OFICINA', [ayudante('ana', 500)], { agua: 200, hielo: 0 }, { comAgua: 95_000, comHielo: 0 })
    expect(malo.excesoCentavos).toBeGreaterThan(0)
  })
})

describe('textos', () => {
  it('lista de nombres y forma efectiva', () => {
    expect(listaNombres(['Ana'])).toBe('Ana')
    expect(listaNombres(['Ana', 'Luis'])).toBe('Ana y Luis')
    expect(listaNombres(['Ana', 'Luis', 'Marta'])).toBe('Ana, Luis y Marta')
    expect(formaPagoEfectiva(null)).toBe('SELLADOR')
    expect(formaPagoEfectiva('OFICINA')).toBe('OFICINA')
  })
})
