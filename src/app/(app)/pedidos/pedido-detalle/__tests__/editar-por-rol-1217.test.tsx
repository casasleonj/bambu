// @tests #1217 — «Editar» del pedido solo se ofrece a los roles que `PUT /api/pedidos/[id]` acepta
// (ADMIN y ASISTENTE). Antes el Contador lo veía, abría el formulario y el servidor respondía 403.
// No cambia ningún permiso: la UI deja de ofrecer lo que el servidor ya rechaza.
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { readFileSync } from 'fs'
import { join } from 'path'
import { accionesDetalle } from '../derive-detalle'
import { PedidoDetalle } from '../pedido-detalle'
import { canEditPedidos } from '@/lib/permissions'
import { ROLES } from '@/lib/constants'
import type { Pedido } from '../../pedidos-client/types'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }))
vi.mock('@/components/correccion-precio/correccion-precio-panel', () => ({ CorreccionPrecioPanel: () => null }))
vi.mock('@/components/reduccion-comercial/reduccion-comercial-panel', () => ({ ReduccionComercialPanel: () => null }))
vi.mock('@/components/saldo-favor/saldo-favor-historial', () => ({ SaldoFavorHistorial: () => null }))
vi.mock('@/components/pedido-cliente-display', () => ({ PedidoClienteDisplay: () => null }))

const pendiente = {
  id: 'ped1', numero: 3, clienteId: 'c1', nombreCli: 'Cliente C', telefonoCli: '300', zonaCli: 'Z', barrioCli: 'B',
  tipo: 'DOMICILIO', canal: 'DOMICILIO', estado: 'PENDIENTE', origen: 'PEDIDO', estadoEntrega: 'PENDIENTE', estadoPago: 'PENDIENTE',
  total: 12000, totalPagado: 0, saldo: 12000, exigible: 0, fecha: '2026-11-24T15:00:00Z', createdAt: '2026-11-24T15:00:00Z',
  items: [{ producto: 'PACA_AGUA', cantPedido: 6, cantEntrega: 0, precio: 2000, subtotal: 12000 }], pagosDetalle: [],
} as unknown as Pedido

const props = (userRole: string | null) => ({
  pedido: pendiente, preciosActuales: {}, updatingId: null, userRole, estadoBadge: null, canalBadge: null, onClose: vi.fn(), onAccion: vi.fn(),
})

describe('#1217 · canEditPedidos: misma regla que PUT /api/pedidos/[id]', () => {
  it('ADMIN y ASISTENTE sí; CONTADOR, REPARTIDOR, SELLADOR, sin rol o desconocido no', () => {
    expect(canEditPedidos(ROLES.ADMIN)).toBe(true)
    expect(canEditPedidos(ROLES.ASISTENTE)).toBe(true)
    for (const r of [ROLES.CONTADOR, ROLES.REPARTIDOR, ROLES.SELLADOR, null, undefined, 'OTRO']) expect(canEditPedidos(r)).toBe(false)
  })

  it('el PUT sigue exigiendo exactamente ADMIN y ASISTENTE (si cambia, revisar esta regla)', () => {
    const ruta = readFileSync(join(process.cwd(), 'src/app/api/pedidos/[id]/route.ts'), 'utf-8')
    const put = ruta.slice(ruta.indexOf('export async function PUT'), ruta.indexOf('export async function DELETE'))
    expect(put).toContain('requireRole([ROLES.ADMIN, ROLES.ASISTENTE], authResult)')
  })
})

describe('#1217 · accionesDetalle según si el rol puede editar', () => {
  it('PENDIENTE sin permiso de editar: Enviar y Cancelar, sin Editar', () => {
    const a = accionesDetalle('PENDIENTE', null, { puedeEditar: false })
    expect(a.primaria?.key).toBe('enviar')
    expect(a.secundarias.map((x) => x.key)).toEqual(['cancelar'])
  })

  it('PENDIENTE con permiso: igual que antes (Editar y Cancelar)', () => {
    expect(accionesDetalle('PENDIENTE', null, { puedeEditar: true }).secundarias.map((x) => x.key)).toEqual(['editar', 'cancelar'])
  })

  it('gestión temporal del admin con permiso: conserva Editar entre las secundarias', () => {
    const a = accionesDetalle('PENDIENTE', null, { gestionAdmin: true, puedeEditar: true })
    expect(a.secundarias.map((x) => x.key)).toContain('editar')
  })

  it('gestión temporal sin permiso de editar: no aparece Editar', () => {
    const a = accionesDetalle('PENDIENTE', null, { gestionAdmin: true, puedeEditar: false })
    expect(a.secundarias.map((x) => x.key)).not.toContain('editar')
  })
})

describe('#1217 · detalle del pedido por rol', () => {
  it('el Contador no ve «Editar»', () => {
    render(<PedidoDetalle {...props(ROLES.CONTADOR)} />)
    expect(screen.queryByTestId('detalle-accion-editar')).toBeNull()
    expect(screen.getByTestId('detalle-accion-cancelar')).toBeInTheDocument()
  })

  it.each([ROLES.ADMIN, ROLES.ASISTENTE])('%s sí ve «Editar»', (rol) => {
    render(<PedidoDetalle {...props(rol)} />)
    expect(screen.getByTestId('detalle-accion-editar')).toBeInTheDocument()
  })
})

describe('#1217 · la pantalla no abre la edición para un rol que no puede guardar', () => {
  it("el caso 'editar' revisa canEditPedidos antes de abrir el formulario", () => {
    const pantalla = readFileSync(join(process.cwd(), 'src/app/(app)/pedidos/pedidos-client/index.tsx'), 'utf-8')
    const inicio = pantalla.indexOf("case 'editar':")
    expect(inicio).toBeGreaterThan(-1)
    const bloque = pantalla.slice(inicio, pantalla.indexOf("case 'enviar':", inicio))
    expect(bloque.indexOf('canEditPedidos(userRole)')).toBeGreaterThan(-1)
    expect(bloque.indexOf('canEditPedidos(userRole)')).toBeLessThan(bloque.indexOf('setPedidoEditando(selectedPedido)'))
  })
})
