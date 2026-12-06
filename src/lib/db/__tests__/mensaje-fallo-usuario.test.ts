import { describe, expect, it } from 'vitest'
import { MENSAJE_FALLO_GENERICO, leerBorradorVentaLibre, mensajeFalloParaUsuario } from '../mensaje-fallo-usuario'

describe('mensajeFalloParaUsuario', () => {
  it('traduce el rechazo por pago parcial de cliente anónimo a lenguaje claro', () => {
    const texto = mensajeFalloParaUsuario('Cliente no verificado/anónimo debe pagar completo')
    expect(texto).toContain('cobrar el total completo')
    expect(texto).not.toMatch(/anónimo|verificado/i)
  })

  it('traduce el rechazo por precio bajo el mínimo', () => {
    const texto = mensajeFalloParaUsuario('Hay precios por debajo del mínimo de venta. Corrige el precio para guardar el pedido.')
    expect(texto).toContain('mínimo permitido')
  })

  it('usa un mensaje genérico para motivos desconocidos o HTTP', () => {
    expect(mensajeFalloParaUsuario('HTTP 500')).toBe(MENSAJE_FALLO_GENERICO)
    expect(mensajeFalloParaUsuario('el servidor no devolvió el embarque')).toBe(MENSAJE_FALLO_GENERICO)
  })
})

describe('leerBorradorVentaLibre', () => {
  const cuerpo = JSON.stringify({
    clienteId: 'CONSUMIDOR_FINAL',
    items: [{ producto: 'PACA_AGUA', cantidad: 2 }],
    pagos: [{ metodo: 'EFECTIVO', monto: 1000 }],
    obs: 'portón azul',
    fotoEntrega: 'data:image/jpeg;base64,AAA',
  })

  it('reconstruye cantidades, pagos, observación y foto', () => {
    expect(leerBorradorVentaLibre(cuerpo)).toEqual({
      clienteId: 'CONSUMIDOR_FINAL',
      cantidades: { PACA_AGUA: 2 },
      pagos: [{ metodo: 'EFECTIVO', monto: 1000 }],
      obs: 'portón azul',
      fotoEntrega: 'data:image/jpeg;base64,AAA',
    })
  })

  it('devuelve null si el cuerpo no es JSON válido o no tiene la forma esperada', () => {
    expect(leerBorradorVentaLibre('no es json')).toBeNull()
    expect(leerBorradorVentaLibre(JSON.stringify({ clienteId: 'X', items: 'mal', pagos: [] }))).toBeNull()
  })
})
