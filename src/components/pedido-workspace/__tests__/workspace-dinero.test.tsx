import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { WorkspaceDinero, type WorkspaceDineroProps } from '../workspace-dinero'

const base = (over: Partial<WorkspaceDineroProps> = {}): WorkspaceDineroProps => ({
  total: 7500,
  saldoProyectado: 7500,
  pagos: [],
  pagoCompleto: null,
  esAnonima: true,
  onPagarCompleto: vi.fn(),
  onSetPagos: vi.fn(),
  ...over,
})

describe('WorkspaceDinero (P0)', () => {
  it('"Pagado en efectivo" cobra el total completo', () => {
    const props = base()
    render(<WorkspaceDinero {...props} />)
    fireEvent.click(screen.getByTestId('dinero-pagar-completo-EFECTIVO'))
    expect(props.onPagarCompleto).toHaveBeenCalledWith('EFECTIVO')
  })

  it('venta anónima con saldo → aviso de deudor requerido', () => {
    render(<WorkspaceDinero {...base()} />)
    expect(screen.getByTestId('dinero-deudor-requerido')).toBeInTheDocument()
    // dividir el pago entre métodos sigue disponible (el total debe quedar cubierto: el aviso y el servidor lo exigen)
    expect(screen.getByTestId('dinero-pago-parcial')).toBeInTheDocument()
  })

  it('cliente real puede elegir pago parcial', () => {
    const props = base({ esAnonima: false })
    render(<WorkspaceDinero {...props} />)
    fireEvent.click(screen.getByTestId('dinero-pago-parcial'))
    expect(props.onSetPagos).toHaveBeenCalledWith([{ metodo: 'EFECTIVO', monto: 0 }])
  })

  it('recibido en efectivo muestra el cambio y no altera el monto aplicado', () => {
    const props = base({ pagos: [{ metodo: 'EFECTIVO', monto: 7500 }], pagoCompleto: 'EFECTIVO', saldoProyectado: 0 })
    render(<WorkspaceDinero {...props} />)
    fireEvent.change(screen.getByTestId('dinero-recibido'), { target: { value: '10000' } })
    expect(screen.getByTestId('dinero-cambio')).toHaveTextContent(/2[.,]500/)
    expect(screen.getByTestId('dinero-aplicado')).toHaveTextContent(/7[.,]500/)
    expect(screen.getByTestId('dinero-saldo')).toHaveTextContent('Pagado')
    expect(props.onSetPagos).not.toHaveBeenCalled()
  })

  it('pago combinado: agregar un método propone el restante', () => {
    const props = base({ esAnonima: false, pagos: [{ metodo: 'EFECTIVO', monto: 5000 }], saldoProyectado: 2500 })
    render(<WorkspaceDinero {...props} />)
    fireEvent.click(screen.getByTestId('dinero-pago-parcial'))
    fireEvent.click(screen.getByTestId('dinero-agregar-NEQUI'))
    expect(props.onSetPagos).toHaveBeenCalledWith([
      { metodo: 'EFECTIVO', monto: 5000 },
      { metodo: 'NEQUI', monto: 2500 },
    ])
  })

  describe('campo único «Recibido» (#1083)', () => {
    const completo = (over: Partial<WorkspaceDineroProps> = {}) =>
      base({ esAnonima: false, total: 10000, saldoProyectado: 0, pagos: [{ metodo: 'EFECTIVO', monto: 10000 }], pagoCompleto: 'EFECTIVO', ...over })

    it('al elegir el método el campo ya trae el total (pago completo) y hay un solo campo de efectivo', () => {
      render(<WorkspaceDinero {...completo()} />)
      expect(screen.getByTestId('dinero-recibido')).toHaveValue(10000)
      expect(screen.queryByTestId('dinero-pago-monto-0')).not.toBeInTheDocument()
    })

    it('tocar de nuevo el método elegido deja la venta sin pago', () => {
      const props = completo()
      render(<WorkspaceDinero {...props} />)
      fireEvent.click(screen.getByTestId('dinero-pagar-completo-EFECTIVO'))
      expect(props.onSetPagos).toHaveBeenCalledWith([])
    })

    it('más del total en efectivo: devuelve la diferencia y no cambia lo aplicado', () => {
      const props = completo()
      render(<WorkspaceDinero {...props} />)
      fireEvent.change(screen.getByTestId('dinero-recibido'), { target: { value: '20000' } })
      expect(screen.getByTestId('dinero-cambio')).toHaveTextContent(/10[.,]000/)
      expect(props.onSetPagos).not.toHaveBeenCalled()
      expect(props.onPagarCompleto).not.toHaveBeenCalled()
    })

    it('menos del total en efectivo: registra pago parcial con lo recibido', () => {
      const props = completo()
      render(<WorkspaceDinero {...props} />)
      fireEvent.change(screen.getByTestId('dinero-recibido'), { target: { value: '6000' } })
      expect(props.onSetPagos).toHaveBeenCalledWith([{ metodo: 'EFECTIVO', monto: 6000 }])
    })

    it('teclear 0 no borra el texto del campo', () => {
      const props = completo()
      render(<WorkspaceDinero {...props} />)
      fireEvent.change(screen.getByTestId('dinero-recibido'), { target: { value: '0' } })
      expect(screen.getByTestId('dinero-recibido')).toHaveValue(0)
      expect(props.onSetPagos).toHaveBeenCalledWith([{ metodo: 'EFECTIVO', monto: 0 }])
    })

    it('volver a escribir el total restaura el pago completo', () => {
      const props = completo({ pagos: [{ metodo: 'EFECTIVO', monto: 6000 }], pagoCompleto: null, saldoProyectado: 4000 })
      render(<WorkspaceDinero {...props} />)
      fireEvent.change(screen.getByTestId('dinero-recibido'), { target: { value: '10000' } })
      expect(props.onPagarCompleto).toHaveBeenCalledWith('EFECTIVO')
    })

    it('método sin cambio (Nequi) con más del total: se avisa y no hay «Devolver»', () => {
      const props = completo({ pagos: [{ metodo: 'NEQUI', monto: 10000 }], pagoCompleto: 'NEQUI' })
      render(<WorkspaceDinero {...props} />)
      fireEvent.change(screen.getByTestId('dinero-recibido'), { target: { value: '20000' } })
      expect(screen.getByTestId('dinero-tope')).toBeInTheDocument()
      expect(screen.queryByTestId('dinero-cambio')).not.toBeInTheDocument()
      expect(props.onSetPagos).not.toHaveBeenCalled()
    })

    it('pago mixto sin pagos previos arranca con efectivo en 0 (como el «pago parcial» anterior)', () => {
      const props = base({ esAnonima: false })
      render(<WorkspaceDinero {...props} />)
      fireEvent.click(screen.getByTestId('dinero-pago-parcial'))
      expect(props.onSetPagos).toHaveBeenCalledWith([{ metodo: 'EFECTIVO', monto: 0 }])
    })

    it('el campo no desborda su caja (contenedor con min-w-0)', () => {
      render(<WorkspaceDinero {...completo()} />)
      expect(screen.getByTestId('dinero-recibido').className).toContain('min-w-0')
      expect(screen.getByTestId('workspace-dinero').className).toContain('min-w-0')
    })
  })
})
