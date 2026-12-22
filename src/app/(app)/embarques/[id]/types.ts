export interface PedidoResumen {
  id: string
  /** #353: la oficina marcó la recogida del botellón donde el cliente. */
  recogerBotellon?: boolean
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
}

export interface EmbarqueDetalle {
  id: string
  numero: number
  numeroDia: number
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
