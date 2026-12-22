// @tests cambio de tarifa o rol que rige desde hoy (decisión PO 2026-12-19): impacto en la producción y los pagos del día.
import { describe, it, expect } from 'vitest'
import { Prisma } from '@prisma/client'
import { cambiaTarifa, evaluarTarifaHoy, type ProduccionTarifaHoy } from '../tarifa-vigencia-hoy'

const D = (v: number) => new Prisma.Decimal(v)
const SERGIO = 'trab-sergio'
const AYUDANTE = 'trab-ayudante'

/** Producción guardada con la tarifa vieja ($120): 209 pacas de agua y 2 botellones (el caso real del 19-dic). */
function produccion(extra: Partial<ProduccionTarifaHoy> = {}, tarifa = 120, pacas = 209, bot = 2): ProduccionTarifaHoy {
  return {
    id: 'prod-1', turno: 'MANANA', fecha: new Date('2026-12-19T05:00:00Z'), trabajadorId: SERGIO, formaPago: null,
    comSellTotal: D(pacas * tarifa + bot * tarifa),
    trabajador: { nombre: 'Sergio' },
    items: [
      { id: 'it-bot', producto: 'BOTELLON', producido: bot, comSellador: D(bot * tarifa), conteoA: bot, conteoB: bot },
      { id: 'it-agua', producto: 'PACA_AGUA', producido: pacas, comSellador: D(pacas * tarifa), conteoA: pacas, conteoB: pacas },
      { id: 'it-hielo', producto: 'PACA_HIELO', producido: 0, comSellador: D(0), conteoA: 0, conteoB: 0 },
    ],
    participantes: [],
    ...extra,
  }
}
const T310 = { comPacaAgua: 310, comPacaHielo: 310, comBotellon: 310 }
const evaluar = (o: Partial<Parameters<typeof evaluarTarifaHoy>[0]> = {}) => evaluarTarifaHoy({
  dia: '2026-12-19', trabajadorId: SERGIO, producciones: [produccion()], tarifaNueva: T310, pagadoCentavos: 0, cajaCerrada: false, ...o,
})

describe('cambiaTarifa: lo mismo que captura el historial de tarifas', () => {
  const base = { rol: 'EMPACADOR', tipoPago: 'COMISION', usaMoto: false, comPacaAgua: D(120), comPacaHielo: D(120), comBotellon: D(120), comRepartAgua: D(0), comRepartHielo: D(0), comRepartBotellon: D(0) }
  it('rol o tarifa distinta cuenta como cambio; nombre, teléfono o el mismo monto con otro tipo no', () => {
    expect(cambiaTarifa(base, { ...base, rol: 'SELLADOR' })).toBe(true)
    expect(cambiaTarifa(base, { ...base, comPacaAgua: 310 })).toBe(true)
    expect(cambiaTarifa(base, { ...base, usaMoto: true })).toBe(true)
    expect(cambiaTarifa(base, { ...base, comPacaAgua: 120, comBotellon: '120.00' })).toBe(false)
  })
})

describe('evaluarTarifaHoy', () => {
  it('caso real: con producción guardada y sin pagos pide confirmar y deja aplicar desde hoy ($25.320 → $65.410)', () => {
    const { impacto, repreciadas } = evaluar()
    expect(impacto).toMatchObject({ comisionAntes: 25_320, comisionDespues: 65_410, pagado: 0, pendienteDespues: 65_410,
      requiereConfirmacion: true, permiteHoy: true, motivoSoloManana: null, cajaCerrada: false })
    // Orden de lectura: agua, hielo, botellón (no el alfabético del código de producto; QA del PR 1274).
    expect(impacto.producciones[0].items).toEqual([
      { producto: 'PACA_AGUA', unidades: 209, antes: 25_080, despues: 64_790 },
      { producto: 'PACA_HIELO', unidades: 0, antes: 0, despues: 0 },
      { producto: 'BOTELLON', unidades: 2, antes: 240, despues: 620 },
    ])
    expect(repreciadas).toHaveLength(1)
    expect(repreciadas[0]).toMatchObject({ produccionId: 'prod-1', comSellTotal: 65_410, excesoCentavos: 0 })
    expect(repreciadas[0].items).toEqual(expect.arrayContaining([{ id: 'it-agua', comSellador: 64_790 }, { id: 'it-bot', comSellador: 620 }]))
  })

  it('sin producción hoy no pide confirmación: guarda directo desde hoy', () => {
    const { impacto, repreciadas } = evaluar({ producciones: [] })
    expect(impacto).toMatchObject({ requiereConfirmacion: false, permiteHoy: true, motivoSoloManana: null })
    expect(repreciadas).toEqual([])
  })

  it('si la tarifa de producción no cambia (p. ej. solo reparto), no pide confirmación', () => {
    const { impacto } = evaluar({ tarifaNueva: { comPacaAgua: 120, comPacaHielo: 120, comBotellon: 120 } })
    expect(impacto).toMatchObject({ requiereConfirmacion: false, permiteHoy: true })
  })

  it('ya pagado y la tarifa sube: deja aplicar desde hoy y la diferencia queda pendiente', () => {
    const { impacto } = evaluar({ pagadoCentavos: 2_530_000 })
    expect(impacto).toMatchObject({ pagado: 25_300, comisionDespues: 65_410, pendienteDespues: 40_110, permiteHoy: true, motivoSoloManana: null })
  })

  it('ya pagado más de lo que daría la tarifa nueva: solo desde mañana', () => {
    const { impacto } = evaluar({ pagadoCentavos: 2_530_000, tarifaNueva: { comPacaAgua: 100, comPacaHielo: 100, comBotellon: 100 } })
    expect(impacto).toMatchObject({ comisionDespues: 21_100, requiereConfirmacion: true, permiteHoy: false, motivoSoloManana: 'PAGADO_SUPERA' })
  })

  it('la tarifa baja sin pagos: deja aplicar desde hoy mostrando cuánto baja', () => {
    const { impacto } = evaluar({ producciones: [produccion({}, 310)], tarifaNueva: { comPacaAgua: 120, comPacaHielo: 120, comBotellon: 120 } })
    expect(impacto).toMatchObject({ comisionAntes: 65_410, comisionDespues: 25_320, permiteHoy: true })
  })

  it('caja del día cerrada: solo desde mañana, aunque no haya producción', () => {
    expect(evaluar({ cajaCerrada: true }).impacto).toMatchObject({ requiereConfirmacion: true, permiteHoy: false, motivoSoloManana: 'CAJA_CERRADA' })
    expect(evaluar({ cajaCerrada: true, producciones: [] }).impacto).toMatchObject({ requiereConfirmacion: true, permiteHoy: false, motivoSoloManana: 'CAJA_CERRADA' })
  })

  it('equipo pagado por la oficina: si con la tarifa nueva lo de los ayudantes pasa del total, solo desde mañana', () => {
    const conEquipo = produccion({
      formaPago: 'OFICINA',
      participantes: [{ id: 'pp-1', trabajadorId: AYUDANTE, empaco: true, entubo: false, montoPacaAgua: D(110), montoPacaHielo: D(110), extraPacaAgua: D(0), extraPacaHielo: D(0), trabajador: { nombre: 'Ayudante' } }],
    }, 310)
    const baja = evaluar({ producciones: [conEquipo], tarifaNueva: { comPacaAgua: 100, comPacaHielo: 100, comBotellon: 100 } })
    expect(baja.impacto).toMatchObject({ permiteHoy: false, motivoSoloManana: 'REPARTO_SUPERA_TOTAL' })
    // Con una tarifa que alcanza, el ayudante conserva su parte y el sellador cobra el resto.
    const alcanza = evaluar({ producciones: [conEquipo], tarifaNueva: { comPacaAgua: 300, comPacaHielo: 300, comBotellon: 300 } })
    expect(alcanza.impacto).toMatchObject({ permiteHoy: true, comisionAntes: 65_410 - 209 * 110, comisionDespues: 209 * 300 + 2 * 300 - 209 * 110 })
    expect(alcanza.repreciadas[0].participantes).toEqual([{ trabajadorId: AYUDANTE, comision: 209 * 110 }])
  })

  it('cuando el trabajador es ayudante en la producción de otro, su parte no depende de su tarifa: no se recalcula ese registro', () => {
    const ajena = produccion({
      id: 'prod-otro', trabajadorId: 'trab-otro', trabajador: { nombre: 'Otro' }, formaPago: 'OFICINA',
      participantes: [{ id: 'pp-2', trabajadorId: SERGIO, empaco: true, entubo: false, montoPacaAgua: D(110), montoPacaHielo: D(110), extraPacaAgua: D(0), extraPacaHielo: D(0), trabajador: { nombre: 'Sergio' } }],
    }, 355)
    const { impacto, repreciadas } = evaluar({ producciones: [ajena] })
    expect(repreciadas).toEqual([])
    expect(impacto).toMatchObject({ comisionAntes: 209 * 110, comisionDespues: 209 * 110, requiereConfirmacion: false })
  })
})
