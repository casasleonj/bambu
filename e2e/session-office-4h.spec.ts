// @tests #760 — cuatro horas de inactividad humana en oficina.
import { PrismaClient } from '@prisma/client'
import { test, expect, skipBaseCaja, login, BASE, waitForAuthenticatedShell } from './fixtures'

const db = new PrismaClient()
const FOUR_HOURS = 4 * 3600000

test.beforeAll(() => {
  expect(['localhost', '127.0.0.1']).toContain(new URL(process.env.DATABASE_URL!).hostname)
  expect(['localhost', '127.0.0.1']).toContain(new URL(BASE).hostname)
})
test.afterAll(() => db.$disconnect())

for (const cred of [{ role: 'ADMIN', user: 'admin', pass: 'admin123' }, { role: 'ASISTENTE', user: 'asistente', pass: 'asist123' }]) {
  test(`${cred.role}: 15 min y polling/SSR no cierran ni renuevan; gesto renueva; 4h reales vencen`, async ({ page }) => {
    await skipBaseCaja(page)
    await login(page, cred.user, cred.pass)
    await waitForAuthenticatedShell(page)
    const session = await (await page.request.get('/api/auth/session')).json()
    expect(session.authStatus).toBe('valid')
    expect(session.user.role).toBe(cred.role)
    const sessionId: string = session.user.sessionId
    expect(sessionId).toBeTruthy()
    const inicial = await db.sesionActiva.findUniqueOrThrow({ where: { sessionId } })
    expect(inicial.expiresAt.getTime() - inicial.lastActive.getTime()).toBe(FOUR_HOURS)

    const actividadAnterior = new Date(Date.now() - 15 * 60000)
    const vence = new Date(actividadAnterior.getTime() + FOUR_HOURS)
    await db.sesionActiva.update({ where: { sessionId }, data: { lastActive: actividadAnterior, expiresAt: vence } })
    await page.reload()
    await waitForAuthenticatedShell(page)
    const poll = await page.evaluate(async () => (await fetch('/api/auth/session')).json())
    expect(poll.authStatus).toBe('valid')
    expect(poll.user.sessionId).toBe(sessionId)
    expect(await db.sesionActiva.findUniqueOrThrow({ where: { sessionId } })).toMatchObject({
      lastActive: actividadAnterior, expiresAt: vence,
    })

    // Playwright click es un gesto trusted; no simular con dispatchEvent.
    const renovacion = page.waitForResponse(r => r.url().endsWith('/api/session/activity') && r.request().method() === 'POST')
    await page.getByTestId('user-menu').click()
    expect((await renovacion).status()).toBe(200)
    const actual = await db.sesionActiva.findUniqueOrThrow({ where: { sessionId } })
    expect(actual.lastActive.getTime()).toBeGreaterThan(actividadAnterior.getTime())
    expect(actual.expiresAt.getTime() - actual.lastActive.getTime()).toBe(FOUR_HOURS)

    const vencida = new Date(Date.now() - 1000)
    await db.sesionActiva.update({ where: { sessionId }, data: { lastActive: new Date(vencida.getTime() - FOUR_HOURS), expiresAt: vencida } })
    await page.evaluate(async () => { void fetch('/api/auth/session') })
    await expect(page).toHaveURL(/\/login\?reason=expired/)
    expect(await db.sesionActiva.findUniqueOrThrow({ where: { sessionId } })).toMatchObject({ expiresAt: vencida })
  })
}
