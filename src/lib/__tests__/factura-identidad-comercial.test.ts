import { describe, expect, it } from 'vitest'
import { resolverIdentidadComercialFactura as resolver } from '../factura-identidad-comercial'

const tiendaA = { id: 'a', clienteId: 'titular', nombre: 'Los Pinos' }
const tiendaB = { id: 'b', clienteId: 'titular', nombre: 'El Sol' }
const factura = (negocioId: string | null, negocio = tiendaA) => ({
  clienteId: 'titular', negocioId,
  pedido: { clienteId: 'titular', negocioId: negocio.id, negocio },
})

describe('identidad comercial de factura #1328', () => {
  it('distingue dos negocios del mismo titular sin elegir por orden', () => {
    expect(resolver(factura('a'))).toEqual({ estado: 'NEGOCIO', negocioId: 'a', negocioNombre: 'Los Pinos' })
    expect(resolver(factura('b', tiendaB))).toEqual({ estado: 'NEGOCIO', negocioId: 'b', negocioNombre: 'El Sol' })
  })
  it('recupera una factura histórica sin negocioId solo desde el pedido verificable', () => {
    expect(resolver(factura(null))).toEqual({ estado: 'NEGOCIO', negocioId: 'a', negocioNombre: 'Los Pinos' })
  })
  it('no asigna un negocio a un pedido personal', () => {
    expect(resolver({ clienteId: 'titular', negocioId: null, pedido: {
      clienteId: 'titular', negocioId: null, negocio: null,
    } })).toEqual({ estado: 'PERSONAL' })
  })
  it('no muestra una tienda distinta incluso del mismo titular', () => {
    expect(resolver(factura('b'))).toEqual({ estado: 'REVISAR' })
  })
  it('no expone identidad de otro titular aunque tenga el mismo nombre comercial', () => {
    expect(resolver(factura(null, {...tiendaA, clienteId: 'otro'}))).toEqual({ estado: 'REVISAR' })
  })
  it('rechaza titular discordante y negocio faltante', () => {
    const f = factura('a')
    expect(resolver({...f, clienteId: 'otro'})).toEqual({ estado: 'REVISAR' })
    expect(resolver({...f, pedido: {...f.pedido, negocio: null}})).toEqual({ estado: 'REVISAR' })
  })
  it('rechaza una factura con negocio y pedido personal', () => {
    expect(resolver({ clienteId: 'titular', negocioId: 'a', pedido: {
      clienteId: 'titular', negocioId: null, negocio: null,
    } })).toEqual({ estado: 'REVISAR' })
  })
})

import { leerSeleccionCuentasFactura } from '../factura-identidad-comercial'
import { whereFacturaCuentas } from '../factura-cuentas-where'

describe('alcance explícito de consolidado #1328', () => {
  it('mantiene compatibilidad con enlaces históricos sin selector', () => {
    expect(leerSeleccionCuentasFactura(new URLSearchParams())).toEqual({ tipo: 'TODAS' })
  })
  it('permite solo titular personal, una tienda o varias', () => {
    expect(leerSeleccionCuentasFactura(new URLSearchParams('alcance=seleccion&personal=true'))).toEqual({
      tipo: 'SELECCION', negocioIds: [], personal: true,
    })
    const seleccion = leerSeleccionCuentasFactura(new URLSearchParams('alcance=seleccion&negocioId=a&negocioId=b&negocioId=a'))
    expect(seleccion).toEqual({ tipo: 'SELECCION', negocioIds: ['a', 'b'], personal: false })
    expect(whereFacturaCuentas('titular', seleccion)).toEqual({
      clienteId: 'titular', OR: [
        { clienteId: 'titular', pedido: { clienteId: 'titular', negocioId: 'a', negocio: { clienteId: 'titular', id: 'a' } }, OR: [{ negocioId: null }, { negocioId: 'a' }] },
        { clienteId: 'titular', pedido: { clienteId: 'titular', negocioId: 'b', negocio: { clienteId: 'titular', id: 'b' } }, OR: [{ negocioId: null }, { negocioId: 'b' }] },
      ],
    })
  })
  it.each(['alcance=seleccion','negocioId=a','alcance=todo&negocioId=a','alcance=seleccion&negocioId=','alcance=seleccion&personal=1'])('no amplía un alcance inválido a todas las cuentas: %s', query => {
    expect(() => leerSeleccionCuentasFactura(new URLSearchParams(query))).toThrow('SELECCION_CUENTAS_INVALIDA')
  })
})

import { agruparFacturasPorCuenta } from '../factura-identidad-comercial'
it('agrupa homónimos por ID, conserva los centavos y separa personal/revisión', () => {
  const a = { estado: 'NEGOCIO' as const, negocioId: 'a', negocioNombre: 'Los Pinos' }
  const b = { ...a, negocioId: 'b' }
  expect(agruparFacturasPorCuenta([
    { identidadComercial: a, debe: 12.52 },
    { identidadComercial: b, debe: 40 },
    { identidadComercial: a, debe: 12.51 },
    { identidadComercial: { estado: 'PERSONAL' as const }, debe: 5 },
    { identidadComercial: { estado: 'REVISAR' as const }, debe: 1 }
  ]).map(({ clave, debe }) => ({ clave, debe }))).toEqual([
    { clave: 'negocio:a', debe: 25.03 }, { clave: 'negocio:b', debe: 40 },
    { clave: 'personal', debe: 5 }, { clave: 'revisar', debe: 1 },
  ])
})
