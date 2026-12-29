import { test, expect } from '@playwright/test'
import { prisma } from '../../fixtures-paranoid'
import type { OfflineRequest } from '../../../src/lib/db/offline'
import { setupEmbarque, clearOfflineDb, abrirRepartidor, guardarVentaLibreOffline, sincronizar } from './helpers'

test.describe('M7 offline venta libre sync', () => {
  test.beforeEach(async ({ page }) => {
    await setupEmbarque(page)
  })

  test.afterEach(async ({ page }) => {
    await clearOfflineDb(page)
  })

  test('crea venta offline en repartidor, espera a online y sincroniza', async ({ page }) => {
    await abrirRepartidor(page)
    await guardarVentaLibreOffline(page)
    const [venta]=((await page.evaluate(()=>window.__bambu!.getRequestQueue())) as OfflineRequest[])
    expect(venta?.offlineId).toBeTruthy()
    expect(venta?.ownerId).toBeTruthy()
    expect(await prisma.pedido.count({where:{offlineId:venta.offlineId}})).toBe(0)

    // En offline el botón de sync permanece deshabilitado
    await expect(page.getByTestId('btn-sync-repartidor').first()).toBeDisabled()

    await sincronizar(page)
    await expect(page.getByTestId('btn-sync-repartidor').first()).toBeDisabled()

    // Verificar que la cola se vació
    const queue = await page.evaluate(async () => {
      return await window.__bambu!.getRequestQueue()
    })
    expect(queue.length).toBe(0)
    const guardada=await prisma.pedido.findUniqueOrThrow({where:{offlineId:venta.offlineId}})
    expect(Number(guardada.saldo)).toBe(0)
    expect(await prisma.pago.count({where:{pedidoId:guardada.id}})).toBe(1)
    await expect(page.getByTestId('failed-sync-counter')).toHaveCount(0)
  })
})
