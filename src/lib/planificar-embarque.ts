import { ReservaParcialError } from '@/modules/embarques/domain/services/reserva-parcial.service'
import {
  calcularPesoDesdeCarga, cantidadFisicaProductoPedido, emptyStock, pedidoParaCargaPendiente,
  proyectarCompromisosAsignacion, totalUnidadesCarga, type PedidoCapacidadInput, type StockSnapshot,
} from './embarque-capacidad'
import { PRODUCT_CODES } from '@/modules/embarques/domain/value-objects/Carga'
import type { ResumenFisicoEmbarque } from '@/modules/embarques/domain/services/resumen-fisico.service'

export interface ProyeccionPlanificacion {
  comprometidas: number
  unidadesProyectadas: number
  pesoComprometidoKg: number
  pesoActualKg?: number
  motivoLimite: 'UNIDADES' | 'PESO' | null
  estadoCarga: 'VERIFICADA' | 'SOLO_PLANIFICACION' | 'NO_VERIFICADA'
  disponibles: StockSnapshot | null
  faltantesParaCargar: StockSnapshot | null
}

/** La carga física y el compromiso son magnitudes distintas. Nunca sumar el
 * pedido a toda la carga histórica (incluye mercancía entregada/recargas).
 * El faltante sugiere una recarga, no autoriza una salida de bodega. */
export function proyectarPlanificacionEmbarque(
  pedido: PedidoCapacidadInput,
  actuales: Array<PedidoCapacidadInput & { estadoEntrega?: string; estado?: string }>,
  resumen: Pick<ResumenFisicoEmbarque, 'verificacion' | 'disponibles' | 'deficit' | 'custodia'> | null,
  estado: string,
  cargasRegistradas: number,
  maxUnidades: number,
  capacidadKg: number,
): ProyeccionPlanificacion {
  const pendiente = pedidoParaCargaPendiente(pedido)
  const solicitado = emptyStock()
  for (const p of PRODUCT_CODES) solicitado[p] = cantidadFisicaProductoPedido(pendiente, p)
  let reservaVerificada=true
  let actual:ReturnType<typeof proyectarCompromisosAsignacion>,proyectado:ReturnType<typeof proyectarCompromisosAsignacion>
  try{
    actual = proyectarCompromisosAsignacion(actuales, [])
    proyectado = proyectarCompromisosAsignacion(actuales, [pedido])
  }catch(error){
    if(!(error instanceof ReservaParcialError))throw error
    // El saldo comercial es cota conservadora informativa, nunca carga libre.
    reservaVerificada=false
    const comerciales=actuales.map(a=>({...a,reservaParcialEmbarque:null}))
    actual=proyectarCompromisosAsignacion(comerciales,[])
    proyectado=proyectarCompromisosAsignacion(comerciales,[pedido])
  }
  const verificada = reservaVerificada && resumen?.verificacion === 'VERIFICADA' && resumen.disponibles !== null && resumen.deficit !== null && resumen.custodia !== null
  const disponibles = verificada ? resumen.disponibles : null
  let faltantes: StockSnapshot | null = null
  if (verificada && resumen.disponibles && resumen.deficit) {
    faltantes = emptyStock()
    // Cubrir tanto el nuevo pedido como un déficit previo de ese producto.
    for (const p of PRODUCT_CODES) if (solicitado[p] > 0) faltantes[p] = Math.max(0, solicitado[p] + resumen.deficit[p] - resumen.disponibles[p])
  }
  const recargaNeta = resumen?.custodia && faltantes && totalUnidadesCarga(faltantes) > 0
    ? Object.fromEntries(PRODUCT_CODES.map(p => [p, resumen.custodia![p] + faltantes![p]])) as StockSnapshot : null
  const motivoLimite = proyectado.unidades > maxUnidades || (recargaNeta && totalUnidadesCarga(recargaNeta) > maxUnidades)
    ? 'UNIDADES' : proyectado.pesoKg > capacidadKg || (recargaNeta && calcularPesoDesdeCarga(recargaNeta) > capacidadKg * 1.1)
      ? 'PESO' : null
  return {
    comprometidas: actual.unidades,
    unidadesProyectadas: proyectado.unidades,
    pesoComprometidoKg: proyectado.pesoKg,
    pesoActualKg: actual.pesoKg,
    motivoLimite,
    estadoCarga: verificada ? 'VERIFICADA' : reservaVerificada && estado === 'ABIERTO' && cargasRegistradas === 0 ? 'SOLO_PLANIFICACION' : 'NO_VERIFICADA',
    disponibles,
    faltantesParaCargar: faltantes,
  }
}

export interface CandidatoPlanificacion {
  id: string
  numero: number
  numeroDia: number
  numeroViajeDia: number | null
  estado: string
  horaSalida: string | null
  trabajador: { nombre: string; capacidadKg: number }
  ruta: { nombre: string } | null
  proyeccion: ProyeccionPlanificacion
}

export interface LecturaPlanificacion {
  pedido?: PedidoCapacidadInput & {id:string;numero:number}
  maxUnidades: number
  stockDisponible: StockSnapshot | null
  tieneStockEstimado: boolean
  embarques: CandidatoPlanificacion[]
}
