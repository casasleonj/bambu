export interface Nomina {
  id: string
  trabajadorId: string
  fechaInicio: string
  fechaFin: string
  entregasAgua: number
  entregasHielo: number
  entregasBotellon: number
  comEntregasAgua: number
  comEntregasHielo: number
  comEntregasBotellon: number
  totalComisiones: number
  salario: number
  descuentoDeudas: number
  /** #1318: descuentos al repartidor restados en esta nómina (la API lo manda como texto decimal). */
  totalDescuentos?: number | string
  /** #499: comisión ya pagada de la caja día a día; el `total` viene sin ella. */
  comisionPagadaCaja?: number
  total: number
  estado: string
  /** #1029 HU-06 parte 2: en nóminas pagadas con redondeo, lo entregado y el saldo de redondeo antes y después. */
  redondeo?: { entregado: number; antes: number; despues: number } | null
  /** #1264: observación interna del pago (solo ADMIN/CONTADOR; vacía o null = sin nota). */
  observacion?: string | null
  trabajador: {
    nombre: string
    rol: string
  }
}

export interface Trabajador {
  id: string
  nombre: string
  rol: string
}
