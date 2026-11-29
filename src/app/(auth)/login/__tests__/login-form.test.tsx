// @tests #813 — el aviso de desarrollo no se presenta como error de autenticación.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const mocked = vi.hoisted(() => ({ authenticate: vi.fn(), query: '' }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mocked.query) }))
vi.mock('@/lib/auth-actions', () => ({ authenticate: mocked.authenticate }))
vi.mock('@/lib/auth-cookie-lock', () => ({
  AuthCookieLockError: class AuthCookieLockError extends Error {},
  withAuthCookieLock: <T,>(operation: () => Promise<T>) => operation(),
}))

import { LoginForm } from '../login-form'

const HINT = 'Modo desarrollo — usa las credenciales del seed.'

function enviar() {
  fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: 'ana' } })
  fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'mala' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ingresar' }))
}

describe('LoginForm · aviso de desarrollo vs. error real (#813)', () => {
  beforeEach(() => {
    mocked.query = ''; mocked.authenticate.mockReset()
    Element.prototype.scrollIntoView = vi.fn()
  })
  afterEach(() => { vi.unstubAllEnvs() })

  it('en desarrollo el aviso es informativo (status, neutro) y NO es un alert rojo', () => {
    vi.stubEnv('NODE_ENV', 'development')
    render(<LoginForm />)
    const aviso = screen.getByText(HINT)
    expect(aviso).toHaveAttribute('role', 'status')
    expect(aviso).toHaveAttribute('id', 'login-dev-hint')
    expect(aviso.className).not.toMatch(/red-/)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText('Contraseña')).toHaveAttribute('aria-describedby', 'login-dev-hint')
  })

  it('fuera de desarrollo no hay aviso ni describedby', () => {
    vi.stubEnv('NODE_ENV', 'production')
    render(<LoginForm />)
    expect(screen.queryByText(HINT)).toBeNull()
    expect(screen.getByLabelText('Contraseña')).not.toHaveAttribute('aria-describedby')
  })

  it('un error de autenticación real es alert rojo y reemplaza al aviso (exclusión mutua)', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    mocked.authenticate.mockResolvedValue('Credenciales inválidas')
    render(<LoginForm />)
    enviar()
    const error = await screen.findByRole('alert')
    expect(error).toHaveTextContent('Credenciales inválidas')
    expect(error).toHaveAttribute('id', 'login-error')
    expect(error.className).toMatch(/red-/)
    await waitFor(() => expect(screen.queryByText(HINT)).toBeNull())
    expect(screen.getByLabelText('Contraseña')).toHaveAttribute('aria-describedby', 'login-error')
  })

  it('conserva los avisos de sesión cerrada y expirada como status', () => {
    vi.stubEnv('NODE_ENV', 'production')
    mocked.query = 'reason=signedout'
    const { unmount } = render(<LoginForm />)
    expect(screen.getByRole('status')).toHaveTextContent('Cerraste la sesión en este navegador.')
    unmount()
    mocked.query = 'reason=expired'
    render(<LoginForm />)
    expect(screen.getByRole('status')).toHaveTextContent('Tu sesión expiró')
  })
})
