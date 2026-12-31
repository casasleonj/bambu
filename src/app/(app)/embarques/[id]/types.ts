export interface PedidoResumen {
  embarqueId?: string|null
  reservaParcialEmbarque?: unknown
  items?: Array<{ id?: string; producto: string; cantPedido: number; cantEntrega: number; cantRegaloPedido?: number; cantRegaloEntrega?: number }>
  id: string
  /** #353: la oficina marcó la recogida del botellón donde el cliente. */
  recogerBotellon: boolean
  numero: number
  estado: string
  estadoEntrega: string
  estadoPago: string
  origen: string
  total: number
  totalPagado: number
  saldo: number
  cPacaAguaPed: number
  cPacaHieloPed: number
  cBotellonFabPed: number
  cBotellonDomPed: number
  cBolsaAguaPed: number
  cBolsaHieloPed: number
  cPacaAguaEnt?: number | null
  cPacaHieloEnt?: number | null
  cBotellonFabEnt?: number | null
  cBotellonDomEnt?: number | null
  cBolsaAguaEnt?: number | null
  cBolsaHieloEnt?: number | null
  clienteId?: string
  negocioId?: string | null
  nombreCli?: string
  apellidoCli?: string | null
  nombreNegocioCli?: string | null
  /** Dirección/barrio efectivos (negocio gana, fallback cliente) — ver pickDireccionTexto(). */
  direccionTexto?: string
  barrioTexto?: string
  /** Identidad territorial canónica (misma agrupación que Pedidos). */
  grupoBarrio?: import('@/lib/barrios/grupo-barrio').GrupoBarrio
  createdAt?: string | null
  fechaEntrega?: string | null
  entregaNoAntesDe?: string | null
  linkUbicacionEfectivo?: string | null
  cliente?: { id: string; nombre: string; apellido?: string | null; direccion?: string | null; barrio: string | null; telefono: string | null; linkUbicacion?: string | null } | null
}

export interface EmbarqueDeudaResumen {
  id: string
  montoOriginal: number
  montoPendiente: number
  tipo: string
  descripcion: string
}

export interface EmbarqueResponsibilityCaseResumen {
  id: string
  // DISCREPANCIA_INVENTARIO | FALTANTE_CAJA | FIADO_NO_COBRADO
  tipo: string
  descripcion: string
  montoEstimado: number | null
  // ABIERTA | EN_INVESTIGACION (solo se serializan los abiertos)
  estado: string
  revisionEmbarque?: boolean
}

/** #1319: caso ya resuelto, para el historial de solo lectura del detalle del embarque. */
export interface EmbarqueCasoResueltoResumen {
  id: string
  tipo: string
  descripcion: string
  montoEstimado: number | null
  // RESUELTA_CON_CARGO | RESUELTA_SIN_CARGO | CERRADA
  estado: string
  trabajadorNombre: string | null
  resueltoPorNombre: string | null
  resueltoAt: string | null
  // DESCUENTO | DEUDA (solo con cargo)
  hechoEconomicoTipo: string | null
}

export interface EmbarqueDetalle {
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
  dineroEntregado: number
  obs: string | null
  deudas?: EmbarqueDeudaResumen[]
  responsibilityCases?: EmbarqueResponsibilityCaseResumen[]
  /** #1319: casos resueltos, solo lectura. */
  casosResueltos?: EmbarqueCasoResueltoResumen[]
  trabajador: {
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
  ruta?: { id: string; nombre: string } | null
  pedidos: PedidoResumen[]
  productos: Array<{ producto: string; cargadas: number; devueltas?: number; cambios?: number; rotas?: number }>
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
}
