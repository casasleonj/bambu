// @tests Reparto informativo de «el sellador reparte» (Refs #630). La oficina le paga todo al sellador; el sistema solo le
// muestra cuánto le toca a cada ayudante según el monto por paca que se escribió en Producción (opcional).
import { describe, it, expect, vi } from 'vitest'
import { Prisma } from '@prisma/client'
import {
  montosSugeridos, partesDeProduccion, repartoInformativoDeProduccion, type ProduccionParaReparto,
} from '@/lib/equipo-produccion'
import { filasDesdeEntrada, recalcularFilas, validarEquipoTurno, EquipoProduccionError } from '@/lib/equipo-produccion-db'
import { comisionSelladoresDia } from '@/lib/comision-pagada'

const dec = (v: number) => new Prisma.Decimal(v)

// Turno del ejemplo de la maqueta: Jose a $355, 460 agua + 10 hielo = $166.850. Jhonatan $90, Sergio $90, Moisés $60.
function turno(opts: {
  id?: string; formaPago?: string | null; selladorId?: string; selladorNombre?: string
  agua?: number; hielo?: number; tarifa?: number; botellonCom?: number
  ayudantes?: { id: string; nombre: string; monto: number; extra?: number; empaco?: boolean; entubo?: boolean }[]
}): ProduccionParaReparto {
  const agua = opts.agua ?? 460
  const hielo = opts.hielo ?? 10
  const tarifa = opts.tarifa ?? 355
  const bot = opts.botellonCom ?? 0
  const id = opts.id ?? 'p1'
  return {
    id, turno: 'JORNADA', fecha: new Date('2026-12-18T05:00:00Z'), trabajadorId: opts.selladorId ?? 'jose',
    formaPago: opts.formaPago === undefined ? 'SELLADOR' : opts.formaPago,
    comSellTotal: dec(agua * tarifa + hielo * tarifa + bot),
    trabajador: { nombre: opts.selladorNombre ?? 'Jose' },
    items: [
      { id: `${id}-b`, producto: 'BOTELLON', producido: bot ? 1 : 0, comSellador: dec(bot) },
      { id: `${id}-a`, producto: 'PACA_AGUA', producido: agua, comSellador: dec(agua * tarifa) },
      { id: `${id}-h`, producto: 'PACA_HIELO', producido: hielo, comSellador: dec(hielo * tarifa) },
    ],
    participantes: (opts.ayudantes ?? []).map((a) => ({
      id: `${id}-${a.id}`, trabajadorId: a.id, empaco: a.empaco ?? true, entubo: a.entubo ?? false,
      montoPacaAgua: dec(a.monto), montoPacaHielo: dec(a.monto), extraPacaAgua: dec(a.extra ?? 0), extraPacaHielo: dec(a.extra ?? 0),
      trabajador: { nombre: a.nombre },
    })),
  }
}

const EQUIPO = [
  { id: 'jho', nombre: 'Jhonatan', monto: 90 },
  { id: 'ser', nombre: 'Sergio', monto: 90 },
  { id: 'moi', nombre: 'Moisés', monto: 60, empaco: false, entubo: true },
]

describe('filasDesdeEntrada en «el sellador reparte»', () => {
  it('guarda el monto por paca que escribió el sellador (antes quedaba en 0)', () => {
    const filas = filasDesdeEntrada({ formaPago: 'SELLADOR', participantes: [{ trabajadorId: 'a', empaco: true, entubo: true, montoPorPaca: 90, extraPorPaca: 20 }] })
    expect(filas[0]).toMatchObject({ montoPacaAgua: 90, montoPacaHielo: 90, extraPacaAgua: 20, extraPacaHielo: 20 })
  })
})

describe('validarEquipoTurno en «el sellador reparte»', () => {
  const tx = { trabajador: { findMany: vi.fn(async () => [
    { id: 'jho', rol: 'EMPACADOR', activo: true }, { id: 'ser', rol: 'SELLADOR', activo: true }, { id: 'moi', rol: 'ENTUBADOR', activo: true },
  ]) } } as unknown as Parameters<typeof validarEquipoTurno>[0]
  const pacas = { agua: 460, hielo: 10 }
  const com = { comAgua: 163_300, comHielo: 3_550 }

  it('la oficina no les paga a los ayudantes: la comisión de cada fila sigue en 0 aunque tengan monto', async () => {
    const r = await validarEquipoTurno(tx, 'jose', { formaPago: 'SELLADOR', participantes: [
      { trabajadorId: 'jho', empaco: true, entubo: false, montoPorPaca: 90, extraPorPaca: 0 },
      { trabajadorId: 'moi', empaco: false, entubo: true, montoPorPaca: 60, extraPorPaca: 0 },
    ] }, pacas, com)
    expect(r.formaPago).toBe('SELLADOR')
    expect(r.filas.map((f) => f.comision)).toEqual([0, 0])
    expect(r.filas.map((f) => f.montoPacaAgua)).toEqual([90, 60])
  })

  it('no deja guardar si los montos pasan del total del equipo', async () => {
    await expect(validarEquipoTurno(tx, 'jose', { formaPago: 'SELLADOR', participantes: [
      { trabajadorId: 'jho', empaco: true, entubo: false, montoPorPaca: 110, extraPorPaca: 0 },
      { trabajadorId: 'ser', empaco: true, entubo: false, montoPorPaca: 310, extraPorPaca: 0 },
    ] }, pacas, com)).rejects.toMatchObject({ codigo: 'REPARTO_SUPERA_TOTAL' })
  })

  it('sin montos se guarda como hoy', async () => {
    const r = await validarEquipoTurno(tx, 'jose', { formaPago: 'SELLADOR', participantes: [
      { trabajadorId: 'jho', empaco: true, entubo: false, montoPorPaca: 0, extraPorPaca: 0 },
    ] }, pacas, com)
    expect(r.filas[0]).toMatchObject({ montoPacaAgua: 0, comision: 0 })
  })

  it('el error es del tipo del equipo', () => {
    expect(new EquipoProduccionError('REPARTO_SUPERA_TOTAL', 'x').codigo).toBe('REPARTO_SUPERA_TOTAL')
  })
})

describe('recalcularFilas en «el sellador reparte»', () => {
  it('detecta el exceso de los montos aunque la oficina no les pague', () => {
    const filas = [{ trabajadorId: 'a', empaco: true, entubo: false, montoPacaAgua: 400, montoPacaHielo: 400, extraPacaAgua: 0, extraPacaHielo: 0 }]
    const r = recalcularFilas('SELLADOR', filas, { agua: 100, hielo: 0 }, { comAgua: 35_500, comHielo: 0 })
    expect(r.filas[0].comision).toBe(0)
    expect(r.excesoCentavos).toBe(450_000)
  })
})

describe('repartoInformativoDeProduccion', () => {
  it('con montos: cuánto le toca a cada uno y lo que queda al sellador', () => {
    const r = repartoInformativoDeProduccion(turno({ ayudantes: EQUIPO }))
    expect(r).not.toBeNull()
    expect(r!.partes.map((p) => [p.trabajadorId, p.centavos])).toEqual([['jho', 4_230_000], ['ser', 4_230_000], ['moi', 2_820_000]])
    expect(r!.sumaCentavos).toBe(11_280_000)
    expect(r!.sinMonto).toBe(false)
  })

  it('el extra solo cuenta si hizo las dos tareas', () => {
    const r = repartoInformativoDeProduccion(turno({ agua: 100, hielo: 0, ayudantes: [{ id: 'a', nombre: 'Ana', monto: 100, extra: 50, empaco: true, entubo: true }] }))
    expect(r!.partes[0].centavos).toBe(1_500_000)
  })

  it('opcional: un ayudante sin monto sale como «lo decide el sellador»', () => {
    const r = repartoInformativoDeProduccion(turno({ ayudantes: [EQUIPO[0], { ...EQUIPO[1], monto: 0 }] }))
    expect(r!.partes.map((p) => p.centavos)).toEqual([4_230_000, null])
    expect(r!.sinMonto).toBe(true)
  })

  it('sin ningún monto, sin ayudantes o en «la oficina paga» no hay reparto informativo', () => {
    expect(repartoInformativoDeProduccion(turno({ ayudantes: EQUIPO.map((a) => ({ ...a, monto: 0 })) }))).toBeNull()
    expect(repartoInformativoDeProduccion(turno({ ayudantes: [] }))).toBeNull()
    expect(repartoInformativoDeProduccion(turno({ formaPago: 'OFICINA', ayudantes: EQUIPO }))).toBeNull()
    expect(repartoInformativoDeProduccion(turno({ formaPago: null, ayudantes: EQUIPO }))).not.toBeNull()
  })

  it('no cambia lo que paga la oficina: el sellador sigue cobrando todo y los ayudantes no aparecen', () => {
    const partes = partesDeProduccion(turno({ ayudantes: EQUIPO }))
    expect(partes).toHaveLength(1)
    expect(partes[0]).toMatchObject({ trabajadorId: 'jose', papel: 'SELLADOR', totalCentavos: 16_685_000 })
  })
})

describe('comisionSelladoresDia con reparto', () => {
  const txDe = (producciones: ProduccionParaReparto[]) => ({
    produccion: { findMany: vi.fn(async () => producciones) },
    pagoComisionRepartidor: { groupBy: vi.fn(async () => []) },
  }) as unknown as Parameters<typeof comisionSelladoresDia>[0]
  const dia = ['2026-12-18', new Date('2026-12-18T05:00:00Z'), new Date('2026-12-19T05:00:00Z')] as const

  it('el sellador trae el reparto del día y lo que le queda; el total no cambia', async () => {
    const [fila] = await comisionSelladoresDia(txDe([turno({ ayudantes: EQUIPO, botellonCom: 620 })]), ...dia)
    expect(fila.total).toBe(167_470)
    expect(fila.reparto).toEqual({
      partes: [
        { trabajadorId: 'jho', nombre: 'Jhonatan', monto: 42_300, incompleto: false },
        { trabajadorId: 'ser', nombre: 'Sergio', monto: 42_300, incompleto: false },
        { trabajadorId: 'moi', nombre: 'Moisés', monto: 28_200, incompleto: false },
      ],
      queda: 54_670,
      incompleto: false,
    })
  })

  it('dos turnos el mismo día se suman por persona; un turno sin monto marca esa parte como incompleta', async () => {
    const [fila] = await comisionSelladoresDia(txDe([
      turno({ id: 'p1', agua: 100, hielo: 0, ayudantes: [EQUIPO[0], EQUIPO[1]] }),
      turno({ id: 'p2', agua: 100, hielo: 0, ayudantes: [EQUIPO[0], { ...EQUIPO[1], monto: 0 }] }),
    ]), ...dia)
    expect(fila.reparto!.partes).toEqual([
      { trabajadorId: 'jho', nombre: 'Jhonatan', monto: 18_000, incompleto: false },
      { trabajadorId: 'ser', nombre: 'Sergio', monto: 9_000, incompleto: true },
    ])
    expect(fila.reparto!.queda).toBe(71_000 - 27_000)
    expect(fila.reparto!.incompleto).toBe(true)
  })

  it('sin montos no hay reparto (como hoy)', async () => {
    const [fila] = await comisionSelladoresDia(txDe([turno({ ayudantes: EQUIPO.map((a) => ({ ...a, monto: 0 })) })]), ...dia)
    expect(fila.reparto).toBeUndefined()
    expect(fila.equipo).toMatchObject({ papel: 'SELLADOR', oficinaPaga: false })
  })

  it('en «la oficina paga» no se agrega reparto: ya hay una fila por persona', async () => {
    const filas = await comisionSelladoresDia(txDe([turno({ formaPago: 'OFICINA', ayudantes: EQUIPO })]), ...dia)
    expect(filas.every((f) => f.reparto === undefined)).toBe(true)
  })
})

describe('montosSugeridos', () => {
  const candidatos = [
    { id: 'jho', rol: 'EMPACADOR', comPacaAgua: 110, comPacaHielo: 110 },
    { id: 'moi', rol: 'ENTUBADOR', comPacaAgua: 65, comPacaHielo: 60 },
    { id: 'ser', rol: 'SELLADOR', comPacaAgua: 310, comPacaHielo: 310 },
    { id: 'sin', rol: 'EMPACADOR', comPacaAgua: 0, comPacaHielo: 0 },
  ]
  it('lo del último turno manda; la primera vez sugiere la tarifa de Trabajadores de empacadores y entubadores', () => {
    const r = montosSugeridos({ jho: { montoPorPaca: 90, extraPorPaca: 10, montoPorPacaHielo: 90, extraPorPacaHielo: 10, fecha: '2026-12-18T05:00:00.000Z', fuente: 'TURNO' } }, candidatos)
    expect(r.jho).toMatchObject({ montoPorPaca: 90, fuente: 'TURNO' })
    expect(r.moi).toEqual({ montoPorPaca: 65, extraPorPaca: 0, montoPorPacaHielo: 60, extraPorPacaHielo: 0, fecha: null, fuente: 'TARIFA' })
  })
  it('a un sellador que va de ayudante no se le sugiere su tarifa de sellador; sin tarifa no hay sugerencia', () => {
    const r = montosSugeridos({}, candidatos)
    expect(r.ser).toBeUndefined()
    expect(r.sin).toBeUndefined()
  })
})
