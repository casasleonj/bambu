import { describe, expect, it } from 'vitest'
import { simularRepartoPorVentanas as simular } from '../comision-reparto-ventanas'
import type { FuenteComision } from '../comision-repartidor-calculo'
import type { VersionTarifa } from '../comision-tarifa-version'

const id = 'trabajador-sintetico'
const fuente = (agua: number, id = 'parcial'): FuenteComision => ({
  id, origen: 'SIN_EMBARQUE', href: '/pedidos/' + id, unidades: { agua, hielo: 0, botellon: 0 },
})
const leer = (...fuentes: FuenteComision[]) => ({ fuentes, revisiones: [] })
const version = (n: number, dia: string, tarifa: string): VersionTarifa => ({
  id: BigInt(n), ambito: 'TRABAJADOR', trabajadorId: id, fechaVigencia: new Date(dia + 'T00:00:00Z'),
  registradoAt: new Date(dia + 'T00:00:00Z'),
  datos: { version: 1, rol: 'REPARTIDOR', tipoPago: 'COMISION', usaMoto: true,
    comPacaAgua: '300', comPacaHielo: '300', comBotellon: '300',
    comRepartAgua: tarifa, comRepartHielo: '300', comRepartBotellon: '500' },
})
const base = () => ({
  trabajadorId: id, desde: '2026-12-01', hasta: '2027-01-01', corte: '2026-12-01',
  previo: null, versiones: [version(1, '2026-12-01', '300'), version(2, '2027-01-01', '330')],
  ventanas: [
    { desde: '2026-12-01', hasta: '2026-12-31',
      jornadas: Array.from({ length: 31 }, (_, i) => ({
        dia: '2026-12-' + String(i + 1).padStart(2, '0'), ...leer(...(i === 30 ? [fuente(100)] : [])),
      })), canonico: leer(fuente(100)) },
    { desde: '2027-01-01', hasta: '2027-01-01',
      jornadas: [{ dia: '2027-01-01', ...leer(fuente(50)) }], canonico: leer(fuente(50)) },
  ], periodoCanonico: leer(fuente(150)),
})

describe('#1010 F2B.2B.1 — conciliación de ventanas', () => {
  it('reúne dos parciales del mismo pedido con sus tarifas distintas sin duplicar identidad', () => {
    expect(simular(base())).toMatchObject({ totalPosteriorCandidato: 46500, totalPeriodoCandidato: 46500,
      fuentesCuadran: true, liquidable: false, posteriorConciliable: true })
  })
  it('rechaza una identidad diferente aunque el período tenga las mismas unidades', () => {
    expect(simular({ ...base(), periodoCanonico: leer(fuente(150, 'otro')) })).toMatchObject({
      fuentesCuadran: false, totalPosteriorCandidato: null, totalPeriodoCandidato: null,
    })
  })
  it('no suma una ventana cuyo canónico local discrepa', () => {
    const b = base()
    b.ventanas[1].canonico = leer(fuente(49))
    expect(simular(b)).toMatchObject({ fuentesCuadran: true, posteriorConciliable: false, totalPosteriorCandidato: null })
  })
  it('no suma la ventana válida si otra no tiene tarifa interpretable', () => {
    const b = base()
    b.versiones[1] = { ...b.versiones[1], datos: {} }
    expect(simular(b)).toMatchObject({ posteriorConciliable: false, totalPosteriorCandidato: null })
  })
  it('conserva fuentes anteriores al corte sin valorarlas ni certificar el período mixto', () => {
    const b = base()
    expect(simular({ ...b, desde: '2026-11-30',
      previo: { desde: '2026-11-30', hasta: '2026-11-30', ...leer(fuente(5)) },
      periodoCanonico: leer(fuente(155)),
    })).toMatchObject({ fuentesCuadran: true, totalPosteriorCandidato: 46500, totalPeriodoCandidato: null, liquidable: false })
  })
  it('bloquea candidatos si el segmento previo requiere revisión', () => {
    const b = base()
    expect(simular({ ...b, desde: '2026-11-30',
      previo: { desde: '2026-11-30', hasta: '2026-11-30', fuentes: [fuente(5)],
        revisiones: [{ embarqueId: 'e', motivo: 'Falta evidencia' }] },
      periodoCanonico: leer(fuente(155)),
    })).toMatchObject({ fuentesCuadran: true, totalPosteriorCandidato: null, totalPeriodoCandidato: null })
  })
  it('no presenta cero como candidato si todas las jornadas son previas', () => {
    expect(simular({ ...base(), hasta: '2026-12-01', corte: '2026-12-02', ventanas: [],
      previo: { desde: '2026-12-01', hasta: '2026-12-01', ...leer(fuente(3)) },
      periodoCanonico: leer(fuente(3)),
    })).toMatchObject({ totalPosteriorCandidato: null, totalPeriodoCandidato: null, liquidable: false })
  })
  it('rechaza ventanas faltantes, duplicadas, desordenadas y segmento previo ausente', () => {
    const b = base()
    for (const ventanas of [[], [b.ventanas[0], b.ventanas[0]], [...b.ventanas].reverse()]) {
      expect(() => simular({ ...b, ventanas })).toThrow('Cobertura')
    }
    expect(() => simular({ ...b, desde: '2026-11-30' })).toThrow('Segmento previo')
  })
  it('bloquea una revisión del período completo', () => {
    const b = base()
    expect(simular({ ...b, periodoCanonico: { ...b.periodoCanonico,
      revisiones: [{ embarqueId: 'e', motivo: 'Falta evidencia' }],
    } })).toMatchObject({ totalPosteriorCandidato: null, posteriorConciliable: false })
  })
  it('no acepta cantidades negativas compensadas ni fraccionarias en la fuente canónica', () => {
    for (const fuentes of [[fuente(-1), fuente(151)], [fuente(0.5), fuente(149.5)]]) {
      expect(simular({ ...base(), periodoCanonico: leer(...fuentes) })).toMatchObject({
        fuentesCuadran: false, totalPosteriorCandidato: null,
      })
    }
  })
  it('termina el último día representable sin desbordar el diagnóstico', () => {
    expect(simular({ ...base(), desde: '9999-12-31', hasta: '9999-12-31', corte: '9999-12-31',
      ventanas: [{ desde: '9999-12-31', hasta: '9999-12-31',
        jornadas: [{ dia: '9999-12-31', ...leer(fuente(1)) }], canonico: leer(fuente(1)) }],
      periodoCanonico: leer(fuente(1)),
    })).toMatchObject({ totalPeriodoCandidato: 330, liquidable: false })
  })
})
