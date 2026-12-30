import { test, expect } from '@playwright/test'
import { prisma } from '../../fixtures-paranoid'
import type { OfflineRequest } from '../../../src/lib/db/offline'
import { setupEmbarque, clearOfflineDb, abrirRepartidor, guardarVentaLibreOffline, sincronizar } from './helpers'

test.describe('M7 multiple request order', () => {
  test.beforeEach(async ({ page }) => {
    await setupEmbarque(page)
  })

  test.afterEach(async ({ page }) => {
    await clearOfflineDb(page)
  })

  test('dos ventas offline se sincronizan en orden FIFO', async ({ page }) => {
    await abrirRepartidor(page)

    const requests: string[] = []
    await page.route('/api/pedidos/venta-libre', async route => {
      requests.push(route.request().postData() || '')
      await route.continue()
    })

    for (const monto of ['2800', '5600']) {
      await guardarVentaLibreOffline(page, monto)
    }

    const pendientes=(await page.evaluate(()=>window.__bambu!.getRequestQueue())) as OfflineRequest[]
    expect(pendientes).toHaveLength(2)
    const ids=pendientes.map(p=>p.offlineId)
    expect(new Set(ids).size).toBe(2)
    expect(pendientes.every(p=>p.ownerId===pendientes[0].ownerId && Boolean(p.ownerId))).toBe(true)
    for(const id of ids)expect(await prisma.pedido.count({where:{offlineId:id}})).toBe(0)
    await sincronizar(page)

    expect(requests.map(r=>JSON.parse(r).offlineId)).toEqual(ids)
    await expect.poll(async()=>prisma.pedido.count({where:{offlineId:{in:ids}}})).toBe(2)
    for(const id of ids) {
      const pedido=await prisma.pedido.findUniqueOrThrow({where:{offlineId:id}})
      expect(await prisma.pago.count({where:{pedidoId:pedido.id}})).toBe(1)
      expect(Number(pedido.saldo)).toBe(0)
    }
  })
})
