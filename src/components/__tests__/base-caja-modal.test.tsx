import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import BaseCajaModal from '@/components/base-caja-modal'
import { todayInBogota } from '@/lib/date-helpers'

const fetchMock = vi.fn()
const sesion = vi.hoisted(() => ({ rol: 'ADMIN' }))

vi.mock('next-auth/react', () => {
  // Devuelve un objeto NUEVO en cada llamada, como hace next-auth's
  // SessionProvider en cada poll (refetchInterval: 60), aunque el
  // contenido no cambie — esto es justo lo que rompía checkBaseDia
  // cuando dependía del objeto `session` completo en vez de un primitivo.
  return {
    useSession: () => ({ data: { user: { role: sesion.rol } }, status: 'authenticated' }),
  }
})

vi.mock('next/navigation', () => {
  const router = { push: vi.fn() }
  return { useRouter: () => router }
})

const setBaseDiaMock = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-base-caja', () => {
  const clearBaseDia = vi.fn()
  return {
    useBaseCaja: () => ({ baseDia: null, setBaseDia: setBaseDiaMock, clearBaseDia }),
  }
})

const CAMPO = 'Monto en caja'
const sinBaseHoy = () => {
  fetchMock.mockReset()
  fetchMock
    .mockResolvedValueOnce({ ok: true, json: async () => ({ cierre: null }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ config: null }) } as Response)
}
const llamadasPost = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')

describe('BaseCajaModal', () => {
  beforeEach(() => {
    sesion.rol = 'ADMIN'
    setBaseDiaMock.mockReset()
    sinBaseHoy()
    vi.stubGlobal('fetch', fetchMock)
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('no vuelve a verificar la base cuando el usuario escribe en el input', async () => {
    render(<BaseCajaModal />)
    const input = await screen.findByLabelText(CAMPO)
    fireEvent.change(input, { target: { value: '5' } })
    await waitFor(() => { expect(input).toHaveValue('5') })

    // Solo el check inicial (2 fetch: cierre + config del día). Ya no se consulta un valor global por defecto.
    // Si checkBaseDia se re-ejecuta por cada tecla, habría 4, 6, ... llamadas.
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('usa input numérico y pattern de dígitos', async () => {
    render(<BaseCajaModal />)
    const input = await screen.findByLabelText(CAMPO)
    expect(input).toHaveAttribute('inputMode', 'numeric')
    expect(input).toHaveAttribute('pattern', '[0-9]*')
  })

  it('no resetea el input ni re-verifica cuando el componente re-renderiza con un nuevo objeto session (simula el polling de SessionProvider)', async () => {
    const { rerender } = render(<BaseCajaModal />)
    const input = await screen.findByLabelText(CAMPO)
    fireEvent.change(input, { target: { value: '5' } })
    await waitFor(() => { expect(input).toHaveValue('5') })

    // Re-render: el mock de useSession devuelve un objeto nuevo cada vez
    // (misma data), igual que un poll de SessionProvider sin cambios reales.
    rerender(<BaseCajaModal />)

    expect(screen.getByLabelText(CAMPO)).toHaveValue('5')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  describe('sin valor por defecto', () => {
    it('el campo aparece vacío, sin texto de ayuda numérico, y no se pide un valor global', async () => {
      render(<BaseCajaModal />)
      const input = await screen.findByLabelText(CAMPO)
      expect(input).toHaveValue('')
      expect(input).not.toHaveAttribute('placeholder', '50000')
      expect(input.getAttribute('placeholder') ?? '').not.toMatch(/\d/)
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('clave=BASE_DIA') && !String(url).includes('BASE_DIA_'))).toBe(false)
      expect(screen.getByRole('button', { name: /continuar/i })).toBeDisabled()
    })
  })

  describe('ADMIN: puede posponer', () => {
    it('el botón "Ahora no" cierra el modal sin guardar', async () => {
      render(<BaseCajaModal />)
      await screen.findByLabelText(CAMPO)
      fireEvent.click(screen.getByTestId('base-caja-modal-skip'))
      await waitFor(() => { expect(screen.queryByLabelText(CAMPO)).not.toBeInTheDocument() })
      expect(llamadasPost()).toHaveLength(0)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('si ya pospuso en esta sesión, no se le vuelve a pedir', async () => {
      sessionStorage.setItem(`baseDiaDismissed_${todayInBogota()}`, '1')
      render(<BaseCajaModal />)
      await waitFor(() => { expect(fetchMock).toHaveBeenCalledTimes(0) })
      expect(screen.queryByLabelText(CAMPO)).not.toBeInTheDocument()
    })
  })

  describe('ASISTENTE: obligatorio al iniciar el día (#1099)', () => {
    beforeEach(() => { sesion.rol = 'ASISTENTE' })

    it('no ofrece "Ahora no", muestra el aviso y exige un valor para continuar', async () => {
      render(<BaseCajaModal />)
      const input = await screen.findByLabelText(CAMPO)
      expect(screen.queryByTestId('base-caja-modal-skip')).not.toBeInTheDocument()
      expect(screen.queryByText('Ahora no')).not.toBeInTheDocument()
      expect(screen.getByTestId('base-caja-obligatoria')).toHaveTextContent('Es lo primero del día: guarda la base para continuar.')
      const guardar = screen.getByRole('button', { name: 'Guardar y continuar' })
      expect(guardar).toBeDisabled()
      fireEvent.change(input, { target: { value: '0' } })
      expect(guardar).toBeEnabled()
    })

    it('no se cierra con Escape ni tocando el fondo', async () => {
      render(<BaseCajaModal />)
      await screen.findByLabelText(CAMPO)
      fireEvent.keyDown(document, { key: 'Escape' })
      fireEvent.click(screen.getByRole('dialog').parentElement as HTMLElement)
      expect(screen.getByLabelText(CAMPO)).toBeInTheDocument()
    })

    it('un descarte previo de la sesión no aplica: el diálogo aparece igual', async () => {
      sessionStorage.setItem(`baseDiaDismissed_${todayInBogota()}`, '1')
      render(<BaseCajaModal />)
      expect(await screen.findByLabelText(CAMPO)).toBeInTheDocument()
    })

    it('al guardar un valor válido registra la base de hoy y se cierra', async () => {
      render(<BaseCajaModal />)
      const input = await screen.findByLabelText(CAMPO)
      fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({}) } as Response)
      fireEvent.change(input, { target: { value: '120000' } })
      fireEvent.click(screen.getByRole('button', { name: 'Guardar y continuar' }))
      await waitFor(() => { expect(screen.queryByLabelText(CAMPO)).not.toBeInTheDocument() })
      const [[url, init]] = llamadasPost()
      expect(url).toBe('/api/config')
      expect(JSON.parse(String((init as RequestInit).body))).toEqual({ clave: `BASE_DIA_${todayInBogota()}`, valor: '120000' })
      expect(setBaseDiaMock).toHaveBeenCalledWith('120000')
    })

    it('si el servidor rechaza el guardado, muestra el error, no cierra y permite reintentar', async () => {
      render(<BaseCajaModal />)
      const input = await screen.findByLabelText(CAMPO)
      fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) } as Response)
      fireEvent.change(input, { target: { value: '50000' } })
      fireEvent.click(screen.getByRole('button', { name: 'Guardar y continuar' }))
      expect(await screen.findByTestId('base-caja-error')).toHaveTextContent('No se pudo guardar')
      expect(screen.getByLabelText(CAMPO)).toHaveValue('50000')
      expect(screen.getByRole('button', { name: 'Reintentar' })).toBeEnabled()
      expect(setBaseDiaMock).not.toHaveBeenCalled()
    })

    it('si falla la red, muestra el error y conserva el valor escrito', async () => {
      render(<BaseCajaModal />)
      const input = await screen.findByLabelText(CAMPO)
      fetchMock.mockRejectedValueOnce(new Error('network'))
      fireEvent.change(input, { target: { value: '50000' } })
      fireEvent.click(screen.getByRole('button', { name: 'Guardar y continuar' }))
      expect(await screen.findByTestId('base-caja-error')).toHaveTextContent('Revisa tu conexión')
      expect(screen.getByLabelText(CAMPO)).toHaveValue('50000')
    })

    it('sin conexión no envía nada y explica que se necesita conexión', async () => {
      render(<BaseCajaModal />)
      const input = await screen.findByLabelText(CAMPO)
      vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
      fireEvent.change(input, { target: { value: '50000' } })
      fireEvent.click(screen.getByRole('button', { name: 'Guardar y continuar' }))
      expect(await screen.findByTestId('base-caja-error')).toHaveTextContent('Sin conexión')
      expect(llamadasPost()).toHaveLength(0)
      expect(screen.getByLabelText(CAMPO)).toBeInTheDocument()
    })

    it('abrirla a mano sin valor guardado sigue siendo obligatoria para el ASISTENTE (no hay base que corregir)', async () => {
      render(<BaseCajaModal />)
      await screen.findByLabelText(CAMPO)
      act(() => { window.dispatchEvent(new CustomEvent('open-base-caja-modal', { detail: undefined })) })
      expect(screen.getByTestId('base-caja-obligatoria')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument()
    })

    it('la edición manual de una base ya guardada sí se puede cancelar', async () => {
      render(<BaseCajaModal />)
      await screen.findByLabelText(CAMPO)
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) } as Response)
      act(() => { window.dispatchEvent(new CustomEvent('open-base-caja-modal', { detail: '120000' })) })
      await waitFor(() => { expect(screen.getByLabelText(CAMPO)).toHaveValue('120000') })
      expect(screen.queryByTestId('base-caja-obligatoria')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
      await waitFor(() => { expect(screen.queryByLabelText(CAMPO)).not.toBeInTheDocument() })
      expect(llamadasPost()).toHaveLength(0)
    })
  })
})
