'use client'

import { useState, useRef, useEffect, useMemo, useCallback } from 'react'

import type { IdentidadComercialFactura } from '@/lib/factura-identidad-comercial'
import { matchCliente, meetsMinSearchLength, MIN_SEARCH_CHARS } from '@/lib/cliente-search'

export interface ClienteOption {
  id: string
  nombre: string
  apellido: string | null
  telefono: string
  direccion: string | null
}

export interface NegocioOption {
  id: string
  nombre: string
  clienteId: string
  titularNombre: string
  barrio: string | null
  direccion: string | null
}

export interface FacturaOption {
  identidadComercial?: IdentidadComercialFactura
  id: string
  numero: string
  clienteNombre: string | null
  fecha: string
}

export type UnifiedSelection =
  | { type: 'cliente'; id: string }
  | { type: 'factura'; id: string }
  | { type: 'negocio'; id: string }
  | null

interface UnifiedSearchProps {
  clientes: ClienteOption[]
  negocios?: NegocioOption[]
  facturas: FacturaOption[]
  selection: UnifiedSelection
  onChange: (selection: UnifiedSelection) => void
  placeholder?: string
  /** Avisa cada vez que cambia el texto escrito (para buscar en el servidor). */
  onQueryChange?: (query: string) => void
  /**
   * Los resultados ya vienen filtrados desde el servidor: no se vuelven a
   * filtrar en memoria. Evita que la búsqueda quede limitada a la página
   * cargada de una lista paginada.
   */
  remote?: boolean
  /** Texto a mostrar cuando hay selección y esa opción ya no está en las listas. */
  selectedLabel?: string
}

const SIN_NEGOCIOS: NegocioOption[] = []

export function UnifiedSearch({
  clientes,
  negocios = SIN_NEGOCIOS,
  facturas,
  selection,
  onChange,
  placeholder = 'Buscar cliente o factura...',
  onQueryChange,
  remote = false,
  selectedLabel: selectedLabelProp,
}: UnifiedSearchProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const selectedLabel = useMemo(() => {
    if (!selection) return ''
    if (selectedLabelProp) return selectedLabelProp
    if (selection.type === 'cliente') {
      const c = clientes.find(x => x.id === selection.id)
      return c ? `${c.nombre} ${c.apellido || ''}`.trim() : ''
    }
    if (selection.type === 'negocio') return negocios.find(n => n.id === selection.id)?.nombre ?? ''
    if (selection.type === 'factura') {
      const f = facturas.find(x => x.id === selection.id)
      return f ? `#${f.numero}` : ''
    }
    return ''
  }, [selection, selectedLabelProp, clientes, negocios, facturas])

  const meetsMinLength = useMemo(() => meetsMinSearchLength(query), [query])

  const filteredClientes = useMemo(() => {
    if (remote) return clientes.slice(0, 8)
    if (!meetsMinLength) return clientes.slice(0, 5)
    return clientes
      .filter(c => matchCliente(c, query))
      .slice(0, 5)
  }, [clientes, query, meetsMinLength, remote])

  const filteredFacturas = useMemo(() => {
    if (remote) return facturas.slice(0, 8)
    if (!meetsMinLength) return facturas.slice(0, 5)
    const q = query.toLowerCase()
    return facturas
      .filter(
        f =>
          f.numero.toLowerCase().includes(q) ||
          (f.clienteNombre || '').toLowerCase().includes(q)
      )
      .slice(0, 5)
  }, [facturas, query, meetsMinLength, remote])

  const filteredNegocios = useMemo(() => negocios.slice(0, 8), [negocios])
  const totalResults = filteredClientes.length + filteredNegocios.length + filteredFacturas.length
  const showMinLengthHint = !meetsMinLength && query.trim().length > 0

  const handleSelectCliente = useCallback(
    (id: string) => {
      onChange({ type: 'cliente', id })
      setOpen(false)
      setQuery('')
      onQueryChange?.('')
      setHighlightedIndex(-1)
      inputRef.current?.blur()
    },
    [onChange, onQueryChange]
  )

  const handleSelectNegocio = useCallback(
    (id: string) => {
      onChange({ type: 'negocio', id })
      setOpen(false)
      setQuery('')
      onQueryChange?.('')
      setHighlightedIndex(-1)
      inputRef.current?.blur()
    },
    [onChange, onQueryChange]
  )

  const handleSelectFactura = useCallback(
    (id: string) => {
      onChange({ type: 'factura', id })
      setOpen(false)
      setQuery('')
      onQueryChange?.('')
      setHighlightedIndex(-1)
      inputRef.current?.blur()
    },
    [onChange, onQueryChange]
  )

  const handleClear = useCallback(() => {
    onChange(null)
    setQuery('')
    onQueryChange?.('')
    inputRef.current?.focus()
  }, [onChange, onQueryChange])

  useEffect(() => {
    if (!open) return
    const handleClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [open])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setOpen(true)
        setHighlightedIndex(prev => Math.min(prev + 1, totalResults - 1))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setHighlightedIndex(prev => Math.max(prev - 1, -1))
      } else if (e.key === 'Enter') {
        e.preventDefault()
        if (highlightedIndex >= 0 && highlightedIndex < filteredClientes.length) {
          handleSelectCliente(filteredClientes[highlightedIndex].id)
        } else if (highlightedIndex >= filteredClientes.length && highlightedIndex < filteredClientes.length + filteredNegocios.length) {
          handleSelectNegocio(filteredNegocios[highlightedIndex - filteredClientes.length].id)
        } else if (highlightedIndex >= filteredClientes.length + filteredNegocios.length && highlightedIndex < totalResults) {
          const fi = highlightedIndex - filteredClientes.length - filteredNegocios.length
          handleSelectFactura(filteredFacturas[fi].id)
        }
      } else if (e.key === 'Escape') {
        setOpen(false)
        inputRef.current?.blur()
      }
    },
    [filteredClientes, filteredNegocios, filteredFacturas, highlightedIndex, totalResults, handleSelectCliente, handleSelectNegocio, handleSelectFactura]
  )

  useEffect(() => {
    if (highlightedIndex < 0 || !listRef.current) return
    const item = listRef.current.querySelector(`[data-hl="${highlightedIndex}"]`)
    if (item) item.scrollIntoView({ block: 'nearest' })
  }, [highlightedIndex])

  return (
    <div ref={containerRef} className="relative w-full max-w-md">
      <div className="relative">
        <input
          ref={inputRef}
          type="text"
          value={selection ? selectedLabel : query}
          onChange={e => {
            if (selection) onChange(null)
            setQuery(e.target.value)
            onQueryChange?.(e.target.value)
            setOpen(true)
            setHighlightedIndex(-1)
          }}
          onFocus={() => {
            if (!selection) setOpen(true)
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className="w-full px-3 py-1.5 pr-8 border border-gray-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
        />
        {selection && (
          <button
            onClick={handleClear}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-0.5"
            aria-label="Limpiar selecci\u00f3n"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>

      {open && !selection && (
        <div
          ref={listRef}
          className="absolute z-50 mt-1 w-full bg-white border border-gray-200 rounded-lg shadow-lg max-h-80 overflow-y-auto"
        >
          {showMinLengthHint ? (
            <div className="px-3 py-2 text-xs text-gray-500 text-center">
              Escribe al menos {MIN_SEARCH_CHARS} caracteres para buscar...
            </div>
          ) : totalResults === 0 ? (
            <div className="px-3 py-2 text-sm text-gray-500 text-center">
              {query ? 'Sin resultados' : 'Escribe para buscar...'}
            </div>
          ) : (
            <>
              {filteredClientes.length > 0 && (
                <div>
                  <div className="px-3 py-1.5 text-xs font-semibold text-gray-400 uppercase tracking-wider bg-gray-50 border-b border-gray-100 sticky top-0">
                    Clientes
                  </div>
                  {filteredClientes.map((c, i) => (
                    <button
                      key={c.id}
                      data-hl={i}
                      onClick={() => handleSelectCliente(c.id)}
                      onMouseEnter={() => setHighlightedIndex(i)}
                      className={`w-full text-left px-3 py-2 transition ${
                        i === highlightedIndex ? 'bg-blue-50' : 'hover:bg-gray-50'
                      }`}
                    >
                      <p className="text-sm font-medium text-gray-900">
                        {c.nombre} {c.apellido || ''}
                      </p>
                      <p className="text-xs text-gray-500">{c.telefono}</p>
                    </button>
                  ))}
                </div>
              )}
              {filteredNegocios.length > 0 && (
                <div>
                  <div className="px-3 py-1.5 text-xs font-semibold text-gray-500 uppercase tracking-wider bg-gray-50 border-b border-gray-100 sticky top-0">
                    Negocios
                  </div>
                  {filteredNegocios.map((n, i) => {
                    const idx = filteredClientes.length + i
                    return <button key={n.id} data-hl={idx}
                      onClick={() => handleSelectNegocio(n.id)}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      className={`w-full text-left px-3 py-2 transition ${idx === highlightedIndex ? 'bg-blue-50' : 'hover:bg-gray-50'}`}>
                      <p className="text-sm font-medium text-gray-900">{n.nombre}</p>
                      <p className="text-xs text-gray-500">Titular: {n.titularNombre}{n.barrio ? ` · ${n.barrio}` : ''}{n.direccion ? ` · ${n.direccion}` : ''}</p>
                    </button>
                  })}
                </div>
              )}
              {filteredFacturas.length > 0 && (
                <div>
                  <div className="px-3 py-1.5 text-xs font-semibold text-gray-400 uppercase tracking-wider bg-gray-50 border-b border-gray-100 sticky top-0">
                    Facturas
                  </div>
                  {filteredFacturas.map((f, i) => {
                    const idx = filteredClientes.length + filteredNegocios.length + i
                    return (
                      <button
                        key={f.id}
                        data-hl={idx}
                        onClick={() => handleSelectFactura(f.id)}
                        onMouseEnter={() => setHighlightedIndex(idx)}
                        className={`w-full text-left px-3 py-2 transition ${
                          idx === highlightedIndex ? 'bg-blue-50' : 'hover:bg-gray-50'
                        } ${i > 0 ? 'border-t border-gray-100' : ''}`}
                      >
                        <p className="text-sm font-medium text-gray-900">
                          #{f.numero}{f.identidadComercial?.estado === 'NEGOCIO' ? ` · ${f.identidadComercial.negocioNombre}` : ''}
                        </p>
                        <p className="text-xs text-gray-500">
                          {f.clienteNombre || 'N/A'} —{' '}
                          {new Date(f.fecha).toLocaleDateString('es-CO')}
                        </p>
                      </button>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
