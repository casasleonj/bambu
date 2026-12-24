import type { VistaBodega, FotoBodega } from '@/lib/produccion-bodega'

export interface StockInicial {
  stockIniAgua: number
  stockIniHielo: number
  ventasAgua: number
  ventasHielo: number
  /** #618: botellones llenos al empezar y vendidos del día */
  stockIniBotellon: number
  ventasBotellon: number
}

export interface FormData {
  trabajadorId: string
  turno: 'MANANA' | 'TARDE' | 'NOCHE' | 'JORNADA'
  conteoAAgua: number
  conteoBAgua: number
  conteoAHielo: number
  conteoBHielo: number
  stockFinFisicoAgua: number
  stockFinFisicoHielo: number
  filtradasAgua: number
  filtradasHielo: number
  rotasAgua: number
  rotasHielo: number
  consumoInternoAgua: number
  consumoInternoHielo: number
  /** #645: botellones llenados (se digitan; llenados ≠ vendidos) */
  botellonesLlenados: number
  /** #618: conteo final de botellones llenos */
  stockFinBotellones: number
  obs: string
}

export interface TrabajadorOption {
  id: string
  nombre: string
  comPacaAgua: number
  comPacaHielo: number
  tipoPago: string
  salarioFijo: number
}

export interface RepartidorOption {
  id: string
  nombre: string
  comPacaAgua: number
  comPacaHielo: number
  entregasAgua: number
  entregasHielo: number
}

export interface PreviewData {
  bodega?: VistaBodega
  stockIniAgua: number
  stockIniHielo: number
  ventasAgua: number
  ventasHielo: number
  stockIniBotellon: number
  ventasBotellon: number
  /** #1029 HU-03-B: ajustes de revisión que entraron este día (suman al esperado). Ausente en un servidor anterior. */
  ajustesAgua?: number
  ajustesHielo?: number
  ajustesBotellon?: number
  repartidores: RepartidorOption[]
  embarquesAbiertos: boolean
}

export interface ProduccionItem {
  id: string
  producto: 'PACA_AGUA' | 'PACA_HIELO' | 'BOTELLON'
  conteoA: number
  conteoB: number
  producido: number
  stockIni: number
  ventas: number
  stockFinEsperado: number
  fotoBodega?: FotoBodega | null
  conteoFinalAt?: string | null
  /** #630 F4A: null = «sin dato» (no se contó). No es 0. */
  stockFinFisico: number | null
  diferencia: number
  diferenciaRevision?: { diferencia:number; corregida?:true; sinEvidencia?:true; produccionTardia?:true }
  filtradas: number
  rotas: number
  consumoInterno: number
}

export interface ProduccionRegistro {
  id: string
  fecha: string
  turno: 'MANANA' | 'TARDE' | 'NOCHE' | 'JORNADA'
  trabajadorId: string
  trabajador: { id: string; nombre: string }
  obs: string | null
  /** #630 F4A: versión del registro (precondición de la edición) y alcance del conteo final. */
  updatedAt: string
  conteoFinalAlcance: 'TURNO' | 'DIA' | null
  comSellTotal?: number | string | null
  /** #630 F4B-1: tarifa con que se calculó la comisión (la vigente en la fecha). `null` = no se pudo determinar. */
  tarifaComision?: { origen: 'VERSION'; fechaVigencia: string; comPacaAgua: number; comPacaHielo: number; comBotellon: number } | { origen: 'ACTUAL' } | null
  items: ProduccionItem[]
  /** #630 F4B-2: forma de pago del turno (null = registro anterior: todo del sellador) y quién lo acompañó. */
  formaPago?: 'SELLADOR' | 'OFICINA' | string | null
  participantes?: { trabajadorId: string; empaco: boolean; entubo: boolean; montoPacaAgua: number | string; extraPacaAgua: number | string; montoPacaHielo?: number | string; extraPacaHielo?: number | string; comision: number | string; trabajador: { nombre: string } }[]
}

export const TURNO_LABEL: Record<string, string> = { MANANA: 'Mañana', TARDE: 'Tarde', NOCHE: 'Noche', JORNADA: 'Jornada completa' }
