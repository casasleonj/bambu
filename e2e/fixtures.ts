import { test, expect, request, type Page, type Cookie } from '@playwright/test'
import { execSync } from 'child_process'
import { resolve } from 'path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import type { fetchResilient } from '@/lib/fetch-resilient'
import type { syncWithServer } from '@/lib/db/sync'
import type { OfflineRequest, SyncQueueItem } from '@/lib/db/offline'

declare global {
  interface Window {
    __PLAYWRIGHT_TEST__?: boolean
    // Nunca seteado en la app real; algunos specs lo leen como fallback
    // defensivo (`window.__TEST_BASE_URL || ''`), que hoy siempre resuelve
    // a ''. Tipado para permitir la lectura sin any, no para implicar que
    // algo lo asigna.
    __TEST_BASE_URL?: string
    // Expuesto solo en contexto Playwright por connectivity-indicator.tsx
    // (guardado tras __PLAYWRIGHT_TEST__) — usado por los specs offline
    // para forzar fetchResilient/syncWithServer y leer las colas de Dexie
    // directamente vía page.evaluate().
    __bambu?: {
      fetchResilient: typeof fetchResilient
      syncWithServer: typeof syncWithServer
      getRequestQueue: () => Promise<OfflineRequest[]>
      getSyncQueue: () => Promise<SyncQueueItem[]>
      clearQueues: () => Promise<void>
    }
  }
}

export const BASE = process.env.PLAYWRIGHT_TEST_BASE_URL || 'http://localhost:3001'

// ─── Test Database Reset ─────────────────────────────────────────────────────

// #743 (fixtures independientes del orden): interruptor que convierte el reset en
// un no-op, para poder MEDIR qué specs dependen de verdad de una base limpia en
// vez de suponerlo. Con `E2E_SKIP_RESET=1` la suite corre sobre una base
// deliberadamente sucia: un spec que pasa así no necesitaba el reset y puede
// dejar de pagarlo; uno que falla sí lo necesita (o tiene una afirmación sobre
// estado global que conviene acotar).
//
// NO se usa en CI: sin la variable el comportamiento es exactamente el de antes.
export const SKIP_RESET = process.env.E2E_SKIP_RESET === '1'

function avisoResetOmitido(que: string) {
  if (!process.env.E2E_RESET_TRACE) return
  // Sólo con E2E_RESET_TRACE para no ensuciar el log normal: interesa cuando se
  // corre el experimento, no en cada corrida real.
  console.log(`[reset-omitido] ${que} (E2E_SKIP_RESET=1)`)
}

export function resetTestDatabase() {
  if (SKIP_RESET) return avisoResetOmitido('resetTestDatabase')
  const root = resolve(__dirname, '..')
  // Routed through reset-locked.ts (Postgres advisory lock) so that two
  // workers' beforeAll/beforeEach hooks never interleave their clean+seed
  // sequences. See prisma/reset-locked.ts for the full rationale.
  // stdio 'inherit' (#322): reset-locked.ts imprime solo lo relevante del reset
  // (`[reset] …`: contención de locks, tablas omitidas, errores y la duración).
  // El reporter `list` de Playwright vuelca ese stdout al log de CI; el `html`
  // no lo hace.
  execSync('npx tsx prisma/reset-locked.ts test', { cwd: root, stdio: 'inherit' })
}

// ─── Database Cleanup ────────────────────────────────────────────────────────

export function resetDatabase() {
  if (SKIP_RESET) return avisoResetOmitido('resetDatabase')
  const root = resolve(__dirname, '..')
  // Mismo motivo que resetTestDatabase() arriba (#322).
  execSync('npx tsx prisma/reset-locked.ts full', { cwd: root, stdio: 'inherit' })
}

// ─── Auth ────────────────────────────────────────────────────────────────────

const LOGIN_TIMEOUT = BASE.startsWith('http://localhost') ? 15000 : 60000

type Role = 'admin' | 'asistente' | 'contador' | 'repartidor'

// ─── Cleanup de páginas de sharedLoginAs ─────────────────────────────────────
//
// `sharedLoginAs(browser)` hace `browser.newPage()` — una página + contexto
// nuevos que Playwright NO cierra automáticamente (solo cierra los fixtures
// `page`/`context` built-in). Los specs del Hub lo llaman POR TEST, así que
// sin esto cada test filtra un contexto por el resto del run del worker
// (workers:1, serial). Para el test N°30+ hay ~30 Chromium contexts vivos en
// un runner de 2 vCPU que además corre Postgres/Redis/Next — presión de
// memoria que degrada hydration/render (doble-mount transitorio, timeouts).
//
// Este `afterEach` se registra al importar `test` desde este módulo, así que
// aplica a TODOS los specs. Playwright corre los afterEach en orden inverso
// de registro: como este módulo se importa primero, su hook corre ÚLTIMO
// (después de cualquier afterEach del propio spec, que todavía puede usar la
// página). Los specs de `sharedPageLogin` (patrón beforeAll + afterAll →
// p.close()) no pasan por acá.
const _sharedLoginPages = new Set<Page>()

test.afterEach(async () => {
  for (const p of _sharedLoginPages) {
    await p.close().catch(() => {})
  }
  _sharedLoginPages.clear()
})

const ROLE_CREDENTIALS: Record<Role, { user: string; pass: string }> = {
  admin: { user: 'admin', pass: 'admin123' },
  asistente: { user: 'asistente', pass: 'asist123' },
  contador: { user: 'contador', pass: 'cont123' },
  repartidor: { user: 'repartidor', pass: 'rep123' },
}

// ─── Per-worker auth cache ───────────────────────────────────────────────────
//
// Playwright workers are separate OS processes, so with workers>1 every test
// that logged in independently was a real POST to Auth.js's Credentials
// provider — hundreds of them, concurrently, which is what produced the
// intermittent CredentialsSignin/403s that pinned playwright.config.ts to
// workers:1. This follows Playwright's documented "reuse signed in state"
// pattern (playwright.dev/docs/auth): authenticate once per (worker, role)
// via a browser-less APIRequestContext, cache the resulting cookies to disk
// under /.auth (already gitignored), and inject them into each test's page
// context instead of re-authenticating. Cross-worker collisions on the same
// file are impossible (each worker uses its own file, suffixed by
// parallelIndex); same-worker races between two beforeAll hooks that want the
// same role concurrently are serialized by `inflightLogins`.
//
// Cached cookies can go stale independently of expiry: any resetDatabase()/
// resetTestDatabase() call — from ANY worker — truncates `SesionActiva`
// (and `User`), which invalidates every currently-active session
// cluster-wide (see AGENTS.md Known Issue #20). A cache that blindly trusted
// a same-worker file would silently 401 for the rest of that worker's run
// the moment any other worker resets the DB. `validateCachedCookies` checks
// liveness via a cheap GET (no bcrypt/Credentials load) before reuse and
// re-authenticates on a miss.
const AUTH_CACHE_DIR = resolve(__dirname, '..', '.auth')
const inflightLogins = new Map<string, Promise<Cookie[]>>()

function authCacheFile(role: Role, workerIndex: number): string {
  return resolve(AUTH_CACHE_DIR, `${role}-${workerIndex}.json`)
}

async function validateCachedCookies(cookies: Cookie[]): Promise<boolean> {
  const ctx = await request.newContext({ baseURL: BASE, storageState: { cookies, origins: [] } })
  try {
    // NOT /api/auth/session: empirically (scripts run against a local dev
    // server) that endpoint kept reporting a valid user from a JWT that
    // decodes fine even after resetDatabase() truncated SesionActiva —
    // it doesn't exercise this app's `sessionExists()` check in the jwt
    // callback. /api/config only calls requireAuth() (no role gate), so
    // it exercises the real auth path for all four roles and is cheap.
    const res = await ctx.get('/api/config')
    return res.ok()
  } catch {
    return false
  } finally {
    await ctx.dispose()
  }
}

async function liveRoleLogin(role: Role): Promise<Cookie[]> {
  const { user, pass } = ROLE_CREDENTIALS[role]
  const ctx = await request.newContext({ baseURL: BASE })
  try {
    const csrfRes = await ctx.get('/api/auth/csrf')
    const { csrfToken } = await csrfRes.json()
    await ctx.post('/api/auth/callback/credentials', {
      data: { csrfToken, username: user, password: pass, redirect: false, json: true },
    })
    return (await ctx.storageState()).cookies
  } finally {
    await ctx.dispose()
  }
}

async function getCachedRoleCookies(role: Role, workerIndex: number): Promise<Cookie[]> {
  const file = authCacheFile(role, workerIndex)
  const key = `${role}-${workerIndex}`

  if (existsSync(file)) {
    const cached = JSON.parse(readFileSync(file, 'utf-8')) as Cookie[]
    if (await validateCachedCookies(cached)) return cached
    // Stale — most likely another worker's resetDatabase()/resetTestDatabase()
    // wiped SesionActiva since this file was written. Fall through to a
    // fresh login below.
  }

  const existing = inflightLogins.get(key)
  if (existing) return existing

  const promise = (async () => {
    const cookies = await liveRoleLogin(role)
    mkdirSync(AUTH_CACHE_DIR, { recursive: true })
    writeFileSync(file, JSON.stringify(cookies))
    return cookies
  })()
  inflightLogins.set(key, promise)
  try {
    return await promise
  } finally {
    inflightLogins.delete(key)
  }
}

/**
 * Authenticates `page` as `role` using the per-worker cached session instead
 * of a live Credentials POST (see AUTH_CACHE_DIR above). Safe to call many
 * times per test/worker — only the first call per (worker, role) hits the
 * network.
 */
export async function applyCachedRoleAuth(page: Page, role: Role): Promise<void> {
  const workerIndex = test.info().parallelIndex
  const cookies = await getCachedRoleCookies(role, workerIndex)
  await page.context().addCookies(cookies)
}

export async function login(page: Page, user: string, pass: string) {
  await page.goto(`${BASE}/login`, { timeout: LOGIN_TIMEOUT })
  await page.fill('input[placeholder="Ingrese usuario"]', user)
  await page.fill('input[placeholder="Ingrese contraseña"]', pass)
  await page.click('button[type="submit"]')
  // Wait for navigation away from login page (any role-specific page).
  // Cold starts on Vercel Hobby can take >15s for the first auth callback.
  await page.waitForURL(/.*\/(dashboard|repartidor|reportes)/, { timeout: LOGIN_TIMEOUT })
}

export async function loginAlt(page: Page, user: string, pass: string) {
  // Fallback selector pattern
  await page.goto(`${BASE}/login`, { timeout: LOGIN_TIMEOUT })
  await page.fill('input[type="text"]', user)
  await page.fill('input[type="password"]', pass)
  await page.click('button:has-text("Ingresar")')
  await page.waitForURL(/.*dashboard/, { timeout: LOGIN_TIMEOUT })
}

// ─── Base Caja ───────────────────────────────────────────────────────────────

export async function handleBaseCaja(page: Page) {
  // Fast path: check localStorage first (works in all viewports, sidesteps
  // the mobile polling bug where sidebar `text=Caja base` is hidden).
  const bogotaDate = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
  const hasBaseInStorage = await page.evaluate((date) => {
    return !!localStorage.getItem(`baseDia_${date}`)
  }, bogotaDate).catch(() => false)
  if (hasBaseInStorage) return

  // If the sidebar already shows a base for today, the modal will not appear.
  const baseSetIndicator = page.locator('text=Caja base').first()
  if (await baseSetIndicator.isVisible({ timeout: 1000 }).catch(() => false)) return

  // Poll for modal to appear (cold dev-server API calls can take several seconds).
  // Reduced from 25→10 iterations (3s max vs 7.5s) since dev server is typically
  // warm after the first test navigation.
  const input = page.locator('#base-dia-input')
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(300)
    const count = await input.count()
    if (count > 0 && await input.isVisible().catch(() => false)) {
      try {
        await input.click()
        // Controlled React input: fill then dispatch input/change events to ensure state updates.
        await input.fill('100000')
        await input.evaluate((el: HTMLInputElement) => {
          el.dispatchEvent(new Event('input', { bubbles: true }))
          el.dispatchEvent(new Event('change', { bubbles: true }))
        })
        await page.waitForTimeout(200)
        // Wait for React controlled state to update and enable the submit button.
        const submitBtn = page.locator('button[type="submit"]').filter({ hasText: /Continuar|Guardar/ })
        await expect(submitBtn).toBeEnabled({ timeout: 3000 })
        await submitBtn.click()
        await page.waitForSelector('#base-dia-input', { state: 'detached', timeout: 5000 })
      } catch {
        // Modal may have been closed concurrently; ignore
      }
      return
    }
  }
}

/** Pre-block Base Caja modal by setting localStorage before page load */
export async function skipBaseCaja(page: Page) {
  const now = new Date()
  const utcDate = now.toISOString().split('T')[0]
  const bogotaDate = now.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })
  await page.addInitScript(({ dates }: { dates: string[] }) => {
    for (const date of dates) {
      localStorage.setItem(`baseDia_${date}`, '100000')
    }
    ;(window).__PLAYWRIGHT_TEST__ = true
  }, { dates: [utcDate, bogotaDate] })
}

const USERNAME_TO_ROLE: Record<string, Role> = {
  admin: 'admin',
  asistente: 'asistente',
  contador: 'contador',
  repartidor: 'repartidor',
}

/** #779: SSE sano mantiene conexiones abiertas. Playwright desaconseja
 * networkidle como señal de preparación; comprobar el shell autenticado.
 * Cada spec conserva sus propias aserciones de datos y acciones. */
export async function waitForAuthenticatedShell(page: Page) {
  await expect(page.getByTestId('user-menu')).toBeVisible()
  await expect(appMain(page)).toBeVisible()
}

async function prepareLogin(page: Page) {
  // #779: desmontar la sesión anterior antes de cambiar cookies. Sus
  // respuestas Auth.js pendientes no deben restaurar el usuario anterior.
  if (page.url() !== 'about:blank') {
    await page.goto(`${BASE}/api/health`, { waitUntil: 'domcontentloaded', timeout: LOGIN_TIMEOUT })
  }
  await page.context().clearCookies()
}

export async function fullLogin(page: Page, user = 'admin', pass = 'admin123') {
  await prepareLogin(page)
  await skipBaseCaja(page)

  const role = USERNAME_TO_ROLE[user]
  if (role) {
    // Worker-cached login: reuses the (worker, role) session instead of a
    // live Credentials POST. See applyCachedRoleAuth above.
    await applyCachedRoleAuth(page, role)
  } else {
    // Non-canonical credentials (e.g. one-off users): fall back to a real,
    // uncached CSRF login rather than guessing a role.
    await csrfLogin(page, user, pass)
  }

  // Navigate to dashboard to establish session cookie in the browser context.
  await page.goto(`${BASE}/dashboard`, { timeout: 15000 })
  await waitForAuthenticatedShell(page)

  await handleBaseCaja(page)
}

/** CSRF-based authentication — 3x faster than UI form filling. */
export async function csrfLogin(page: Page, user: string, pass: string) {
  const csrfRes = await page.request.get(`${BASE}/api/auth/csrf`)
  const { csrfToken } = await csrfRes.json()
  await page.request.post(`${BASE}/api/auth/callback/credentials`, {
    data: { csrfToken, username: user, password: pass, redirect: false, json: true },
  })
}

/**
 * Helper for shared-page-per-describe-block pattern.
 * Use in test.beforeAll to create a single authenticated page for all tests
 * in the block, eliminating redundant login calls.
 *
 * Usage:
 *   let p: Page
 *   test.beforeAll(async ({ browser }) => { p = await sharedPageLogin(browser) })
 *   test.afterAll(async () => { await p?.close() })
 *   test('name', async () => { await goto(p, '/page') })
 */
export async function sharedPageLogin(browser: { newPage: () => Promise<Page> }, user = 'admin', pass = 'admin123') {
  const page = await browser.newPage()
  await page.context().clearCookies()
  // El banner PWA "Instalar aplicación" (fixed bottom-0, z-40) intercepta
  // clicks sobre el FAB / elementos inferiores. addInitScript corre antes de
  // los scripts de la página en cada navegación → el banner nunca aparece.
  // Ningún spec lo prueba acá (ver e2e/fiado-status-ui, produccion-portal).
  await page.addInitScript(() => localStorage.setItem('pwa-install-banner-dismissed', 'true'))
  await page.goto(`${BASE}/login`, { timeout: 15000 })
  await page.evaluate(() => {
    localStorage.clear()
    localStorage.setItem('pwa-install-banner-dismissed', 'true')
  })
  await skipBaseCaja(page)
  const role = USERNAME_TO_ROLE[user]
  if (role) {
    await applyCachedRoleAuth(page, role)
  } else {
    await csrfLogin(page, user, pass)
  }
  await page.goto(`${BASE}/dashboard`, { timeout: 15000 })
  await waitForAuthenticatedShell(page)
  await handleBaseCaja(page)
  return page
}

export async function loginAs(page: Page, role: Role) {
  await prepareLogin(page)
  // El banner PWA "Instalar aplicación" (fixed bottom-0, z-40) queda TAPADO por
  // modales (`?openCliente=`) y barras inferiores (/cierre) de mayor z-index, y
  // `dismissInstallBanner` esperaba 30 s a poder pulsar su "X" (#397, #417).
  // Igual que en sharedLoginAs/sharedPageLogin: el banner nunca aparece.
  await page.addInitScript(() => localStorage.setItem('pwa-install-banner-dismissed', 'true'))
  await skipBaseCaja(page)
  await applyCachedRoleAuth(page, role)
  await page.goto(`${BASE}/dashboard`, { timeout: 15000 })
  await waitForAuthenticatedShell(page)
  await handleBaseCaja(page)
}

/** Role-aware shared page login. La página se cierra automáticamente al
 *  terminar el test (ver `_sharedLoginPages` / afterEach arriba). */
export async function sharedLoginAs(browser: { newPage: () => Promise<Page> }, role: Role) {
  const page = await browser.newPage()
  _sharedLoginPages.add(page)
  await page.context().clearCookies()
  // El banner PWA "Instalar aplicación" (fixed bottom-0, z-40) intercepta
  // clicks sobre el FAB / elementos inferiores. addInitScript corre antes de
  // los scripts de la página en cada navegación → el banner nunca aparece.
  // Ningún spec lo prueba acá (ver e2e/fiado-status-ui, produccion-portal).
  await page.addInitScript(() => localStorage.setItem('pwa-install-banner-dismissed', 'true'))
  await page.goto(`${BASE}/login`, { timeout: 15000 })
  await page.evaluate(() => {
    localStorage.clear()
    localStorage.setItem('pwa-install-banner-dismissed', 'true')
  })
  await skipBaseCaja(page)
  await applyCachedRoleAuth(page, role)
  await page.goto(`${BASE}/dashboard`, { timeout: 15000 })
  await waitForAuthenticatedShell(page)
  await handleBaseCaja(page)
  return page
}

// ─── UI Helpers ──────────────────────────────────────────────────────────────

/**
 * Scope de locators a `<main>` para los specs del Pedido Hub (V2).
 *
 * Por qué: con `NEXT_PUBLIC_PEDIDOS_V2=true` la ruta `/pedidos` tiene un
 * `loading.tsx`, que envuelve el segmento en un `<Suspense>`. Cuando la query
 * de `page.tsx` es lenta (runner de CI: 2 vCPU + Postgres + Redis + Next en la
 * misma máquina) el boundary no resuelve en el primer flush, así que React 19
 * streamea el HTML resuelto dentro de un `<div hidden id="S:n">` — hermano de
 * `<main>`, FUERA de él — y luego lo intercambia a su lugar con un script
 * `$RC(...)`. Mientras dura ese swap (sub-frame local, cientos de ms en CI) el
 * árbol del Hub existe DOS veces en el DOM y `page.getByTestId('pedido-hub' |
 * 'fab-main' | 'faceta-habituales' | ...)` matchea 2 elementos → strict mode
 * violation. Verificado en el DOM snapshot de un trace de CI: la copia vive en
 * `<body> > <div hidden id="S:1">`, nunca dentro de `<main>`.
 *
 * No es un bug de producto: el árbol real (dentro del único `<main>`) siempre
 * es uno solo. Scopear los locators a `<main>` selecciona determinísticamente
 * la instancia real y descarta la copia de streaming.
 */
export function appMain(page: Page) {
  return page.locator('main')
}

export async function waitForToast(page: Page, text: string, type: 'success' | 'error' = 'success') {
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: text })
  await expect(toast).toBeVisible({ timeout: 10000 })
  if (type === 'error') {
    await expect(toast).toHaveAttribute('data-type', 'error')
  }
}

export async function clickButton(page: Page, text: string) {
  await page.locator(`button:has-text("${text}")`).first().click()
}

export async function fillInput(page: Page, selector: string, value: string) {
  const input = page.locator(selector).first()
  await input.clear()
  await input.fill(value)
}

export async function selectOption(page: Page, selector: string, value: string) {
  await page.locator(selector).first().selectOption(value)
}

export async function getText(page: Page, selector: string): Promise<string> {
  return page.locator(selector).first().textContent() as Promise<string>
}

export async function isDisabled(page: Page, selector: string): Promise<boolean> {
  return page.locator(selector).first().isDisabled()
}

export async function isVisible(page: Page, selector: string): Promise<boolean> {
  return page.locator(selector).first().isVisible()
}

export async function countElements(page: Page, selector: string): Promise<number> {
  return page.locator(selector).count()
}

// ─── Mobile Viewport ─────────────────────────────────────────────────────────

export async function setMobileViewport(page: Page) {
  await page.setViewportSize({ width: 375, height: 667 })
}

export async function checkTouchTargets(page: Page, minSize = 44) {
  const buttons = page.locator('button, [role="button"], a, input[type="submit"]')
  const count = await buttons.count()
  const failures: string[] = []
  for (let i = 0; i < Math.min(count, 20); i++) {
    const box = await buttons.nth(i).boundingBox()
    if (box) {
      if (box.width < minSize || box.height < minSize) {
        failures.push(`Button ${i}: ${box.width}x${box.height} (min: ${minSize}x${minSize})`)
      }
    }
  }
  if (failures.length > 0) {
    throw new Error(`Touch targets too small:\n${failures.join('\n')}`)
  }
}

export async function checkHorizontalOverflow(page: Page) {
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth)
  const clientWidth = await page.evaluate(() => document.documentElement.clientWidth)
  if (scrollWidth > clientWidth + 2) {
    throw new Error(`Horizontal overflow: scrollWidth=${scrollWidth}, clientWidth=${clientWidth}`)
  }
}

// ─── Date Helpers ────────────────────────────────────────────────────────────

export function getUniqueFutureDate(offsetDays: number = 0): string {
  const date = new Date()
  date.setDate(date.getDate() + 1 + offsetDays)
  return date.toISOString().split('T')[0]
}

// ─── Navigation ──────────────────────────────────────────────────────────────

export async function goto(page: Page, path: string) {
  // Cold dev-server compiles can take >60s on the first navigation;
  // give the page load enough headroom before the test timeout kicks in.
  await page.goto(`${BASE}${path}`, { timeout: 120000 })
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(500)
  await handleBaseCaja(page)
  await dismissInstallBanner(page)
}

export async function dismissInstallBanner(page: Page) {
  const closeBtn = page.locator('[aria-label="Cerrar banner de instalación"]').first()
  if (await closeBtn.isVisible().catch(() => false)) {
    // Mejor esfuerzo: si algo lo tapa, no hay que gastar el timeout del test.
    await closeBtn.click({ timeout: 3000 }).catch(() => {})
  }
}

/**
 * Opens the "Nuevo Pedido" (Pedido con Envío) form via the FAB speed-dial.
 * Assumes the page is already on /pedidos and loaded. The old direct
 * `button:has-text("+ Nuevo Pedido")` open button was replaced by this FAB
 * (`data-testid="fab-main"` -> `data-testid="fab-pedido-envio"`).
 */
export async function openFabPedidoEnvio(page: Page) {
  // Defensive re-check: under heavy CI load a SessionProvider poll can
  // race checkBaseDia() and reopen the Base Caja modal (React state, not
  // localStorage) moments after the caller's own handleBaseCaja() call
  // resolved, leaving its backdrop (fixed inset-0 bg-black/50) intercepting
  // the FAB click. handleBaseCaja()'s localStorage fast-path would no-op
  // here (the value was already persisted by the earlier dismissal), so
  // check the DOM directly instead of relying on that cache.
  const baseDiaInput = page.locator('#base-dia-input')
  if (await baseDiaInput.isVisible({ timeout: 500 }).catch(() => false)) {
    await baseDiaInput.click()
    await baseDiaInput.fill('100000')
    await baseDiaInput.evaluate((el: HTMLInputElement) => {
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const submitBtn = page.locator('button[type="submit"]').filter({ hasText: /Continuar|Guardar/ })
    await expect(submitBtn).toBeEnabled({ timeout: 3000 }).catch(() => {})
    await submitBtn.click().catch(() => {})
    await page.waitForSelector('#base-dia-input', { state: 'detached', timeout: 5000 }).catch(() => {})
  }
  await dismissInstallBanner(page)
  // .first(): observed in CI as a transient strict-mode violation
  // (getByTestId('fab-main') resolving to 2 elements, one hidden) — same
  // class of flake fixed for the Base Caja modal buttons in #58.
  const fabMain = page.getByTestId('fab-main').first()
  await expect(fabMain).toBeVisible({ timeout: 5000 })
  await fabMain.click()
  const fabPedido = page.getByTestId('fab-pedido-envio').first()
  await expect(fabPedido).toBeVisible({ timeout: 5000 })
  await fabPedido.click()
}

/**
 * On mobile viewports the sidebar `<aside>` (nav items + "Cerrar Sesión")
 * is not rendered in the DOM until the hamburger button is tapped; on
 * desktop it's always in the DOM. Call this before asserting on/clicking
 * sidebar content so the same test works on both `chromium` and
 * `chromium-mobile` projects.
 */
export async function openSidebarIfMobile(page: Page) {
  // #779: SSR empieza como móvil incluso en PC. Esperar el control que
  // corresponde al viewport evita pulsar un botón que cambia al hidratar.
  const desktop = await page.evaluate(() => window.matchMedia('(min-width: 768px)').matches)
  const toggle = page.getByRole('button', {
    name: desktop ? 'Colapsar/expandir menú' : 'Abrir menú', exact: true,
  })
  await expect(toggle).toBeVisible()
  if (!desktop) {
    await toggle.click()
  }
}

// Selector de contenedor responsive: vista mobile (`md:hidden`) o desktop
// (`hidden md:block`) según el ancho del viewport. Los componentes duplican
// textos en ambas vistas (display:none en la inactiva); scoping con .first()
// o con un solo data-testid rompe en uno de los dos proyectos de Playwright
// (AGENTS.md #24).
export function responsiveContainer(page: Page, mobileTestId: string, desktopTestId: string) {
  const width = page.viewportSize()?.width ?? 1280
  return width < 768 ? page.getByTestId(mobileTestId) : page.getByTestId(desktopTestId)
}

// ─── API Helpers ─────────────────────────────────────────────────────────────

/**
 * #1183 — el cierre exige los tres conteos del Reporte Jefes (tubulares de agua y de hielo, reempaques de agua).
 * Los E2E que cierran un día por otros motivos los mandan en 0; los que prueban los conteos mandan los suyos.
 */
export const CONTEOS_REPORTE_E2E = { tubularesAgua: 0, tubularesHielo: 0, reempaquesAgua: 0 } as const

export function conConteosReporte<T>(body: T): T | (Record<string, unknown> & { conteosReporte: unknown }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body
  return { conteosReporte: CONTEOS_REPORTE_E2E, ...(body as Record<string, unknown>) }
}

/** #1183 — escribe los tres conteos del Reporte Jefes en la pantalla de cierre (como una persona). */
export async function llenarConteosReporte(page: Page, valores: { tubularesAgua?: string; tubularesHielo?: string; reempaquesAgua?: string } = {}) {
  await page.getByTestId('conteo-tubularesAgua').fill(valores.tubularesAgua ?? '0')
  await page.getByTestId('conteo-tubularesHielo').fill(valores.tubularesHielo ?? '0')
  await page.getByTestId('conteo-reempaquesAgua').fill(valores.reempaquesAgua ?? '0')
}

export async function apiPost(page: Page, path: string, data: unknown) {
  return page.request.post(`${BASE}${path}`, { data })
}

/**
 * #688 — el cierre exige la base de caja de ESA fecha (Config `BASE_DIA_<fecha>`). La registra por la misma API que usa
 * «Caja base»; los E2E que cierran o muestran un día la llaman antes, con el mismo valor que envían en `baseDia`.
 */
export async function registrarBaseDia(page: Page, fecha: string, valor = 100000) {
  const res = await apiPost(page, '/api/config', { clave: `BASE_DIA_${fecha}`, valor: String(valor) })
  if (!res.ok()) throw new Error(`No se pudo registrar la base de caja de ${fecha}: ${res.status()}`)
}

export async function apiGet(page: Page, path: string) {
  return page.request.get(`${BASE}${path}`)
}

export async function apiPut(page: Page, path: string, data: unknown) {
  return page.request.put(`${BASE}${path}`, { data })
}

export async function apiPatch(page: Page, path: string, data: unknown) {
  return page.request.patch(`${BASE}${path}`, { data })
}

export async function apiDelete(page: Page, path: string) {
  return page.request.delete(`${BASE}${path}`)
}

export async function closeAllEmbarques(page: Page) {
  const res = await apiGet(page, '/api/embarques?estado=ABIERTO&all=true')
  const body = await res.json()
  const embarques = body.embarques || []
  for (const embarque of embarques) {
    await apiPost(page, `/api/embarques/${embarque.id}/cerrar`, {})
  }
}

// ─── Entity Creators (via API) ───────────────────────────────────────────────

export async function createCliente(page: Page, data?: Partial<{
  nombre: string; telefono: string; direccion: string; barrio: string
}>) {
  const res = await apiPost(page, '/api/clientes', {
    nombre: data?.nombre || `Cliente Test ${Date.now()}`,
    telefono: data?.telefono || `3${String(Date.now()).slice(-9)}`,
    direccion: data?.direccion || 'Calle Test 123',
    barrio: data?.barrio || 'Centro',
  })
  return res.json()
}

export async function createClienteFull(page: Page, data: {
  nombre: string
  telefono: string
  apellido?: string
  fuente?: string
  barrio?: string
  direccion?: string
  linkUbicacion?: string
  preciosEspeciales?: string
  notas?: string
  limitePedidosFiados?: number
}) {
  const res = await apiPost(page, '/api/clientes', data)
  return res.json()
}

export async function createNegocio(page: Page, data: {
  clienteId: string
  nombre: string
  tipoNegocio?: string
  direccion?: string
  barrio?: string
  referencia?: string
  linkUbicacion?: string
  horaApertura?: string
  rutaId?: string | null
  habAgua?: boolean
  habHielo?: boolean
}) {
  const res = await apiPost(page, '/api/negocios', {
    clienteId: data.clienteId,
    nombre: data.nombre,
    tipoNegocio: data.tipoNegocio,
    direccion: data.direccion,
    barrio: data.barrio,
    referencia: data.referencia,
    linkUbicacion: data.linkUbicacion,
    horaApertura: data.horaApertura,
    rutaId: data.rutaId ?? null,
    habAgua: data.habAgua ?? true,
    habHielo: data.habHielo ?? true,
  })
  return res.json()
}

export async function setupClienteWithPedidos(page: Page, count: number = 3) {
  const c = await createCliente(page)
  for (let i = 0; i < count; i++) {
    await apiPost(page, '/api/pedidos', {
      clienteId: c.cliente.id,
      canal: 'DOMICILIO',
      entregado: true,
      items: [{ producto: 'PACA_AGUA', cantidad: i + 1 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 5000 * (i + 1) }],
    })
  }
  return c
}

export async function createTrabajador(page: Page, data?: Partial<{
  nombre: string; rol: string; tipoPago: string; usaMoto: boolean; capacidadKg: number
}>) {
  const tipoPago = data?.tipoPago || 'COMISION'
  const wantsComision = tipoPago === 'COMISION' || tipoPago === 'MIXTO'
  const res = await apiPost(page, '/api/trabajadores', {
    nombre: data?.nombre || `Repartidor Test ${Date.now() % 10000}`,
    rol: data?.rol || 'REPARTIDOR',
    tipoPago,
    usaMoto: data?.usaMoto ?? wantsComision,
    capacidadKg: data?.capacidadKg ?? (wantsComision ? 500 : 0),
    comPacaAgua: wantsComision ? 500 : 0,
    comPacaHielo: wantsComision ? 300 : 0,
    comBotellon: wantsComision ? 200 : 0,
    comRepartAgua: (data?.usaMoto ?? wantsComision) ? 500 : 0,
    comRepartHielo: (data?.usaMoto ?? wantsComision) ? 300 : 0,
    comRepartBotellon: (data?.usaMoto ?? wantsComision) ? 200 : 0,
  })
  return res.json()
}

export async function createPedido(page: Page, data?: Partial<{
  clienteId: string; canal: string; entregado: boolean
  pacaAgua: number; pacaHielo: number
  pagoMetodo: string; pagoMonto: number
}>) {
  const items = []
  if ((data?.pacaAgua ?? 1) > 0) items.push({ producto: 'PACA_AGUA', cantidad: data?.pacaAgua ?? 1 })
  if ((data?.pacaHielo ?? 0) > 0) items.push({ producto: 'PACA_HIELO', cantidad: data?.pacaHielo ?? 0 })
  if (items.length === 0) items.push({ producto: 'PACA_AGUA', cantidad: 1 })
  const clienteId = data?.clienteId || 'CONSUMIDOR_FINAL'
  // Una venta anónima no puede quedar con saldo (DEUDOR_REQUERIDO): sin
  // pago explícito se paga completa en efectivo. El excedente sobre el total
  // es cambio y no se persiste (HUB_REVISION_INTEGRAL §11).
  const pagos = data?.pagoMetodo
    ? [{ metodo: data.pagoMetodo, monto: data.pagoMonto ?? 5000 }]
    : clienteId === 'CONSUMIDOR_FINAL'
      ? [{ metodo: 'EFECTIVO', monto: 1_000_000 }]
      : []
  const res = await apiPost(page, '/api/pedidos', {
    clienteId,
    canal: data?.canal || 'PUNTO',
    entregado: data?.entregado ?? true,
    items,
    pagos,
  })
  return res.json()
}

export async function createEmbarque(
  page: Page, trabajadorId: string,
  carga: number | Array<{ producto: string; cargadas: number }> = 1,
) {
  const res = await apiPost(page, '/api/embarques', {
    trabajadorId,
    horaSalida: '08:00',
    carga: typeof carga === 'number' ? [{ producto: 'PACA_AGUA', cargadas: carga }] : carga,
  })
  expect(res.status(), 'crear embarque: ' + await res.text()).toBe(201)
  return res.json()
}

export async function createProveedor(page: Page) {
  const res = await apiPost(page, '/api/proveedores', {
    nombre: `Proveedor Test ${Date.now() % 10000}`,
    telefono: `3${String(Date.now()).slice(-9)}`,
  })
  return res.json()
}

export async function createInsumo(page: Page) {
  const res = await apiPost(page, '/api/insumos', {
    nombre: `Insumo Test ${Date.now() % 10000}`,
    unidad: 'UNIDAD',
    stock: 100,
    stockMin: 10,
    precioUnit: 5000,
  })
  return res.json()
}

// ─── Get first from list ─────────────────────────────────────────────────────

export async function getFirstCliente(page: Page) {
  const res = await apiGet(page, '/api/clientes')
  const body = await res.json()
  return body.clientes?.[0]
}

export async function getFirstTrabajador(page: Page) {
  const res = await apiGet(page, '/api/trabajadores')
  const body = await res.json()
  return body.trabajadores?.[0]
}

export async function getFirstFacturaConSaldo(page: Page) {
  const res = await apiGet(page, '/api/facturas')
  const body = await res.json()
  return body.facturas?.find((f: { saldo: number | string }) => Number(f.saldo) > 0)
}

// ─── Produccion Helpers ──────────────────────────────────────────────────────

export async function createSellador(page: Page, data?: Partial<{
  nombre: string; tipoPago: string
}>) {
  const wantsComision = data?.tipoPago !== 'FIJO'
  const res = await apiPost(page, '/api/trabajadores', {
    nombre: data?.nombre || `Sellador Test ${Date.now() % 10000}`,
    rol: 'SELLADOR',
    tipoPago: data?.tipoPago || 'COMISION',
    usaMoto: false,
    comPacaAgua: wantsComision ? 500 : 0,
    comPacaHielo: wantsComision ? 300 : 0,
    comBotellon: wantsComision ? 200 : 0,
    salarioFijo: data?.tipoPago === 'FIJO' || data?.tipoPago === 'MIXTO' ? 50000 : 0,
  })
  return res.json()
}

export async function getSellador(page: Page) {
  const res = await apiGet(page, '/api/trabajadores?rol=SELLADOR&activo=true')
  const body = await res.json()
  return body.trabajadores?.[0]
}

// ─── Stock sintético por test ────────────────────────────────────────────────

/**
 * Los tests E2E del mismo shard comparten BD y otras specs cargan embarques
 * antes. Desde #1298 un embarque cerrado ya no devuelve su carga al almacén,
 * así que el stock real del día se agota según el orden de ejecución. Para las
 * specs que prueban otra cosa (acciones del detalle, ledger físico), cada test
 * fija un stock estimado alto y al terminar restaura el anterior. La
 * validación real de stock sigue activa. Llamar dentro del `describe` o a nivel
 * de archivo.
 */
export function usarStockSintetico(stock: { agua: number; hielo: number; botellon: number } = { agua: 10000, hielo: 1000, botellon: 100 }) {
  let stockAnterior: { agua: number; hielo: number; botellon?: number } | null | undefined

  test.beforeEach(async ({ page }) => {
    await loginAs(page, 'admin')
    stockAnterior = undefined
    const lectura = await page.request.get(`${BASE}/api/stock-estimado`)
    expect(lectura.ok(), `GET stock estimado: HTTP ${lectura.status()} ${await lectura.text()}`).toBe(true)
    const anterior = (await lectura.json()) as { estimado: typeof stockAnterior }
    stockAnterior = anterior.estimado
    const preparacion = await apiPost(page, '/api/stock-estimado', stock)
    expect(preparacion.ok(), `Preparar stock E2E: HTTP ${preparacion.status()} ${await preparacion.text()}`).toBe(true)
  })

  test.afterEach(async ({ page }) => {
    if (stockAnterior === undefined) return
    await loginAs(page, 'admin')
    const restauracion = stockAnterior === null
      ? await page.request.delete(`${BASE}/api/stock-estimado`)
      : await apiPost(page, '/api/stock-estimado', {
          agua: stockAnterior.agua,
          hielo: stockAnterior.hielo,
          botellon: stockAnterior.botellon ?? 0,
        })
    expect(restauracion.ok(), `Restaurar stock E2E: HTTP ${restauracion.status()} ${await restauracion.text()}`).toBe(true)
    stockAnterior = undefined
  })
}

// ─── Re-export for convenience ───────────────────────────────────────────────

export { test, expect }
