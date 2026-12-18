'use client'

import React, { useState, useEffect, useRef, useTransition } from 'react'
import Link from 'next/link'
import { useRouter, usePathname } from 'next/navigation'
import { toast } from 'sonner'
import type { Cliente, FiltroRiesgo, FiltrosActivos, MostrarNegocio, UbicacionMapsFilter } from './types'
import { formatCurrency } from '@/lib/utils'
import { saldoFavorDeFila } from '@/lib/saldo-favor-textos'
import { EmptyState, EmptySearch } from '@/components/empty-state'
import { Tooltip } from '@/components/tooltip'
import { NegociosUbicacionesFilter } from './negocios-ubicaciones-filter'
import { getClienteNegocioStatus } from '@/lib/cliente-filters'
import { NegocioSearchMatch } from '@/components/negocio-search-match'
import {
  normalizarTelefono,
  formatearTelefonoParaInput,
  formatearTelefonoParaCopiar,
  formatearTelefonoParaLlamar,
} from '@/lib/telefono'
import type { NegocioDetail } from '@/components/negocio-detail-modal'
import { warmPedidoFormAssets } from '@/lib/cliente-detail-cache'

interface ClienteTableProps {
  clientes: Cliente[]
  total: number
  page: number
  pageSize: number
  totalPages: number
  search: string
  onSearchChange: (val: string) => void
  onPageChange: (page: number) => void
  fetchError: string | null
  onRetry: () => void
  onReviewPending?: (cliente: Cliente) => void
  onCreateClick: () => void
  onViewCliente: (id: string) => void
  onPrefetchCliente?: (id: string) => void
  onViewNegocio: (negocio: NegocioDetail) => void
  sortBy: 'nombre' | 'createdAt'
  sortDir: 'asc' | 'desc'
  onSortChange: (by: 'nombre' | 'createdAt', dir: 'asc' | 'desc') => void
  selectedClienteId?: string | null
  filtroActivo?: FiltroRiesgo
  filtrosActivos: FiltrosActivos
  allClientesLoading?: boolean
  loading?: boolean
  filterSaldo?: boolean
  /** #696: solo clientes con saldo a favor. */
  filterSaldoFavor?: boolean
  filterFrecuencia?: boolean
  onFilterSaldoChange?: (val: boolean) => void
  onFilterSaldoFavorChange?: (val: boolean) => void
  onFilterFrecuenciaChange?: (val: boolean) => void
}

export const ClienteTable = React.memo(function ClienteTable({
  clientes,
  total,
  page,
  pageSize,
  totalPages,
  search,
  onSearchChange,
  onPageChange,
  fetchError,
  onRetry,
  onCreateClick,
  onReviewPending,
  onViewCliente,
  onPrefetchCliente,
  onViewNegocio,
  sortBy,
  sortDir,
  onSortChange,
  selectedClienteId,
  filtroActivo,
  filtrosActivos,
  allClientesLoading = false,
  loading = false,
  filterSaldo = false,
  filterSaldoFavor = false,
  filterFrecuencia = false,
  onFilterSaldoChange = () => {},
  onFilterSaldoFavorChange = () => {},
  onFilterFrecuenciaChange = () => {},
}: ClienteTableProps) {
  const router = useRouter()
  const pathname = usePathname()
  const [quickActionsRow, setQuickActionsRow] = useState<string | null>(null)
  const quickActionsRef = useRef<HTMLDivElement>(null)
  const [isPending, startTransition] = useTransition()

  // Optimistic UI para filtros URL: el usuario ve el cambio inmediatamente
  // mientras Next.js trae el Server Component actualizado.
  const [optimisticFiltros, setOptimisticFiltros] = useState(filtrosActivos)
  const [optimisticFiltroRiesgo, setOptimisticFiltroRiesgo] = useState(filtroActivo)
  useEffect(() => {
    setOptimisticFiltros(filtrosActivos)
  }, [filtrosActivos])
  useEffect(() => {
    setOptimisticFiltroRiesgo(filtroActivo)
  }, [filtroActivo])

  const navigateWithTransition = (params: URLSearchParams, nextFiltros: FiltrosActivos) => {
    setOptimisticFiltros(nextFiltros)
    startTransition(() => {
      router.push(`${pathname}?${params.toString()}`, { scroll: false })
    })
  }

  useEffect(() => {
    if (!quickActionsRow) return
    function handleClickOutside(e: MouseEvent) {
      if (quickActionsRef.current && !quickActionsRef.current.contains(e.target as Node)) {
        setQuickActionsRow(null)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [quickActionsRow])

  // El filtrado por saldo/frecuencia ya viene aplicado en `clientes` (lo hace
  // el padre sobre la lista completa, antes de paginar). Ver comentario en
  // clientes-client/index.tsx sobre por qué no se filtra acá.
  const hasActiveFilters =
    filterSaldo ||
    filterSaldoFavor ||
    filterFrecuencia ||
    search ||
    optimisticFiltroRiesgo ||
    optimisticFiltros.mostrarNegocio !== 'todos' ||
    optimisticFiltros.ubicacionMaps !== 'todos'

  const clearFilters = () => {
    onFilterSaldoChange(false)
    onFilterSaldoFavorChange(false)
    onFilterFrecuenciaChange(false)
    onSearchChange('')
    setOptimisticFiltroRiesgo(null)
    const params = new URLSearchParams(window.location.search)
    params.delete('bloqueado')
    params.delete('reclamaciones')
    params.delete('noVerificado')
    params.delete('mostrarNegocio')
    params.delete('ubicacionMaps')
    params.delete('search')
    params.delete('page')
    navigateWithTransition(params, { mostrarNegocio: 'todos', ubicacionMaps: 'todos' })
  }

  const clearFiltro = (key: 'mostrarNegocio' | 'ubicacionMaps') => {
    const params = new URLSearchParams(window.location.search)
    params.delete(key)
    navigateWithTransition(params, {
      ...optimisticFiltros,
      [key]: 'todos' as const,
    })
  }

  const toggleFiltroRiesgo = (filtro: FiltroRiesgo) => {
    const params = new URLSearchParams(window.location.search)
    params.delete('bloqueado')
    params.delete('reclamaciones')
    params.delete('noVerificado')
    const nextFiltro = optimisticFiltroRiesgo !== filtro ? filtro : null
    if (nextFiltro) {
      if (nextFiltro === 'bloqueado') params.set('bloqueado', 'true')
      else if (nextFiltro === 'reclamaciones') params.set('reclamaciones', 'gte3')
      else if (nextFiltro === 'noVerificado') params.set('noVerificado', 'true')
    }
    setOptimisticFiltroRiesgo(nextFiltro)
    startTransition(() => {
      router.push(`${pathname}?${params.toString()}`, { scroll: false })
    })
  }

  const UBICACION_CHIP_LABELS: Record<UbicacionMapsFilter, string> = {
    todos: 'Todos',
    cliente: 'Cliente con link',
    clienteSin: 'Cliente sin link',
    negocios: 'Negocio con link',
    negociosSin: 'Negocio sin link',
  }

  const handleFiltrosActivosChange = (key: keyof FiltrosActivos, value: MostrarNegocio | UbicacionMapsFilter) => {
    const params = new URLSearchParams(window.location.search)
    const nextFiltros = { ...optimisticFiltros, [key]: value }
    if (key === 'mostrarNegocio') {
      const val = value as MostrarNegocio
      if (val === 'todos') {
        params.delete('mostrarNegocio')
      } else {
        params.set('mostrarNegocio', val)
      }
      // Footgun prevention: "sin negocio" + filtros de ubicación de negocios = lista vacía garantizada.
      if (val === 'sin') {
        const ubicacion = params.get('ubicacionMaps') as UbicacionMapsFilter | null
        if (ubicacion === 'negocios' || ubicacion === 'negociosSin') {
          params.delete('ubicacionMaps')
          nextFiltros.ubicacionMaps = 'todos'
        }
      }
    } else if (key === 'ubicacionMaps') {
      const val = value as UbicacionMapsFilter
      if (val === 'todos') {
        params.delete('ubicacionMaps')
      } else {
        params.set('ubicacionMaps', val)
      }
    }
    navigateWithTransition(params, nextFiltros)
  }

  return (
    <>
      {/* Search & Filters */}
      <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 mb-4 space-y-3">
        <div className="relative">
          <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            type="text"
            placeholder="Buscar por nombre, teléfono, negocio, barrio..."
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            className="w-full pl-10 pr-10 py-2.5 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition"
          />
          {search && (
            <button
              onClick={() => onSearchChange('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 min-h-[40px] md:min-h-0 px-2 text-gray-400 hover:text-gray-600"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
        {allClientesLoading && (
          <span className="inline-flex items-center gap-1.5 text-xs text-amber-600 animate-pulse">
            <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
            </svg>
            Preparando búsqueda instantánea…
          </span>
        )}

        <NegociosUbicacionesFilter
          mostrarNegocio={optimisticFiltros.mostrarNegocio}
          ubicacionMaps={optimisticFiltros.ubicacionMaps}
          disabled={isPending}
          onChangeMostrarNegocio={(valor) => handleFiltrosActivosChange('mostrarNegocio', valor)}
          onChangeUbicacionMaps={(valor) => handleFiltrosActivosChange('ubicacionMaps', valor)}
        />
        {isPending && (
          <span className="inline-flex items-center gap-1.5 text-xs text-amber-600 animate-pulse">
            <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
            </svg>
            Aplicando filtro…
          </span>
        )}

        <div className="flex flex-wrap gap-2">
          <Tooltip content="Mostrar solo clientes con deuda (saldo pendiente)" position="bottom">
            <button
              onClick={() => onFilterSaldoChange(!filterSaldo)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[40px] md:min-h-0 rounded-full text-xs font-medium border transition ${
                filterSaldo
                  ? 'bg-red-50 border-red-200 text-red-700'
                  : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100'
              }`}
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              Con deuda
              {filterSaldo && <span className="w-1.5 h-1.5 rounded-full bg-red-500" />}
            </button>
          </Tooltip>

          <Tooltip content="Mostrar solo clientes con saldo a favor: dinero suyo que ya tiene la empresa" position="bottom">
            <button
              data-testid="filtro-saldo-favor"
              aria-pressed={filterSaldoFavor}
              onClick={() => onFilterSaldoFavorChange(!filterSaldoFavor)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[40px] md:min-h-0 rounded-full text-xs font-medium border transition ${
                filterSaldoFavor
                  ? 'bg-teal-50 border-teal-300 text-teal-800'
                  : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100'
              }`}
            >
              Con saldo a favor
              {filterSaldoFavor && <span className="w-1.5 h-1.5 rounded-full bg-teal-600" />}
            </button>
          </Tooltip>

          <Tooltip content="Mostrar solo clientes con frecuencia de compra configurada" position="bottom">
            <button
              onClick={() => onFilterFrecuenciaChange(!filterFrecuencia)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[40px] md:min-h-0 rounded-full text-xs font-medium border transition ${
                filterFrecuencia
                  ? 'bg-green-50 border-green-200 text-green-700'
                  : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100'
              }`}
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              Con frecuencia
              {filterFrecuencia && <span className="w-1.5 h-1.5 rounded-full bg-green-500" />}
            </button>
          </Tooltip>

          {/* Filtros de riesgo (vienen del dashboard) */}
          {optimisticFiltroRiesgo === 'bloqueado' && (
            <Tooltip content="Filtro activo: clientes bloqueados — click para quitar" position="bottom">
              <button
                onClick={() => toggleFiltroRiesgo('bloqueado')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border bg-red-50 border-red-200 text-red-700"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                </svg>
                Bloqueados
                <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
              </button>
            </Tooltip>
          )}
          {optimisticFiltroRiesgo === 'reclamaciones' && (
            <Tooltip content="Filtro activo: clientes con 3+ reclamaciones — click para quitar" position="bottom">
              <button
                onClick={() => toggleFiltroRiesgo('reclamaciones')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border bg-orange-50 border-orange-200 text-orange-700"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                </svg>
                Conflictivos (3+)
                <span className="w-1.5 h-1.5 rounded-full bg-orange-500" />
              </button>
            </Tooltip>
          )}
          {optimisticFiltroRiesgo === 'noVerificado' && (
            <Tooltip content="Filtro activo: clientes sin verificar — click para quitar" position="bottom">
              <button
                onClick={() => toggleFiltroRiesgo('noVerificado')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border bg-yellow-50 border-yellow-200 text-yellow-700"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                Sin verificar
                <span className="w-1.5 h-1.5 rounded-full bg-yellow-500" />
              </button>
            </Tooltip>
          )}

          {/* Filtros de negocio / ubicación */}
          {optimisticFiltros.mostrarNegocio === 'con' && (
            <Tooltip content="Filtro activo: clientes con negocio — click para quitar" position="bottom">
              <button
                onClick={() => clearFiltro('mostrarNegocio')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border bg-indigo-50 border-indigo-200 text-indigo-700"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                </svg>
                Con negocio
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-500" />
              </button>
            </Tooltip>
          )}
          {optimisticFiltros.mostrarNegocio === 'sin' && (
            <Tooltip content="Filtro activo: clientes sin negocio — click para quitar" position="bottom">
              <button
                onClick={() => clearFiltro('mostrarNegocio')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border bg-gray-100 border-gray-200 text-gray-600"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                </svg>
                Sin negocio
                <span className="w-1.5 h-1.5 rounded-full bg-gray-400" />
              </button>
            </Tooltip>
          )}
          {optimisticFiltros.ubicacionMaps !== 'todos' && (
            <Tooltip content={`Filtro activo: ${UBICACION_CHIP_LABELS[optimisticFiltros.ubicacionMaps]} — click para quitar`} position="bottom">
              <button
                onClick={() => clearFiltro('ubicacionMaps')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border bg-emerald-50 border-emerald-200 text-emerald-700"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
                {UBICACION_CHIP_LABELS[optimisticFiltros.ubicacionMaps]}
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              </button>
            </Tooltip>
          )}

          {hasActiveFilters && (
            <button
              onClick={clearFilters}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[40px] md:min-h-0 rounded-full text-xs font-medium text-gray-500 hover:text-gray-700 transition"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
              Limpiar filtros
            </button>
          )}
        </div>
      </div>

      {/* Error inline */}
      {fetchError && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <svg className="w-5 h-5 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <p className="text-red-700 text-sm">{fetchError}</p>
          </div>
          <button
            onClick={onRetry}
            className="px-3 py-1.5 min-h-[40px] md:min-h-0 bg-red-600 text-white rounded-lg hover:bg-red-700 text-sm font-medium"
          >
            Reintentar
          </button>
        </div>
      )}

      {/* Results count + sort toggle */}
      {(clientes.length > 0 || total > 0) && (
        <div className="flex items-center justify-between mb-3">
          <p className="text-sm text-gray-500">
            {total === 0 ? (
              '0 clientes'
            ) : (
              <>
                {Math.min((page - 1) * pageSize + 1, total)}-{Math.min(page * pageSize, total)} de {total} clientes
                {hasActiveFilters && ' (filtrados)'}
                {optimisticFiltroRiesgo === 'bloqueado' && ' — bloqueados'}
                {optimisticFiltroRiesgo === 'reclamaciones' && ' — con 3+ reclamaciones'}
                {optimisticFiltroRiesgo === 'noVerificado' && ' — sin verificar'}
                {optimisticFiltros.mostrarNegocio === 'con' && ' — con negocio'}
                {optimisticFiltros.mostrarNegocio === 'sin' && ' — sin negocio'}
                {optimisticFiltros.ubicacionMaps !== 'todos' && ` — ${UBICACION_CHIP_LABELS[optimisticFiltros.ubicacionMaps].toLowerCase()}`}
              </>
            )}
          </p>
          <div className="flex items-center gap-1 text-xs text-gray-500">
            {loading && (
              <span className="inline-flex items-center gap-1.5 text-amber-600 animate-pulse mr-2">
                <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                </svg>
                Cargando…
              </span>
            )}
            <span className="hidden sm:inline">Ordenar:</span>
            <button
              onClick={() => onSortChange('nombre', sortBy === 'nombre' && sortDir === 'asc' ? 'desc' : 'asc')}
              className={`px-2 py-1 min-h-[40px] md:min-h-0 rounded font-medium transition ${sortBy === 'nombre' ? 'bg-blue-50 text-blue-700' : 'hover:bg-gray-100'}`}
            >
              Nombre {sortBy === 'nombre' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
            </button>
            <button
              onClick={() => onSortChange('createdAt', sortBy === 'createdAt' && sortDir === 'asc' ? 'desc' : 'asc')}
              className={`px-2 py-1 min-h-[40px] md:min-h-0 rounded font-medium transition ${sortBy === 'createdAt' ? 'bg-blue-50 text-blue-700' : 'hover:bg-gray-100'}`}
            >
              Fecha {sortBy === 'createdAt' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
            </button>
          </div>
        </div>
      )}

      {/* Client list */}
      <div className="max-w-7xl mx-auto">
        {clientes.length === 0 ? (
          <div className="p-8">
            {search ? (
              <EmptySearch searchTerm={search} onClear={() => onSearchChange('')} />
            ) : hasActiveFilters ? (
              <EmptyState
                icon={
                  <svg className="w-10 h-10" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z" />
                  </svg>
                }
                title="Ningún cliente coincide con los filtros"
                description="Prueba desactivando algunos filtros para ver más resultados"
                actionLabel="Limpiar filtros"
                onAction={clearFilters}
                compact
              />
            ) : total > 0 ? (
              <EmptyState
                icon={
                  <svg className="w-10 h-10" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                  </svg>
                }
                title="No hay clientes en esta página"
                description={`Mostrando ${total} clientes en total, pero esta página está vacía.`}
                actionLabel="Ir a la primera página"
                onAction={() => onPageChange(1)}
                compact
              />
            ) : (
              <EmptyState
                icon={
                  <svg className="w-12 h-12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                  </svg>
                }
                title="No hay clientes registrados"
                description="Los clientes son el corazón de tu negocio. Registra el primero para empezar a hacer pedidos."
                actionLabel="+ Crear primer cliente"
                onAction={onCreateClick}
                guidedSteps={[
                  { label: 'Crear cliente', description: 'Nombre, teléfono y dirección básicos', onClick: onCreateClick },
                  { label: 'Configurar frecuencia', description: 'Opcional: cada cuántos días compra' },
                  { label: 'Crear primer pedido', description: 'Desde la sección Pedidos' },
                ]}
              />
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {clientes.map((cliente) => {
              if (cliente._pendingSync) {
                return (
                  <div
                    key={cliente.id}
                    data-testid="cliente-row-pending"
                    className="grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-4 p-4 bg-amber-50/60 border border-amber-200 border-dashed rounded-lg"
                  >
                    <div className="md:col-span-3 flex items-center gap-2">
                      <div className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white bg-amber-400">
                        {(cliente.nombre || '?').charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <p className="font-semibold text-gray-800 truncate">
                          {cliente.nombre} {cliente.apellido}
                        </p>
                        <p className="text-xs text-amber-700">{formatearTelefonoParaInput(cliente.telefono)}</p>
                      </div>
                    </div>
                    <div className="md:col-span-9 flex items-center">
                      <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-800">
                        {!cliente._syncError && <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                        </svg>}
                        {cliente._syncError ? 'Requiere revisión — no se creó la ficha' : 'Sin conexión — pendiente de confirmación del servidor'}
                      </span>
                      {cliente._syncError && <button type="button" className="ml-2 text-sm font-semibold underline text-amber-900" onClick={() => onReviewPending?.(cliente)}>Revisar borrador</button>}
                    </div>
                  </div>
                )
              }
              return (
                <div
                  key={cliente.id}
                  data-testid={`cliente-row-${cliente.id}`}
                  className={`grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-4 p-4 bg-white border border-gray-200 rounded-lg shadow-sm cursor-pointer transition group relative hover:border-gray-300 hover:shadow-md ${
                    selectedClienteId === cliente.id
                      ? 'border-l-4 border-blue-500 border-blue-500 bg-blue-50'
                      : cliente.saldoPendiente && cliente.saldoPendiente > 0
                        ? 'bg-red-50/30 hover:bg-red-50/60'
                        : 'hover:bg-blue-50/50'
                  }`}
                  onClick={() => onViewCliente(cliente.id)}
                  onPointerEnter={() => onPrefetchCliente?.(cliente.id)}
                >
                  {/* Quick actions menu */}
                  <div className="absolute right-3 top-3 z-10">
                    <button
                      onClick={(e) => { e.stopPropagation(); setQuickActionsRow(quickActionsRow === cliente.id ? null : cliente.id) }}
                      className="p-1.5 min-h-[40px] min-w-[40px] md:min-h-0 md:min-w-0 rounded-lg bg-white/80 hover:bg-white shadow-sm opacity-100 md:opacity-0 md:group-hover:opacity-100 transition text-gray-500 hover:text-gray-700"
                      aria-label="Acciones rápidas"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 5v.01M12 12v.01M12 19v.01M12 6a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2z" />
                      </svg>
                    </button>
                    {quickActionsRow === cliente.id && (
                      <div ref={quickActionsRef} className="absolute right-0 top-8 w-48 bg-white rounded-lg shadow-lg border border-gray-200 py-1 z-20">
                        <a
                          href={formatearTelefonoParaLlamar(cliente.telefono)}
                          onClick={(e) => e.stopPropagation()}
                          className="flex items-center gap-2 px-3 py-2 min-h-[40px] md:min-h-0 text-sm text-gray-700 hover:bg-gray-50"
                        >
                          <svg className="w-4 h-4 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
                          </svg>
                          Llamar
                        </a>
                        <Link
                          href={`/pedidos?new=1&clienteId=${cliente.id}`}
                          onClick={(e) => e.stopPropagation()}
                          onPointerEnter={() => warmPedidoFormAssets(cliente.id)}
                          onFocus={() => warmPedidoFormAssets(cliente.id)}
                          className="flex items-center gap-2 px-3 py-2 min-h-[40px] md:min-h-0 text-sm text-gray-700 hover:bg-gray-50"
                        >
                          <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
                          </svg>
                          Crear pedido
                        </Link>
                        <button
                          onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(formatearTelefonoParaCopiar(cliente.telefono)); toast.success('Teléfono copiado'); setQuickActionsRow(null) }}
                          className="flex items-center gap-2 w-full px-3 py-2 min-h-[40px] md:min-h-0 text-sm text-gray-700 hover:bg-gray-50"
                        >
                          <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
                          </svg>
                          Copiar teléfono
                        </button>
                        {cliente.direccion && (
                          <button
                            onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(cliente.direccion || ''); toast.success('Dirección copiada'); setQuickActionsRow(null) }}
                            className="flex items-center gap-2 w-full px-3 py-2 min-h-[40px] md:min-h-0 text-sm text-gray-700 hover:bg-gray-50"
                          >
                            <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
                            </svg>
                            Copiar dirección
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  {/* Client name + badges */}
                  <div className="md:col-span-3">
                    <div className="flex items-center gap-2">
                      <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white ${
                        cliente.saldoPendiente && cliente.saldoPendiente > 0
                          ? 'bg-red-500'
                          : 'bg-blue-500'
                      }`}>
                        {cliente.nombre.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <p className="font-semibold text-gray-800 truncate">
                          {cliente.nombre} {cliente.apellido}
                        </p>
                        
                        {(() => {
                          if (!search || !cliente.contactos) return null
                          const term = search.toLowerCase()
                          const termTelefono = normalizarTelefono(term)
                          const matchTelefono = termTelefono.length > 0
                            ? (tel: string) => normalizarTelefono(tel).includes(termTelefono)
                            : () => false
                          const matched = cliente.contactos.find(ct =>
                            ct.nombre.toLowerCase().includes(term) ||
                            matchTelefono(ct.telefono) ||
                            ct.relacion?.toLowerCase().includes(term)
                          )
                          if (!matched) return null
                          return (
                            <p className="text-xs text-amber-600 font-medium truncate">
                              👤 {matched.nombre}{matched.relacion ? ` (${matched.relacion})` : ''} — {formatearTelefonoParaInput(matched.telefono)}
                            </p>
                          )
                        })()}
                        {search && (
                          <NegocioSearchMatch
                            cliente={cliente}
                            search={search}
                            onViewNegocio={onViewNegocio}
                            onViewCliente={onViewCliente}
                          />
                        )}
                        {(() => {
                          const status = getClienteNegocioStatus(cliente)
                          if (!status.tieneNegocio && !status.clienteConLink) return null
                          return (
                            <div className="flex flex-wrap items-center gap-1.5 mt-1">
                              {status.totalNegociosActivos > 0 && (
                                <span
                                  className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                    status.negociosSinLink === 0
                                      ? 'bg-green-100 text-green-700'
                                      : status.negociosConLink > 0
                                        ? 'bg-amber-100 text-amber-700'
                                        : 'bg-red-100 text-red-700'
                                  }`}
                                  title={`${status.negociosConLink} de ${status.totalNegociosActivos} negocios con link de Maps`}
                                >
                                  <span>🏪</span>
                                  {status.negociosConLink}/{status.totalNegociosActivos} con link
                                </span>
                              )}
                              
                              {status.clienteConLink && (
                                <span className="text-blue-500 text-xs" title="Cliente tiene link de Maps">📍</span>
                              )}
                            </div>
                          )
                        })()}
                      </div>
                    </div>
                    {/* Mobile-only badges */}
                    <div className="flex flex-wrap gap-1 mt-1 md:hidden">
                      {cliente.saldoPendiente != null && cliente.saldoPendiente > 0 && (
                        <span className="px-1.5 py-0.5 bg-red-100 text-red-700 text-[10px] font-medium rounded">
                          Saldo: {formatCurrency(cliente.saldoPendiente)}
                        </span>
                      )}
                      {saldoFavorDeFila(cliente) > 0 && (
                        <span data-testid="chip-saldo-favor-movil" className="px-1.5 py-0.5 bg-teal-50 text-teal-800 border border-teal-200 text-[10px] font-semibold rounded">
                          A favor: {formatCurrency(saldoFavorDeFila(cliente))}
                        </span>
                      )}
                      {cliente.plantillaRecurrente?.activo && (
                        <span className="px-1.5 py-0.5 bg-indigo-100 text-indigo-700 text-[10px] font-medium rounded inline-flex items-center gap-0.5">
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                          </svg>
                          Cada {cliente.plantillaRecurrente.cadaNDias}d
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Phone */}
                  <div className="md:col-span-2 text-sm text-gray-600">
                    <div className="flex items-center gap-1.5">
                      <svg className="w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
                      </svg>
                      <span className="truncate">{formatearTelefonoParaInput(cliente.telefono)}</span>
                      {cliente.contactos && cliente.contactos.length > 0 && (
                        <span className="text-gray-400" title={`${cliente.contactos.length} contacto(s) adicional(es)`}>👥</span>
                      )}
                    </div>
                  </div>

                  {/* Zone */}
                  <div className="md:col-span-2 text-sm text-gray-600">
                    {cliente.barrio ? (
                      <div className="flex items-center gap-1.5">
                        <svg className="w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
                        </svg>
                        <span className="truncate">{cliente.barrio}</span>
                        {cliente.linkUbicacion && <span className="text-blue-500" title="Tiene ubicación en mapa">📍</span>}
                      </div>
                    ) : (
                      <span className="text-gray-400">-</span>
                    )}
                  </div>

                  {/* Frequency */}
                  <div className="md:col-span-2 text-sm">
                    {cliente.plantillaRecurrente?.activo ? (
                      <Tooltip content={`Pedidos recurrentes activos — cada ${cliente.plantillaRecurrente.cadaNDias} días`} position="top">
                        <span className="inline-flex items-center gap-1 text-indigo-600 font-medium">
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                          </svg>
                          Cada {cliente.plantillaRecurrente.cadaNDias} días
                        </span>
                      </Tooltip>
                    ) : (
                      <span className="text-gray-400">Sin frecuencia</span>
                    )}
                  </div>

                  {/* Balance */}
                  <div className="md:col-span-2 flex flex-col items-end gap-0.5 text-right">
                    {cliente.saldoPendiente && cliente.saldoPendiente > 0 ? (
                      <Tooltip content={`Este cliente debe ${formatCurrency(cliente.saldoPendiente)}`} position="top">
                        <span className="inline-flex items-center gap-1 text-red-600 font-bold">
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                          {formatCurrency(cliente.saldoPendiente)}
                        </span>
                      </Tooltip>
                    ) : (
                      <span className="text-green-600 text-sm font-medium">Al día</span>
                    )}
                    {saldoFavorDeFila(cliente) > 0 && (
                      <Tooltip content={`Tiene ${formatCurrency(saldoFavorDeFila(cliente))} a favor: dinero suyo que se descuenta de su próximo pedido.`} position="top">
                        <span data-testid="chip-saldo-favor" className="inline-flex items-center rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-xs font-semibold text-teal-800">
                          A favor {formatCurrency(saldoFavorDeFila(cliente))}
                        </span>
                      </Tooltip>
                    )}
                  </div>

                  {/* Orders count + alert indicator */}
                  <div className="md:col-span-1 text-center">
                    <div className="flex items-center justify-center gap-1.5">
                      <span className="text-sm text-gray-500">{cliente._count?.pedidos || 0}</span>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between mt-6" data-testid="clientes-pagination">
            <p className="text-sm text-gray-500">
              Página {page} de {totalPages}
            </p>
            <div className="flex items-center gap-2">
              <button
                onClick={() => onPageChange(page - 1)}
                disabled={page <= 1}
                className="px-3 py-2 min-h-[40px] md:min-h-0 text-sm font-medium rounded-lg border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition"
              >
                Anterior
              </button>
              <button
                onClick={() => onPageChange(page + 1)}
                disabled={page >= totalPages}
                className="px-3 py-2 min-h-[40px] md:min-h-0 text-sm font-medium rounded-lg border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition"
              >
                Siguiente
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  )
})


