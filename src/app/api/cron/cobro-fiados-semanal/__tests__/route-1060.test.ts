// @tests #1060 D10 fase 4 — cron protegido por CRON_SECRET
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({ sync: vi.fn() }))
vi.mock('@/lib/fiados/cobro-semanal-db', () => ({ sincronizarTareasCobro: h.sync }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))

import { POST } from '../route'

const req = (secret?: string) => new NextRequest('http://x/api/cron/cobro-fiados-semanal', { method: 'POST', headers: secret ? { 'x-cron-secret': secret } : {} })

beforeEach(() => { vi.clearAllMocks(); process.env.CRON_SECRET = 's3' })

describe('cron cobro-fiados-semanal', () => {
  it('rechaza sin secreto y no ejecuta', async () => {
    expect((await POST(req())).status).toBe(401)
    expect(h.sync).not.toHaveBeenCalled()
  })
  it('con secreto ejecuta y devuelve el resultado', async () => {
    h.sync.mockResolvedValue({ creadas: 2, escaladas: 1 })
    const res = await POST(req('s3'))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ creadas: 2, escaladas: 1 })
  })
  it('500 si falla', async () => {
    h.sync.mockRejectedValue(new Error('x'))
    expect((await POST(req('s3'))).status).toBe(500)
  })
})
