// @tests api/cron/generar-recurrentes — #1235
// Antes: la ruta solo exportaba POST y vercel.json no la programaba, así que
// Vercel Cron (que llama con GET) nunca generó habituales. Además el cron
// generaba con el preview de "hoy + 2 días" y adelantaba pedidos futuros.
// Ahora: GET y POST corren lo mismo, primero se realinean las plantillas
// atrasadas a hoy y solo se generan las de hoy (Bogotá).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  orden: [] as string[],
  preview: vi.fn(),
  generar: vi.fn(),
  realinear: vi.fn(),
  findUnique: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: { user: { findUnique: mocks.findUnique } },
}))

vi.mock('@/lib/recurrentes', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/recurrentes')>()
  return {
    ...original,
    previewGeneracionRecurrentes: (...args: unknown[]) => {
      mocks.orden.push('preview')
      return mocks.preview(...args)
    },
    generarPedidosRecurrentes: (...args: unknown[]) => {
      mocks.orden.push('generar')
      return mocks.generar(...args)
    },
    realinearRecurrentesAtrasadas: (...args: unknown[]) => {
      mocks.orden.push('realinear')
      return mocks.realinear(...args)
    },
  }
})

import * as ruta from '../route'

const SECRETO = 'secreto-test-1235'
// Martes 15-dic-2026, 6:00 a. m. en Bogotá.
const AHORA = new Date('2026-12-15T11:00:00Z')

function item(id: string, fechaBogota: string) {
  return { recurrenteId: id, proximaFecha: new Date(`${fechaBogota}T00:00:00-05:00`) }
}

function peticion(metodo: 'GET' | 'POST', headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/cron/generar-recurrentes', { method: metodo, headers })
}

type Handler = (req: NextRequest) => Promise<Response>
function handler(metodo: 'GET' | 'POST'): Handler {
  const h = (ruta as unknown as Record<string, Handler | undefined>)[metodo]
  if (!h) throw new Error(`La ruta no exporta ${metodo}`)
  return h
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(AHORA)
  process.env.CRON_SECRET = SECRETO
  mocks.orden.length = 0
  mocks.findUnique.mockResolvedValue({ id: 'sistema' })
  mocks.realinear.mockResolvedValue(0)
  mocks.preview.mockResolvedValue([])
  mocks.generar.mockResolvedValue({ generados: [], saltados: [], omitidos: [] })
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('cron generar-recurrentes (#1235)', () => {
  it('exporta GET, que es como llama Vercel Cron', () => {
    expect(typeof (ruta as Record<string, unknown>).GET).toBe('function')
  })

  it('GET sin secreto responde 401 y no genera nada', async () => {
    const res = await handler('GET')(peticion('GET'))
    expect(res.status).toBe(401)
    expect(mocks.orden).toEqual([])
  })

  it('GET con Authorization Bearer (formato de Vercel) realinea, revisa y genera solo lo de hoy', async () => {
    mocks.preview.mockResolvedValue([
      item('hoy', '2026-12-15'),
      item('manana', '2026-12-16'),
      item('pasado', '2026-12-17'),
    ])
    mocks.generar.mockResolvedValue({ generados: [{ id: 'p1', numero: 1, tipo: 'NORMAL' }], saltados: [], omitidos: [] })

    const res = await handler('GET')(peticion('GET', { authorization: `Bearer ${SECRETO}` }))

    expect(res.status).toBe(200)
    expect(mocks.orden).toEqual(['realinear', 'preview', 'generar'])
    const [decisiones, , opciones] = mocks.generar.mock.calls[0]
    expect(decisiones).toEqual([{ recurrenteId: 'hoy', decision: 'NORMAL' }])
    expect(opciones).toMatchObject({ actor: { usuarioId: 'sistema', proceso: 'cron' } })
  })

  it('POST con x-cron-secret hace exactamente lo mismo (llamadas manuales y pruebas)', async () => {
    mocks.preview.mockResolvedValue([item('hoy', '2026-12-15'), item('pasado', '2026-12-17')])

    const res = await handler('POST')(peticion('POST', { 'x-cron-secret': SECRETO }))

    expect(res.status).toBe(200)
    expect(mocks.orden).toEqual(['realinear', 'preview', 'generar'])
    expect(mocks.generar.mock.calls[0][0]).toEqual([{ recurrenteId: 'hoy', decision: 'NORMAL' }])
  })

  it('si solo hay habituales de días siguientes, no genera nada', async () => {
    mocks.preview.mockResolvedValue([item('manana', '2026-12-16')])

    const res = await handler('GET')(peticion('GET', { authorization: `Bearer ${SECRETO}` }))

    expect(res.status).toBe(200)
    expect(mocks.generar).not.toHaveBeenCalled()
  })

  it('sin usuario de sistema responde 500 y no toca las plantillas', async () => {
    mocks.findUnique.mockResolvedValue(null)

    const res = await handler('GET')(peticion('GET', { authorization: `Bearer ${SECRETO}` }))

    expect(res.status).toBe(500)
    expect(mocks.orden).toEqual([])
  })
})

describe('vercel.json programa el cron de habituales (#1235)', () => {
  const config = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf-8')) as {
    crons?: Array<{ path: string; schedule: string }>
  }

  it('corre cada día a las 6:00 a. m. de Bogotá (11:00 UTC)', () => {
    const cron = config.crons?.find((c) => c.path === '/api/cron/generar-recurrentes')
    expect(cron?.schedule).toBe('0 11 * * *')
  })

  // Decisión de Ernei (14 dic, «Clave sin alertas»): al crear CRON_SECRET en
  // producción, el cron antifraude alertas-batch empezaría a correr cada 5
  // minutos. Queda fuera del horario hasta que tenga su propia revisión; la
  // ruta sigue existiendo y se puede llamar a mano con la clave.
  it('solo programa el cron de habituales; alertas-batch queda fuera del horario', () => {
    expect(config.crons).toEqual([{ path: '/api/cron/generar-recurrentes', schedule: '0 11 * * *' }])
    expect(config.crons?.some((c) => c.path === '/api/cron/alertas-batch')).toBe(false)
  })
})
