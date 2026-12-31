export interface Ruta {
  id: string
  nombre: string
  repartidorId?: string | null
}

export interface Trabajador {
  id: string
  nombre: string
  capacidadKg?: number
  comPacaAgua?: number
  comPacaHielo?: number
  comBotellon?: number
  comRepartAgua?: number
  comRepartHielo?: number
  comRepartBotellon?: number
}

export interface EmbarqueProducto {
  producto: string
  cargadas: number
  devueltas: number
  cambios: number
  rotas: number
}

export interface Pedido {
  items?: Array<{ id?: string; producto: string; cantPedido: number; cantEntrega: number; cantRegaloPedido?: number; cantRegaloEntrega?: number }>
  id: string
  numero: number
  estado: string
  estadoEntrega?: string
  /** ISO string. Usado para marcar/ordenar pedidos atrasados sin asignar. */
  fecha?: string
  prioridadRecuperacion?: boolean
  embarqueId?: string | null
  origen?: string
  clienteId?: string
  negocioId?: string | null
  nombreCli?: string
  apellidoCli?: string | null
  nombreNegocioCli?: string | null
  cliente?: { id?: string; nombre: string; apellido?: string | null; barrio: string | null }
  cPacaAguaPed: number
  cPacaHieloPed: number
  cBotellonFabPed: number
  cBotellonDomPed: number
  cBolsaAguaPed: number
  cBolsaHieloPed: number
  cPacaAguaEnt?: number
  cPacaHieloEnt?: number
  cBotellonFabEnt?: number
  cBotellonDomEnt?: number
  cBolsaAguaEnt?: number
  cBolsaHieloEnt?: number
}

export interface Embarque {
  id: string
  numero: number
  numeroDia: number
  numeroViajeDia?: number | null
  jornadaDespacho?: string | null
  despachadoAt?: string | null
  fecha: string
  horaSalida: string | null
  horaLlegada: string | null
  estado: string
  tipoMoto: string | null
  baseDinero: number
  obs: string | null
  trabajador: Trabajador
  ruta?: Ruta | null
  pedidos: Pedido[]
  productos: EmbarqueProducto[]
  resumenFisico?: import('@/modules/embarques/domain/services/resumen-fisico.service').ResumenFisicoEmbarque | null
  totalPacas?: number
  pesoKg?: number
  capacidadKg?: number
  capacidadInfo?: {
    nivel: string
    label: string
    color: string
    icon: string
    porcentaje: number
    total: number
    pesoKg: number
    capacidadKg: number
  }
  stockSnapshot?: unknown
  /**
   * Command Center (Fase 3): conteo de actividad del ledger físico/recovery.
   * Lo provee `GET /api/embarques` y el SSR de `/embarques`. Opcional: payloads
   * legacy o de otras rutas pueden no traerlo.
   */
  casosPendientes?: import('@/lib/embarques-casos-pendientes').ResumenCasosPendientesEmbarque
  _count?: {
    pedidos?: number
    movimientos?: number
    recoveries?: number
    sustituciones?: number
    responsibilityCases?: number
  }
}

export interface EmbarqueEditable {
  id: string
  trabajador: Trabajador
  ruta?: Ruta | null
  horaSalida: string | null
  tipoMoto: string | null
  baseDinero: number
  obs: string | null
  productos: EmbarqueProducto[]
  // Campos legacy (pre-EmbarqueProducto) — fallback cuando productos está
  // vacío, ver embarque-form-modal.tsx. No siempre vienen en la respuesta.
  pacasAgua?: number
  pacasHielo?: number
}
