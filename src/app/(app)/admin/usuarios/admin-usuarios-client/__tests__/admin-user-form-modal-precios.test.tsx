// @tests #1057 (F3 de #1060) — casilla «Puede modificar precios» en la edición de usuarios
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { AdminUserFormModal } from '../admin-user-form-modal'
import type { AdminUser } from '../types'

const base: AdminUser = { id: 'u1', username: 'maria', nombre: 'María', apellido: 'Gómez', rol: 'ASISTENTE', activo: true, puedeModificarPrecios: false } as AdminUser

/** `quienMira`: ¿la persona que abre la pantalla tiene el permiso? (lo responde /api/auth/profile) */
function montar(user: AdminUser, quienMira: boolean) {
  const f = vi.fn((url: string) =>
    Promise.resolve(new Response(JSON.stringify(url === '/api/auth/profile' ? { user: { puedeModificarPrecios: quienMira } } : { user: {} }), { status: 200 })))
  vi.stubGlobal('fetch', f)
  const { rerender } = render(<AdminUserFormModal open={false} onClose={() => {}} onSaved={() => {}} user={null} otrosAutorizadores={1} />)
  rerender(<AdminUserFormModal open onClose={() => {}} onSaved={() => {}} user={user} otrosAutorizadores={1} />)
  return f
}
const putDe = (f: ReturnType<typeof vi.fn>) =>
  (f.mock.calls as unknown as Array<[string, RequestInit]>).find(([u]) => String(u).startsWith('/api/users/'))

beforeEach(() => { vi.restoreAllMocks() })

describe('AdminUserFormModal · permiso de modificar precios', () => {
  it('quien mira SIN el permiso ve la casilla bloqueada', async () => {
    montar(base, false)
    await waitFor(() => expect(screen.getByTestId('check-modifica-precios')).toBeDisabled())
  })

  it('quien mira CON el permiso puede marcarla; pide confirmar y envía solo ese permiso', async () => {
    const f = montar(base, true)
    await waitFor(() => expect(screen.getByTestId('check-modifica-precios')).not.toBeDisabled())
    fireEvent.click(screen.getByTestId('check-modifica-precios'))
    fireEvent.click(screen.getByRole('button', { name: /guardar|actualizar/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'Dar permiso' }))
    await waitFor(() => expect(putDe(f)).toBeTruthy())
    expect(JSON.parse(String(putDe(f)![1].body))).toEqual({ puedeModificarPrecios: true })
  })

  it('si no se confirma, no se envía nada', async () => {
    const f = montar(base, true)
    await waitFor(() => expect(screen.getByTestId('check-modifica-precios')).not.toBeDisabled())
    fireEvent.click(screen.getByTestId('check-modifica-precios'))
    fireEvent.click(screen.getByRole('button', { name: /guardar|actualizar/i }))
    await screen.findByRole('button', { name: 'Dar permiso' })
    // hay dos «Cancelar» (el del formulario y el de la confirmación): el último es el de la confirmación
    fireEvent.click(screen.getAllByRole('button', { name: /cancelar/i }).at(-1)!)
    expect(putDe(f)).toBeUndefined()
  })

  it('un Repartidor no puede recibirlo: casilla bloqueada y con aviso', async () => {
    montar({ ...base, rol: 'REPARTIDOR' }, true)
    await waitFor(() => expect(screen.getByTestId('check-modifica-precios')).toBeDisabled())
    expect(screen.getByText(/Solo un Admin o un Asistente puede recibirlo/)).toBeInTheDocument()
  })

  it('quien ya lo tiene lo ve marcado y quitarlo pide confirmar', async () => {
    const f = montar({ ...base, puedeModificarPrecios: true }, true)
    await waitFor(() => expect(screen.getByTestId('check-modifica-precios')).not.toBeDisabled())
    expect(screen.getByTestId('check-modifica-precios')).toBeChecked()
    fireEvent.click(screen.getByTestId('check-modifica-precios'))
    fireEvent.click(screen.getByRole('button', { name: /guardar|actualizar/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'Quitar permiso' }))
    await waitFor(() => expect(putDe(f)).toBeTruthy())
    expect(JSON.parse(String(putDe(f)![1].body))).toEqual({ puedeModificarPrecios: false })
  })
})
