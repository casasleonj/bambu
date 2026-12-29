import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { emptyStock } from '@/lib/embarque-capacidad'
import type { ResumenFisicoEmbarque } from '@/modules/embarques/domain/services/resumen-fisico.service'
import { ResumenCargaFisica } from '../resumen-carga-fisica'

const agua = (n: number) => ({ ...emptyStock(), PACA_AGUA: n })
const resumen = (over: Partial<ResumenFisicoEmbarque> = {}): ResumenFisicoEmbarque => ({
  embarqueId: 'sintetico', estado: 'ABIERTO', cargaDeclarada: agua(20), cargadas: agua(20), recargas: agua(0),
  comprometidas: agua(0), asignadasPedidos:agua(0), entregadasPedidos:agua(0), entregadasVentaLibre:agua(0), custodia: agua(20), disponibles: agua(20), deficit: agua(0), salidas: null,
  devueltasRegistradas: agua(0), verificacion: 'VERIFICADA', ...over,
})
function cifra(label: string) { return screen.getByTestId(`total-${label}`) }

describe('#1366 resumen físico compartido', () => {
  it('20 cargadas sin pedidos: no muestra cero como carga, son 20 libres', () => {
    render(<ResumenCargaFisica resumen={resumen()} />)
    expect(cifra('Cargadas')).toHaveTextContent('20')
    expect(cifra('Pendientes de entrega')).toHaveTextContent('0')
    expect(cifra('A bordo')).toHaveTextContent('20')
    expect(cifra('Disponible para venta libre')).toHaveTextContent('20')
    expect(screen.getByTestId('resumen-carga-producto-PACA_AGUA')).toHaveTextContent('Pacas de agua')
  })
  it('detalle de un producto no repite totales ni crea filas para productos que no viajan', () => {
    render(<ResumenCargaFisica resumen={resumen()} />)
    expect(screen.queryByTestId('resumen-carga-desglose')).toBeNull()
    expect(screen.getAllByText('Cargadas')).toHaveLength(1)
    expect(screen.getAllByText('Pendientes de entrega')).toHaveLength(1)
    expect(screen.getAllByText('Disponible para venta libre')).toHaveLength(1)
    expect(screen.getByTestId('resumen-carga-producto-PACA_AGUA')).toHaveTextContent('Pacas de agua')
    expect(screen.queryByTestId('resumen-carga-producto-PACA_HIELO')).toBeNull()
    expect(screen.getAllByRole('definition')).toHaveLength(7)
  })
  it('detalle multproducto mantiene cada cantidad sin generar filas de productos ausentes', () => {
    const mezcla={...agua(20),PACA_HIELO:5}
    render(<ResumenCargaFisica resumen={resumen({ cargadas:mezcla, cargaDeclarada:mezcla, disponibles:mezcla, custodia:mezcla })} />)
    expect(cifra('Cargadas')).toHaveTextContent('25')
    const desglose=screen.getByTestId('resumen-carga-desglose')
    for (const [producto, cantidad] of [['PACA_AGUA',20],['PACA_HIELO',5]] as const) {
      const fila=within(desglose).getByTestId(`resumen-carga-producto-${producto}`)
      expect(within(fila).getByText('Cargadas').nextElementSibling).toHaveTextContent(String(cantidad))
      expect(within(fila).getAllByRole('definition')).toHaveLength(7)
    }
    expect(within(desglose).queryByTestId('resumen-carga-producto-BOTELLON')).toBeNull()
  })
  it('desconocidos tienen una sola leyenda visible y un valor accesible, cero real sigue cero', () => {
    render(<ResumenCargaFisica resumen={resumen({ cargadas:null, comprometidas:null, custodia:null, disponibles:null, deficit:null, verificacion:'NO_VERIFICADA' })} />)
    expect(screen.getAllByTestId('resumen-carga-verificacion')).toHaveLength(1)
    expect(screen.getByTestId('resumen-carga-verificacion')).toHaveTextContent('— Sin verificar (no significa cero).')
    expect(cifra('Disponible para venta libre').querySelector('[aria-hidden=true]')).toHaveTextContent('—')
    expect(cifra('Disponible para venta libre')).toHaveTextContent('No verificado')
    expect(cifra('Carga declarada')).toHaveTextContent('20')
    expect(cifra('Entregadas de pedidos')).toHaveTextContent('0')
    expect(screen.queryByTestId('resumen-carga-desglose')).toBeNull()
  })
  it('explica motivos sin convertir incertidumbre en stock ni repetirlos', () => {
    const { rerender } = render(<ResumenCargaFisica resumen={resumen({custodia:null,disponibles:null,verificacion:'NO_VERIFICADA',motivosNoVerificacion:['ENTREGA_SIN_EVIDENCIA','ENTREGA_SIN_EVIDENCIA','CARGA_INCONSISTENTE']})} />)
    expect(screen.getByText('Ver motivos (2)')).toBeInTheDocument()
    expect(screen.getAllByText('Hay entregas cuyo origen no se puede confirmar.')).toHaveLength(1)
    expect(cifra('Disponible para venta libre')).toHaveTextContent('No verificado')
    rerender(<ResumenCargaFisica resumen={resumen({entregadasPedidos:null})} />)
    expect(screen.queryByText(/Ver motivos/)).toBeNull()
    expect(cifra('Entregadas de pedidos')).toHaveTextContent('No verificado')
    expect(cifra('Disponible para venta libre')).toHaveTextContent('20')
  })
  it('usa el saldo físico de la misión, no la cantidad originalmente pedida', () => {
    render(<ResumenCargaFisica resumen={resumen({estado:'EN_RUTA', cargadas:agua(30), asignadasPedidos:agua(26), entregadasPedidos:agua(6), comprometidas:agua(20), custodia:agua(24), disponibles:agua(4)})} />)
    expect(cifra('Cargadas')).toHaveTextContent('30')
    expect(cifra('Asignadas a pedidos')).toHaveTextContent('26')
    expect(cifra('Entregadas de pedidos')).toHaveTextContent('6')
    expect(cifra('Pendientes de entrega')).toHaveTextContent('20')
    expect(cifra('A bordo')).toHaveTextContent('24')
    expect(cifra('Disponible para venta libre')).toHaveTextContent('4')
  })
  it('tarjeta compacta mantiene los totales y el producto, sin duplicar el panel', () => {
    render(<ResumenCargaFisica compacto resumen={resumen({estado:'EN_RUTA',cargadas:agua(30),asignadasPedidos:agua(26),entregadasPedidos:agua(6),comprometidas:agua(20),custodia:agua(24),disponibles:agua(4)})} />)
    expect(cifra('Cargadas')).toHaveTextContent('30')
    expect(cifra('Asignadas a pedidos')).toHaveTextContent('26')
    expect(cifra('Disponible para venta libre')).toHaveTextContent('4')
    expect(cifra('Entregadas de pedidos')).toHaveTextContent('6')
    expect(screen.getAllByTestId('resumen-carga-fisica')).toHaveLength(1)
    expect(screen.getByTestId('resumen-carga-producto-PACA_AGUA')).toHaveTextContent('Pacas de agua')
    expect(screen.getAllByText('Cargadas')).toHaveLength(1)
  })
  it('tarjeta con varios productos mantiene el desglose por producto', () => {
    const mezcla={...agua(20),PACA_HIELO:5}
    render(<ResumenCargaFisica compacto resumen={resumen({cargadas:mezcla,cargaDeclarada:mezcla,custodia:mezcla,disponibles:mezcla})}/>)
    expect(cifra('Cargadas')).toHaveTextContent('25')
    expect(within(screen.getByTestId('resumen-carga-producto-PACA_AGUA')).getByText('Pacas de agua')).toBeVisible()
    expect(within(screen.getByTestId('resumen-carga-producto-PACA_HIELO')).getByText('Pacas de hielo')).toBeVisible()
  })
  it('con histórico incompleto conserva el dato declarado y no fabrica disponibilidad', () => {
    render(<ResumenCargaFisica resumen={resumen({ cargadas:null, comprometidas:null, custodia:null, disponibles:null, deficit:null, verificacion:'NO_VERIFICADA' })} />)
    expect(cifra('Carga declarada')).toHaveTextContent('20')
    expect(cifra('Disponible para venta libre')).toHaveTextContent('No verificado')
    expect(screen.getByText(/Carga física no verificada/)).toBeVisible()
  })
  it('marca una lectura anterior y no representa falta de consulta como cero', () => {
    const { rerender } = render(<ResumenCargaFisica resumen={resumen()} estadoLectura="actualizando" />)
    expect(screen.getByRole('status')).toHaveTextContent('Actualizando')
    rerender(<ResumenCargaFisica resumen={resumen()} estadoLectura="desactualizada" />)
    expect(screen.getByRole('status')).toHaveTextContent('última lectura')
    rerender(<ResumenCargaFisica resumen={null} />)
    expect(cifra('Carga declarada')).toHaveTextContent('No verificado')
    expect(cifra('Disponible para venta libre')).toHaveTextContent('No verificado')
  })
  it('no presenta disponibilidad de un viaje terminado y señala déficit comprobado', () => {
    const { rerender } = render(<ResumenCargaFisica resumen={resumen({disponibles:agua(0), deficit:agua(2)})} />)
    expect(screen.getByText(/Faltan 2 unidades/)).toBeVisible()
    rerender(<ResumenCargaFisica resumen={resumen({estado:'CERRADO',verificacion:'TERMINAL',custodia:null,disponibles:null,comprometidas:null,deficit:null,devueltasRegistradas:agua(3)})} />)
    expect(screen.queryByTestId('total-Disponible para venta libre')).toBeNull()
    expect(cifra('Devoluciones registradas')).toHaveTextContent('3')
  })
  it('el selector del campo de carga del formulario sigue siendo único con tarjetas de fondo', () => {
    render(<>
      <ResumenCargaFisica compacto resumen={resumen()} />
      <ResumenCargaFisica resumen={resumen()} />
      <input type="number" data-testid="carga-PACA_AGUA" defaultValue={5} />
    </>)
    expect(screen.getAllByTestId('carga-PACA_AGUA')).toHaveLength(1)
    expect(screen.getByTestId('carga-PACA_AGUA')).toHaveValue(5)
  })

})
