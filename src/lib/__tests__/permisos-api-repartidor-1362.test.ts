import { describe, it, expect } from 'vitest'
import { readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { accesoApiRepartidor } from '@/lib/permisos-api-repartidor'

describe('#1362 contrato API operativo de Mi Ruta', () => {
  it('ninguna ruta estática administrativa hermana de [id] queda abierta por regex', () => {
    const directorio=join(process.cwd(),'src/app/api/embarques')
    for(const d of readdirSync(directorio,{withFileTypes:true})) {
      if(!d.isDirectory()||d.name.startsWith('[')||!existsSync(join(directorio,d.name,'route.ts')))continue
      expect(accesoApiRepartidor('/api/embarques/'+d.name,'GET'),d.name).toBe(false)
      expect(accesoApiRepartidor('/api/embarques/'+d.name,'POST'),d.name).toBe(false)
    }
  })
  it.each([
    ['GET', '/api/embarques'], ['GET', '/api/embarques/embA'],
    ['GET', '/api/embarques/embA/botellones'], ['POST', '/api/embarques/embA/botellones'],
    ['GET', '/api/embarques/embA/optimizar-orden'], ['POST', '/api/embarques/embA/optimizar-orden'],
    ['POST', '/api/pedidos/pedA/entrega'], ['GET', '/api/pedidos/pedA/entrega/deudas'],
    ['POST', '/api/pedidos/pedA/extra-ruta/preview'], ['POST', '/api/pedidos/venta-libre'],
    ['POST', '/api/gps-track'], ['POST', '/api/push/subscribe'],
    ['GET', '/api/trabajadores/propio/deudas-pendientes'], ['HEAD', '/api/trabajadores/propio/deudas-pendientes'],
    ['GET', '/api/realtime'], ['GET', '/api/push/vapid-public-key'], ['DELETE', '/api/push/unsubscribe'],
  ])('permite %s %s, sujeto a autorización del handler', (method, path) => {
    expect(accesoApiRepartidor(path, method)).toBe(true)
  })
  it.each([
    ['POST', '/api/embarques'], ['GET', '/api/embarques/stats'],
    ['GET', '/api/embarques/embB/cerrar'], ['POST', '/api/embarques/embB/cerrar'],
    ['GET', '/api/embarques/embB.json'], ['DELETE', '/api/embarques/embB'],
    ['GET', '/api/pedidos'], ['GET', '/api/pedidos/pedA'],
    ['POST', '/api/pedidos/pedA/corregir-precio'], ['POST', '/api/pedidos/pedA/enviar'],
    ['GET', '/api/rutas'], ['GET', '/api/clientes'], ['POST', '/api/clientes/quick'], ['GET', '/api/productos/configs'],
    ['GET', '/api/trabajadores'], ['GET', '/api/trabajadores/deudas-resumen'],
    ['GET', '/api/trabajadores/propio'], ['POST', '/api/trabajadores/propio/deudas-pendientes'],
    ['GET', '/api/users'], ['GET', '/api/caja'],
    ['GET', '/api/nomina'], ['POST', '/api/push/unsubscribe'],
  ])('rechaza %s %s', (method, path) => {
    expect(accesoApiRepartidor(path, method)).toBe(false)
  })
})
