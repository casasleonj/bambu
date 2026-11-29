import { it, expect, vi, afterEach, beforeEach } from 'vitest'
const mocked = vi.hoisted(() => ({ signOut: vi.fn(), push: vi.fn(), cache: vi.fn() }))
vi.mock('next-auth/react', () => ({ signOut: mocked.signOut }))
vi.mock('@/lib/push-cleanup', () => ({ unsubscribePushOnLogout: mocked.push }))
vi.mock('@/lib/purge-sw-cache', () => ({ purgeSWCache: mocked.cache }))
import { logoutSafely, LOGOUT_CLEANUP_TIMEOUT_MS } from '@/lib/session-cleanup'
import { resetIntentionalSignOut } from '@/lib/auth-events'
import { SessionChangedError } from '@/lib/session-status'
import { withAuthCookieLock } from '@/lib/auth-cookie-lock'
beforeEach(() => { mocked.push.mockReset().mockResolvedValue(undefined); mocked.cache.mockReset().mockResolvedValue(undefined); mocked.signOut.mockReset().mockResolvedValue({ url: 'http://0.0.0.0:3001/login' }) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); resetIntentionalSignOut() })

it('does not announce logout or purge data when remote revocation is unconfirmed', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'unavailable' }, { status: 503 })))
  await expect(logoutSafely()).rejects.toThrow('No se pudo confirmar')
  expect(mocked.signOut).not.toHaveBeenCalled()
  expect(mocked.push).not.toHaveBeenCalled()
  expect(mocked.cache).not.toHaveBeenCalled()
})

it('keeps the existing cleanup and exits only after confirmed revocation', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true })))
  const navigate = vi.fn()
  await logoutSafely(undefined, navigate)
  expect(mocked.push).toHaveBeenCalledOnce()
  expect(mocked.cache).toHaveBeenCalledOnce()
  expect(mocked.signOut).toHaveBeenCalledWith({ redirect: false })
  // #812: nunca navega a la URL devuelta por Auth.js (0.0.0.0:3001); solo ruta relativa.
  expect(navigate).toHaveBeenCalledOnce()
  expect(navigate).toHaveBeenCalledWith('/login?reason=signedout')
})

function fetchSesion(session: unknown, status = 200) {
  return vi.fn(async (url: string | URL | Request) =>
    String(url).includes('/api/auth/session')
      ? new Response(JSON.stringify(session), { status })
      : Response.json({ ok: true }))
}

it('#812: accepts an empty or user-less session after signOut', async () => {
  for (const session of [null, {}, { user: {}, authStatus: 'invalid' }]) {
    vi.stubGlobal('fetch', fetchSesion(session))
    const navigate = vi.fn()
    await logoutSafely('session-a', navigate)
    expect(navigate).toHaveBeenCalledWith('/login?reason=signedout')
  }
})

it.each([
  ['signOut returns no url', () => { mocked.signOut.mockResolvedValue(undefined) }, fetchSesion(null)],
  ['signOut rejects', () => { mocked.signOut.mockRejectedValue(new Error('network')) }, fetchSesion(null)],
  ['session still authenticated', () => undefined, fetchSesion({ user: { id: 'u1' } })],
  ['session check unavailable', () => undefined, fetchSesion(null, 503)],
])('#812: does not navigate (retry stays available) when %s', async (_name, arrange, fetchStub) => {
  vi.stubGlobal('fetch', fetchStub)
  arrange()
  const navigate = vi.fn()
  await expect(logoutSafely('session-a', navigate)).rejects.toThrow()
  expect(navigate).not.toHaveBeenCalled()
  // The retry path must be able to run again (intent flag reset, lock released).
  vi.stubGlobal('fetch', fetchSesion(null))
  mocked.signOut.mockResolvedValue({ url: 'x' })
  await logoutSafely('session-a', navigate)
  expect(navigate).toHaveBeenCalledOnce()
})

it('binds a delayed intent to its original session and never signs out a replacement account', async () => {
  const fetch = vi.fn(async () => Response.json({ error: { code: 'SESSION_CHANGED' } }, { status: 409 }))
  vi.stubGlobal('fetch', fetch)
  await expect(logoutSafely('session-a')).rejects.toBeInstanceOf(SessionChangedError)
  expect(fetch).toHaveBeenCalledWith('/api/auth/logout-session', expect.objectContaining({ headers: expect.objectContaining({ 'x-session-id': 'session-a' }) }))
  expect(mocked.signOut).not.toHaveBeenCalled()
  expect(mocked.push).not.toHaveBeenCalled()
  expect(mocked.cache).not.toHaveBeenCalled()
})

it('rejects a 200 response that does not confirm remote revocation', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: false })))
  await expect(logoutSafely('session-a')).rejects.toThrow('No se pudo confirmar')
  expect(mocked.signOut).not.toHaveBeenCalled()
})

it.each(['push', 'cache'] as const)('shows retry when %s stalls but does not release a live writer or sign out late', async stage => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true })))
  let finish!: () => void
  mocked[stage].mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
  const attempt = logoutSafely('session-a')
  const assertion = expect(attempt).rejects.toThrow('No se pudo confirmar')
  await vi.advanceTimersByTimeAsync(LOGOUT_CLEANUP_TIMEOUT_MS)
  await assertion
  expect(mocked[stage]).toHaveBeenCalledWith(expect.any(AbortSignal))
  expect(mocked.signOut).not.toHaveBeenCalled()
  const next = vi.fn(async () => undefined)
  const waiting = withAuthCookieLock(next)
  await Promise.resolve()
  expect(next).not.toHaveBeenCalled()
  finish()
  await waiting
  expect(next).toHaveBeenCalledOnce()
  expect(mocked.signOut).not.toHaveBeenCalled()
  if (stage === 'push') expect(mocked.cache).not.toHaveBeenCalled()
})
