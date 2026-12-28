import { render, act } from '@testing-library/react'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { SessionActivity } from '@/components/session-activity'

const m = vi.hoisted(() => ({ role: 'ADMIN', sessionId: 'sesion-a' }))
vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: { user: { id: 'actor', sessionId: m.sessionId, role: m.role } } }),
}))

beforeEach(() => {
  m.role = 'ADMIN'
  m.sessionId = 'sesion-a'
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('actividad real de oficina', () => {
  it('no envía al montar, al foco ni por evento sintético; sí por gesto humano y limita ráfagas', async () => {
    const fetch = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    const listener = vi.spyOn(window, 'addEventListener')
    render(<SessionActivity />)
    expect(fetch).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('pointerdown'))
    expect(fetch).not.toHaveBeenCalled()
    const callback = listener.mock.calls.find(([name]) => String(name) === 'pointerdown')?.[1] as EventListener
    expect(callback).toBeTypeOf('function')
    await act(async () => { callback({ isTrusted: true } as Event); callback({ isTrusted: true } as Event) })
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledWith('/api/session/activity', expect.objectContaining({ method: 'POST', body: JSON.stringify({ sessionId: 'sesion-a' }) }))
    await act(async () => { callback({ isTrusted: true } as Event) })
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('no registra actividad en otros roles', () => {
    m.role = 'REPARTIDOR'
    const listener = vi.spyOn(window, 'addEventListener')
    render(<SessionActivity />)
    expect(listener.mock.calls.some(([name]) => String(name) === 'pointerdown')).toBe(false)
  })
})
