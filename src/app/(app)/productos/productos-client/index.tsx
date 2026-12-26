'use client'

import { useState, useRef } from 'react'
import { toast } from 'sonner'
import { useConfirm } from '@/components/confirm-modal'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/empty-state'
import { Modal } from '@/components/modal'
import type { PrecioVolumen, PreciosClientProps, HistorialEntry } from './types'
import { formatCOP, tierLabel } from './types'
import { PreciosBotellon } from './precios-botellon'
import { buscarCruce, etiquetaRango, huecosParaMostrar, textoHuecos, vistaPorCanal, type RangoPrecio } from '@/lib/precios-rangos'

/** Extrae el primer mensaje de error de fieldErrors (Record<string, string[]>) */
function firstFieldError(fieldErrors?: Record<string, string[]>): string | undefined {
  if (!fieldErrors) return undefined
  const entries = Object.entries(fieldErrors)
  for (const [, messages] of entries) {
    if (messages.length > 0) return messages[0]
  }
  return undefined
}

/** Construye un mensaje de error legible desde la respuesta del API */
function extractErrorMessage(data: { error?: { message?: string; formErrors?: string[]; fieldErrors?: Record<string, string[]> } }, fallback: string): string {
  return data.error?.message
    || data.error?.formErrors?.[0]
    || firstFieldError(data.error?.fieldErrors)
    || fallback
}

/** Rangos del producto en el formato de las reglas puras (#1056). */
function aRangos(precios: PrecioVolumen[]): RangoPrecio[] {
  return precios.map((t) => ({ id: t.id, canal: t.canal ?? 'AMBOS', cantMin: t.cantMin, cantMax: t.cantMax }))
}

/** Valida si ya existe un rango activo que empieza en esa cantidad y canal. */
function cantMinExists(tiers: PrecioVolumen[], cantMin: number, canal: PrecioVolumen['canal']): boolean {
  return tiers.some(t => t.cantMin === cantMin && (t.canal ?? 'AMBOS') === canal)
}

/**
 * #1060 F2: en celular cada rango se muestra como una tarjeta (la misma tabla, solo con estilos:
 * sin duplicar los controles de edición). En escritorio no cambia nada.
 */
const CELDA_TARJETA = 'py-2.5 px-3 max-md:flex max-md:items-center max-md:justify-between max-md:gap-3 max-md:px-0 max-md:py-1 max-md:before:content-[attr(data-label)] max-md:before:text-xs max-md:before:text-muted-foreground'

/** Canal con nombre corto; «Ambos» no se muestra para no sumar ruido. */
function nombreCanal(canal: PrecioVolumen['canal'] | undefined): string | null {
  return canal === 'PUNTO' ? 'Punto' : canal === 'DOMICILIO' ? 'Domicilio' : null
}

export default function ProductosClient({ productos: initialProductos, isAdmin = false }: PreciosClientProps) {
  const { confirm, modal } = useConfirm()
  const [productos, setProductos] = useState(initialProductos)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editValue, setEditValue] = useState('')
  const [saving, setSaving] = useState(false)

  // commit 1.1 plan antifraude: estado para el editor de precioMinimo
  // (separado del editor de precio para no acoplarlos).
  const [editingMinimoId, setEditingMinimoId] = useState<string | null>(null)
  const [editMinimoValue, setEditMinimoValue] = useState('')
  const [savingMinimo, setSavingMinimo] = useState(false)

  const [modalOpen, setModalOpen] = useState(false)
  const [modalProductoId, setModalProductoId] = useState<string | null>(null)
  const [modalCantMin, setModalCantMin] = useState('')
  const [modalCantMax, setModalCantMax] = useState('')
  const [modalCanal, setModalCanal] = useState<PrecioVolumen['canal']>('AMBOS')
  const [modalPrecio, setModalPrecio] = useState('')

  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyProducto, setHistoryProducto] = useState<string>('')
  const [historyData, setHistoryData] = useState<HistorialEntry[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)

  // Modal de impacto de precios
  const [impactoOpen, setImpactoOpen] = useState(false)
  const [impactoLoading, setImpactoLoading] = useState(false)
  const [impactoData, setImpactoData] = useState<{
    productoNombre: string
    productoCodigo: string
    precioActual: number
    precioNuevo: number
    cambioPorcentaje: number
    clientesAfectados: Array<{ id: string; nombre: string; precioEspecial: number; desviacion: number }>
    pedidosPendientes: number
    rangosExistentes: Array<{ cantMin: number; cantMax: number | null; precio: number }>
  } | null>(null)
  const impactoConfirmCallback = useRef<(() => Promise<void>) | null>(null)

  function startEdit(precio: PrecioVolumen) {
    const currentPrice = Number(precio.precio)
    setEditingId(precio.id)
    setEditValue(String(currentPrice))
  }

  function cancelEdit() {
    setEditingId(null)
    setEditValue('')
  }

  // commit 1.1: handlers para precioMinimo (separados del editor de precio)
  function startEditMinimo(precio: PrecioVolumen) {
    setEditingMinimoId(precio.id)
    setEditMinimoValue(precio.precioMinimo !== null ? String(precio.precioMinimo) : '')
  }

  function cancelEditMinimo() {
    setEditingMinimoId(null)
    setEditMinimoValue('')
  }

  async function saveMinimo(precioId: string) {
    // Trim y validacion: vacio = sin restriccion (null)
    const trimmed = editMinimoValue.trim()
    let newMinimo: number | null
    if (trimmed === '') {
      newMinimo = null
    } else {
      const parsed = parseFloat(trimmed)
      if (isNaN(parsed) || parsed < 0) {
        toast.error('Ingrese un numero valido mayor o igual a 0, o deje vacio para sin restriccion')
        return
      }
      newMinimo = parsed
    }

    // Buscar el producto y el precio existente para obtener el precio
    // (el endpoint PATCH requiere precio aunque no cambie).
    const producto = productos.find(p => p.precios.some(pr => pr.id === precioId))
    if (!producto) {
      toast.error('Producto no encontrado')
      return
    }
    const precioActual = producto.precios.find(pr => pr.id === precioId)
    if (!precioActual) {
      toast.error('Precio no encontrado')
      return
    }

    setSavingMinimo(true)
    try {
      const res = await fetch('/api/precios', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          precioVolumenId: precioId,
          precio: Number(precioActual.precio), // sin cambio
          precioMinimo: newMinimo,
        }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error?.message ?? 'Error guardando')
      }
      // Actualizar estado local
      setProductos((prev) =>
        prev.map((p) => ({
          ...p,
          precios: p.precios.map((pr) =>
            pr.id === precioId ? { ...pr, precioMinimo: newMinimo } : pr,
          ),
        })),
      )
      toast.success(newMinimo === null ? 'Sin restriccion (alerta deshabilitada)' : `Minimo guardado: ${formatCOP(newMinimo)}`)
      cancelEditMinimo()
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : 'Unknown'
      toast.error(`Error: ${errMsg}`)
    } finally {
      setSavingMinimo(false)
    }
  }

  async function savePrice(precioId: string) {
    const newPrice = parseFloat(editValue)
    if (isNaN(newPrice) || newPrice <= 0) {
      toast.error('Ingrese un precio valido mayor a 0')
      return
    }

    // Buscar el producto que contiene este precio
    const producto = productos.find(p => p.precios.some(pr => pr.id === precioId))
    if (!producto) {
      toast.error('Producto no encontrado')
      return
    }

    // Verificar impacto antes de guardar
    setImpactoLoading(true)
    try {
      const res = await fetch(`/api/precios/impacto?productoId=${producto.id}&precioNuevo=${newPrice}`)
      if (res.ok) {
        const result = await res.json()
        if (result.impacto) {
          setImpactoData(result.impacto)
          setImpactoOpen(true)
          impactoConfirmCallback.current = async () => {
            await doSavePrice(precioId, newPrice)
          }
          return
        }
      }
    } catch (error) {
      console.error('Error fetching impact:', error)
    } finally {
      setImpactoLoading(false)
    }

    // Si no hay impacto o error, guardar directamente
    await doSavePrice(precioId, newPrice)
  }

  async function doSavePrice(precioId: string, newPrice: number) {
    setSaving(true)
    try {
      const res = await fetch('/api/precios', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ precioVolumenId: precioId, precio: newPrice }),
      })
      if (res.ok) {
        toast.success('Precio actualizado')
        setProductos(prev => prev.map(p => ({
          ...p,
          precios: p.precios.map(pr => pr.id === precioId ? { ...pr, precio: newPrice } : pr)
        })))
        cancelEdit()
      } else {
        const data = await res.json().catch(() => ({}))
        toast.error(extractErrorMessage(data, 'Error actualizando precio'))
      }
    } catch {
      toast.error('Error de conexión')
    } finally {
      setSaving(false)
    }
  }

  async function deleteTier(precio: PrecioVolumen) {
    // #1060 F2: «Desactivar», no se borra; el servidor ya hace baja lógica y se reactiva desde «Inactivos».
    const label = etiquetaRango({ canal: precio.canal ?? 'AMBOS', cantMin: precio.cantMin, cantMax: precio.cantMax })
    const ok = await confirm(
      `¿Desactivar el rango «${label}»? Sin este rango esas cantidades usarán otro rango activo o, si no hay, el precio base del producto. No se borra: podrás reactivarlo desde «Inactivos». Los pedidos existentes mantienen su precio.`
    )
    if (!ok) return
    try {
      const res = await fetch(`/api/precios/${precio.id}`, { method: 'DELETE' })
      if (res.ok) {
        toast.success('Rango desactivado')
        setProductos(prev => prev.map(p => p.id !== precio.productoId ? p : ({
          ...p,
          precios: p.precios.filter(pr => pr.id !== precio.id),
          preciosInactivos: [...(p.preciosInactivos ?? []).filter(pr => pr.id !== precio.id), { ...precio, activo: false }]
            .sort((a, b) => a.cantMin - b.cantMin),
        })))
      } else {
        const data = await res.json().catch(() => ({}))
        toast.error(extractErrorMessage(data, 'Error desactivando rango'))
      }
    } catch {
      toast.error('Error de conexión')
    }
  }

  /** #1060 F2: reactivar un rango desactivado desde «Inactivos». */
  async function reactivarTier(precio: PrecioVolumen) {
    try {
      const res = await fetch(`/api/precios/${precio.id}/restore`, { method: 'PATCH' })
      if (res.ok) {
        toast.success('Rango reactivado')
        setProductos(prev => prev.map(p => p.id !== precio.productoId ? p : ({
          ...p,
          precios: [...p.precios.filter(pr => pr.id !== precio.id), { ...precio, activo: true }].sort((a, b) => a.cantMin - b.cantMin),
          preciosInactivos: (p.preciosInactivos ?? []).filter(pr => pr.id !== precio.id),
        })))
      } else {
        const data = await res.json().catch(() => ({}))
        toast.error(extractErrorMessage(data, 'No se pudo reactivar el rango'))
      }
    } catch {
      toast.error('Error de conexión')
    }
  }

  async function restoreTierFromHistory(tierId: string) {
    const ok = await confirm(
      `¿Restaurar este rango? Volvera a estar disponible para nuevos pedidos.`
    )
    if (!ok) return
    try {
      const res = await fetch(`/api/precios/${tierId}/restore`, { method: 'PATCH' })
      if (res.ok) {
        toast.success('Rango restaurado')
        // Refresh history to reflect the change
        const producto = productos.find(p => p.id === historyProducto)
        if (producto) {
          await openHistory(producto.id, producto.codigo)
        }
        // Refresh productos to get the restored tier
        window.location.reload()
      } else {
        const data = await res.json().catch(() => ({}))
        toast.error(extractErrorMessage(data, 'Error restaurando rango'))
      }
    } catch {
      toast.error('Error de conexión')
    }
  }

  async function addTier() {
    if (!modalProductoId || !modalCantMin || !modalPrecio) {
      toast.error('Complete cantidad mínima y precio')
      return
    }
    const cantMin = parseInt(modalCantMin)
    const cantMax = modalCantMax ? parseInt(modalCantMax) : null
    const precio = parseFloat(modalPrecio)
    if (isNaN(cantMin) || cantMin < 1 || isNaN(precio) || precio <= 0) {
      toast.error('Valores inválidos')
      return
    }

    // Validación cliente: cantMin duplicado en el mismo canal
    const producto = productos.find(p => p.id === modalProductoId)
    if (producto && cantMinExists(producto.precios, cantMin, modalCanal)) {
      toast.error(`Ya existe un rango que empieza en ${cantMin} para este canal. Usa un valor diferente o edita el rango existente.`)
      return
    }

    // Validación cliente: cantMax < cantMin
    if (cantMax !== null && cantMax < cantMin) {
      toast.error('La cantidad máxima debe ser mayor o igual a la cantidad mínima')
      return
    }

    // Aviso inmediato si se cruza con un rango activo (el servidor lo vuelve a comprobar)
    const cruce = producto ? buscarCruce({ canal: modalCanal, cantMin, cantMax }, aRangos(producto.precios)) : null
    if (cruce) {
      toast.error(`El rango se cruza con «${etiquetaRango(cruce)}». Ajusta «Desde» y «Hasta», o edita ese rango.`)
      return
    }

    await doAddTier(modalProductoId, cantMin, cantMax, precio, false, modalCanal)
  }

  async function doAddTier(productoId: string, cantMin: number, cantMax: number | null, precio: number, force = false, canal: PrecioVolumen['canal'] = 'AMBOS') {
    try {
      const res = await fetch('/api/precios', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productoId, cantMin, cantMax, precio, force, canal }),
      })
      if (res.ok) {
        const data = await res.json()
        toast.success('Rango agregado')
        setProductos(prev => prev.map(p => p.id === productoId ? {
          ...p,
          // si se reactivó una fila existente, se reemplaza en lugar de duplicarla
        precios: [...p.precios.filter(t => t.id !== data.tier.id), data.tier].sort((a, b) => a.cantMin - b.cantMin)
        } : p))
        setModalOpen(false)
        setModalProductoId(null)
        setModalCantMin('')
        setModalCanal('AMBOS')
        setModalCantMax('')
        setModalPrecio('')
      } else {
        const data = await res.json().catch(() => ({}))

        // Handle inactive tier blocking: prompt user to force delete
        if (res.status === 409 && data.error?.code === 'INACTIVE_TIER_BLOCKING') {
          const ok = await confirm(data.error.message || '¿Deseas reactivar el rango desactivado con los valores nuevos? No se borra nada.')
          if (ok) {
            await doAddTier(productoId, cantMin, cantMax, precio, true, canal)
          }
          return
        }

        toast.error(extractErrorMessage(data, 'Error agregando rango'))
      }
    } catch {
      toast.error('Error de conexión')
    }
  }

  async function openHistory(productoId: string, productoCodigo: string) {
    setHistoryProducto(productoCodigo)
    setHistoryOpen(true)
    setHistoryLoading(true)
    try {
      const res = await fetch(`/api/precios/historial?productoId=${encodeURIComponent(productoId)}`)
      if (res.ok) {
        const data = await res.json()
        setHistoryData(data.historial || [])
      }
    } catch {
      toast.error('Error cargando historial')
    } finally {
      setHistoryLoading(false)
    }
  }

  async function updateProductoConfig(productoId: string, data: { aplicaDomicilio?: boolean; sobreCostoDomicilio?: number; precioBase?: number; precioRecogidaDomicilio?: number | null }): Promise<boolean> {
    // Si se cambia precioBase, verificar impacto antes de guardar
    if (data.precioBase !== undefined) {
      setImpactoLoading(true)
      try {
        const res = await fetch(`/api/precios/impacto?productoId=${productoId}&precioNuevo=${data.precioBase}`)
        if (res.ok) {
          const result = await res.json()
          if (result.impacto) {
            setImpactoData(result.impacto)
            setImpactoOpen(true)
            impactoConfirmCallback.current = async () => {
              await doUpdateProductoConfig(productoId, data)
            }
            return false
          }
        }
      } catch (error) {
        console.error('Error fetching impact:', error)
      } finally {
        setImpactoLoading(false)
      }
    }

    // Si no es precioBase o no hay impacto, guardar directamente
    return doUpdateProductoConfig(productoId, data)
  }

  async function doUpdateProductoConfig(productoId: string, data: { aplicaDomicilio?: boolean; sobreCostoDomicilio?: number; precioBase?: number; precioRecogidaDomicilio?: number | null }): Promise<boolean> {
    try {
      const res = await fetch('/api/productos', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productoId, ...data }),
      })
      if (res.ok) {
        toast.success('Configuración actualizada')
        setProductos(prev => prev.map(p => p.id === productoId ? {
          ...p,
          ...data,
        } : p))
        return true
      } else {
        const data = await res.json().catch(() => ({}))
        toast.error(extractErrorMessage(data, 'Error actualizando configuración'))
        return false
      }
    } catch {
      toast.error('Error de conexión')
      return false
    }
  }

  return (
    <div className="p-4 space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Productos</h1>
        <p className="text-sm text-muted-foreground mt-1">Gestiona productos y sus precios por volumen</p>
      </div>

      {productos.length === 0 ? (
        <EmptyState
          icon={<svg className="w-12 h-12" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" /></svg>}
          title="No hay productos configurados"
          description="Agrega productos para definir sus precios por volumen"
        />
      ) : (
        <div className="space-y-4">
          {productos.map((producto) => (
            <Card key={producto.id} data-testid={`producto-card-${producto.codigo}`}>
              <CardHeader className="pb-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <CardTitle className="text-lg">
                      {producto.nombre}
                      {producto.contenido && (
                        <span className="text-muted-foreground text-sm font-normal ml-2">({producto.contenido})</span>
                      )}
                    </CardTitle>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" data-testid={`history-btn-${producto.id}`} onClick={() => openHistory(producto.id, producto.codigo)}>
                      📋 Historial
                    </Button>
                    <Button size="sm" variant="outline" data-testid={`add-range-btn-${producto.id}`} onClick={() => { setModalProductoId(producto.id); setModalCanal('AMBOS'); setModalOpen(true) }}>
                      + Agregar rango
                    </Button>
                  </div>
                </div>
                <div className="flex items-center gap-4 mt-2 flex-wrap">
                  <label className="flex items-center gap-2 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid={`domicilio-toggle-${producto.id}`}
                      checked={producto.aplicaDomicilio}
                      onChange={(e) => updateProductoConfig(producto.id, { aplicaDomicilio: e.target.checked })}
                      className="rounded border-gray-300"
                    />
                    Aplica para domicilio
                  </label>
                  {producto.aplicaDomicilio && (
                    <div className="flex items-center gap-2 text-sm">
                      <span className="text-muted-foreground">Sobrecosto domicilio:</span>
                      <div className="relative">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">$</span>
                        <Input
                          type="number"
                          min="0"
                          data-testid={`sobrecosto-input-${producto.id}`}
                          defaultValue={Number(producto.sobreCostoDomicilio)}
                          onBlur={(e) => {
                            const val = parseFloat(e.target.value)
                            if (!isNaN(val) && val >= 0) {
                              updateProductoConfig(producto.id, { sobreCostoDomicilio: val })
                            }
                          }}
                          className="w-28 text-right h-8 text-sm pl-6"
                        />
                      </div>
                      <span className="text-xs text-muted-foreground" data-testid={`sobrecosto-nota-${producto.id}`}>
                        Solo se suma cuando la cantidad no entra en ningún rango.
                      </span>
                    </div>
                  )}
                  <div className="flex items-center gap-2 text-sm">
                    <span className="text-muted-foreground" title="Se usa cuando la cantidad no entra en ningún rango de volumen">
                      Precio base:
                      <svg className="w-3.5 h-3.5 inline ml-0.5 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                    </span>
                    <div className="relative">
                      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">$</span>
                        <Input
                          type="number"
                          min="0"
                          data-testid={`precio-base-input-${producto.id}`}
                          defaultValue={Number(producto.precioBase)}
                          onBlur={(e) => {
                            const val = parseFloat(e.target.value)
                            if (!isNaN(val) && val >= 0) {
                              updateProductoConfig(producto.id, { precioBase: val })
                            }
                          }}
                          className="w-28 text-right h-8 text-sm pl-6"
                        />
                    </div>
                  </div>
                </div>
                {producto.codigo === 'BOTELLON' && (
                  <PreciosBotellon
                    key={`${producto.id}-${producto.precioRecogidaDomicilio ?? ''}`}
                    producto={producto}
                    isAdmin={isAdmin}
                    onGuardarRecogida={(precio) => updateProductoConfig(producto.id, { precioRecogidaDomicilio: precio })}
                  />
                )}
              </CardHeader>
              <CardContent>
                {producto.precios.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-4">Sin rangos de volumen configurados</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm max-md:block" data-testid={`tabla-rangos-${producto.id}`}>
                      <thead className="max-md:hidden">
                        <tr className="border-b">
                          <th className="text-left py-2 px-3 font-medium text-muted-foreground">Cantidad mínima</th>
                          <th className="text-left py-2 px-3 font-medium text-muted-foreground">Cantidad máxima</th>
                          <th className="text-right py-2 px-3 font-medium text-muted-foreground">Precio</th>
                          <th className="text-right py-2 px-3 font-medium text-muted-foreground" title="Umbral minimo para alerta antifraude PRECIO_POR_DEBAJO_TABLA. Vacio = sin restriccion.">Precio mínimo</th>
                          <th className="w-[100px] py-2 px-3"></th>
                        </tr>
                      </thead>
                      <tbody className="max-md:block">
                        {producto.precios.map((precio) => (
                          <tr key={precio.id} className="border-b last:border-b-0 hover:bg-muted/50 max-md:block max-md:border max-md:rounded-lg max-md:p-3 max-md:mb-2 max-md:last:border-b" data-precio-id={precio.id}>
                            <td data-label="Desde" className={CELDA_TARJETA}>
                              <span>
                                {precio.cantMin}
                                {nombreCanal(precio.canal) && (
                                  <span data-testid={`canal-chip-${precio.id}`} className="ml-2 text-[10px] rounded-full border px-1.5 py-0.5 text-muted-foreground">{nombreCanal(precio.canal)}</span>
                                )}
                              </span>
                            </td>
                            <td data-label="Hasta" className={`${CELDA_TARJETA} text-muted-foreground`}>{precio.cantMax ?? '—'}</td>
                            <td data-label="Precio" className={`${CELDA_TARJETA} text-right`}>
                              {editingId === precio.id ? (
                                <div className="flex items-center gap-1 justify-end" data-testid={`price-edit-row-${precio.id}`} data-precio-id={precio.id}>
                                  <Input
                                    type="number"
                                    min="0"
                                    data-testid={`price-input-${precio.id}`}
                                    value={editValue}
                                    onChange={(e) => setEditValue(e.target.value)}
                                    className="w-28 text-right h-8 text-sm"
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') savePrice(precio.id)
                                      if (e.key === 'Escape') cancelEdit()
                                    }}
                                    autoFocus
                                  />
                                  <Button size="sm" data-testid={`price-save-${precio.id}`} data-precio-id={precio.id} onClick={() => savePrice(precio.id)} disabled={saving}>OK</Button>
                                  <Button size="sm" variant="outline" data-testid={`price-cancel-${precio.id}`} onClick={cancelEdit} disabled={saving}>X</Button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  data-testid={`price-display-${precio.id}`}
                                  data-precio-id={precio.id}
                                  className="font-semibold text-blue-600 hover:underline cursor-pointer"
                                  onClick={() => startEdit(precio)}
                                  title="Clic para editar"
                                >
                                  {formatCOP(Number(precio.precio))}
                                </button>
                              )}
                            </td>
                            <td data-label="Mínimo (alerta)" className={`${CELDA_TARJETA} text-right`}>
                              {editingMinimoId === precio.id ? (
                                <div className="flex items-center gap-1 justify-end" data-testid={`minimo-edit-row-${precio.id}`}>
                                  <Input
                                    type="number"
                                    min="0"
                                    placeholder="Sin restricción"
                                    data-testid={`minimo-input-${precio.id}`}
                                    value={editMinimoValue}
                                    onChange={(e) => setEditMinimoValue(e.target.value)}
                                    className="w-28 text-right h-8 text-sm"
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') saveMinimo(precio.id)
                                      if (e.key === 'Escape') cancelEditMinimo()
                                    }}
                                    autoFocus
                                  />
                                  <Button size="sm" data-testid={`minimo-save-${precio.id}`} onClick={() => saveMinimo(precio.id)} disabled={savingMinimo}>OK</Button>
                                  <Button size="sm" variant="outline" data-testid={`minimo-cancel-${precio.id}`} onClick={cancelEditMinimo} disabled={savingMinimo}>X</Button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  data-testid={`minimo-display-${precio.id}`}
                                  className={`text-sm hover:underline cursor-pointer ${precio.precioMinimo !== null ? 'text-amber-700 font-medium' : 'text-muted-foreground'}`}
                                  onClick={() => startEditMinimo(precio)}
                                  title="Clic para editar umbral minimo (alerta antifraude)"
                                >
                                  {precio.precioMinimo !== null ? formatCOP(precio.precioMinimo) : '— sin restricción'}
                                </button>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right max-md:block max-md:px-0 max-md:pb-0 max-md:pt-2 max-md:text-left">
                              <Button size="sm" variant="ghost" data-testid={`tier-delete-${precio.id}`} onClick={() => deleteTier(precio)} className="text-red-600 hover:text-red-700 hover:bg-red-50">
                                Desactivar
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Discrepancy warning: precioBase vs first tier */}
                {(() => {
                  const primerTier = producto.precios[0]
                  const base = Number(producto.precioBase)
                  const tier1 = primerTier ? Number(primerTier.precio) : null
                  if (base > 0 && tier1 && tier1 > 0) {
                    const diff = Math.abs(base - tier1) / base
                    if (diff > 0.3) {
                      return (
                        <div data-testid={`discrepancy-warning-${producto.id}`} className="mt-3 text-xs text-amber-700 bg-amber-50 border border-amber-200 px-3 py-2 rounded-lg flex items-start gap-2">
                          <svg className="w-4 h-4 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" /></svg>
                          <span>Precio base ({formatCOP(base)}) difiere {Math.round(diff * 100)}% del primer rango ({formatCOP(tier1)})</span>
                        </div>
                      )
                    }
                  }
                  return null
                })()}

                {/* Gap warning: cantidades sin rango */}
                {(() => {
                  if (producto.precios.length === 0) return null
                  const huecos = huecosParaMostrar(aRangos(producto.precios))
                  if (huecos.length === 0) {
                    return (
                      <p data-testid={`cobertura-ok-${producto.id}`} className="mt-3 text-xs text-green-700 bg-green-50 border border-green-200 px-3 py-2 rounded-lg">
                        ✔ Cobertura completa: no hay cantidades sin rango ni cruces.
                      </p>
                    )
                  }
                  const base = Number(producto.precioBase)
                  return (
                    <div data-testid={`gap-warning-${producto.id}`} className="mt-3 text-xs text-amber-700 bg-amber-50 border border-amber-200 px-3 py-2 rounded-lg flex items-start gap-2">
                      <svg className="w-4 h-4 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" /></svg>
                      <span>
                        Cantidades sin rango: {textoHuecos(huecos)}.
                        Usarán precio base ({base > 0 ? formatCOP(base) : 'no configurado'}).
                      </span>
                    </div>
                  )
                })()}
                {producto.precios.some(t => (t.canal ?? 'AMBOS') !== 'AMBOS') && (
                  <details data-testid={`vista-canal-${producto.id}`} className="mt-3 text-xs">
                    <summary className="cursor-pointer text-muted-foreground">Ver qué paga el cliente</summary>
                    <table className="mt-2 w-full max-w-sm">
                      <thead>
                        <tr className="text-muted-foreground">
                          <th className="text-left font-medium py-1">Cantidad</th>
                          <th className="text-right font-medium py-1">Punto</th>
                          <th className="text-right font-medium py-1">Domicilio</th>
                        </tr>
                      </thead>
                      <tbody>
                        {vistaPorCanal(producto.precios.map(t => ({ id: t.id, canal: t.canal ?? 'AMBOS', cantMin: t.cantMin, cantMax: t.cantMax, precio: Number(t.precio) }))).map(f => (
                          <tr key={f.desde} className="border-t">
                            <td className="py-1">{f.hasta === null ? `${f.desde} o más` : f.hasta === f.desde ? `${f.desde}` : `${f.desde} – ${f.hasta}`}</td>
                            <td className="py-1 text-right">{f.punto === null ? '—' : formatCOP(f.punto)}</td>
                            <td className="py-1 text-right">{f.domicilio === null ? '—' : formatCOP(f.domicilio)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                )}
                {(producto.preciosInactivos?.length ?? 0) > 0 && (
                  <details data-testid={`inactivos-${producto.id}`} className="mt-3 text-xs">
                    <summary className="cursor-pointer text-muted-foreground">Inactivos ({producto.preciosInactivos?.length})</summary>
                    <ul className="mt-2 space-y-1.5">
                      {producto.preciosInactivos?.map((t) => (
                        <li key={t.id} data-testid={`inactivo-${t.id}`} className="flex items-center justify-between gap-2 border rounded-lg px-3 py-2 bg-muted/40">
                          <span>
                            <span className="font-medium">{tierLabel(t.cantMin, t.cantMax)}{nombreCanal(t.canal) ? ` · ${nombreCanal(t.canal)}` : ''}</span>
                            <span className="text-muted-foreground"> · {formatCOP(Number(t.precio))}</span>
                          </span>
                          {isAdmin && (
                            <Button size="sm" variant="outline" data-testid={`tier-reactivar-${t.id}`} onClick={() => reactivarTier(t)}>
                              Reactivar
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Agregar rango de volumen">
        <div className="space-y-4">
          <h3 className="text-lg font-semibold">Agregar rango de volumen</h3>

          {/* Rangos existentes del producto seleccionado */}
          {(() => {
            const producto = productos.find(p => p.id === modalProductoId)
            if (!producto || producto.precios.length === 0) return null
            return (
              <div className="bg-muted/50 rounded-lg p-3">
                <p className="text-xs font-medium text-muted-foreground mb-2">Rangos actuales para {producto.nombre}:</p>
                <div className="flex flex-wrap gap-1.5">
                  {producto.precios
                    .sort((a, b) => a.cantMin - b.cantMin)
                    .map(t => (
                      <span key={t.id} className="inline-flex items-center gap-1 text-xs bg-white border rounded px-2 py-0.5">
                        <span className="font-medium">{tierLabel(t.cantMin, t.cantMax)}{nombreCanal(t.canal) ? ` ${nombreCanal(t.canal)}` : ''}</span>
                        <span className="text-muted-foreground">→</span>
                        <span className="font-semibold text-blue-600">{formatCOP(Number(t.precio))}</span>
                      </span>
                    ))}
                </div>
              </div>
            )
          })()}

          {/* Advertencia de huecos */}
          {(() => {
            const producto = productos.find(p => p.id === modalProductoId)
            if (!producto) return null
            const huecos = huecosParaMostrar(aRangos(producto.precios))
            if (huecos.length === 0) return null
            return (
              <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 px-3 py-2 rounded-lg flex items-start gap-2">
                <svg className="w-4 h-4 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" /></svg>
                <span>
                  Huecos sin rango: {textoHuecos(huecos)}.
                  Estas cantidades usarán el precio base ({formatCOP(Number(producto.precioBase)) || 'no configurado'}).
                </span>
              </div>
            )
          })()}

          <div className="space-y-3">
            <div>
              <label className="text-sm text-muted-foreground" htmlFor="modal-canal">Aplica a</label>
              <select
                id="modal-canal"
                data-testid="modal-canal"
                value={modalCanal}
                onChange={(e) => setModalCanal(e.target.value as PrecioVolumen['canal'])}
                className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="AMBOS">Punto y Domicilio</option>
                <option value="PUNTO">Solo Punto</option>
                <option value="DOMICILIO">Solo Domicilio</option>
              </select>
            </div>
            <div>
              <label className="text-sm text-muted-foreground">
                Cantidad mínima
                <span className="ml-1 text-xs text-amber-600">(única en su canal)</span>
              </label>
              <Input type="number" min="1" data-testid="modal-cant-min" value={modalCantMin} onChange={(e) => setModalCantMin(e.target.value)} />
              {(() => {
                const producto = productos.find(p => p.id === modalProductoId)
                const cantMin = parseInt(modalCantMin)
                if (producto && !isNaN(cantMin) && cantMinExists(producto.precios, cantMin, modalCanal)) {
                  return (
                    <p className="text-xs text-red-600 mt-1">
                      ⚠ Ya existe un rango que empieza en {cantMin} para este canal. Usa un valor diferente.
                    </p>
                  )
                }
                return null
              })()}
            </div>
            <div>
              <label className="text-sm text-muted-foreground">Cantidad máxima (opcional)</label>
              <Input type="number" min="1" data-testid="modal-cant-max" value={modalCantMax} onChange={(e) => setModalCantMax(e.target.value)} placeholder="Sin límite" />
            </div>
            <div>
              <label className="text-sm text-muted-foreground">Precio unitario</label>
              <Input type="number" min="0" data-testid="modal-precio" value={modalPrecio} onChange={(e) => setModalPrecio(e.target.value)} />
            </div>
            {(() => {
              const cantMin = parseInt(modalCantMin)
              const cantMax = modalCantMax.trim() === '' ? null : parseInt(modalCantMax)
              const precio = parseFloat(modalPrecio)
              if (isNaN(cantMin) || isNaN(precio) || precio <= 0 || (cantMax !== null && isNaN(cantMax))) return null
              const donde = modalCanal === 'PUNTO' ? 'en Punto' : modalCanal === 'DOMICILIO' ? 'en Domicilio' : 'en Punto y en Domicilio'
              return (
                <p data-testid="modal-previa" className="text-xs text-muted-foreground bg-muted/50 rounded-lg px-3 py-2">
                  Antes de guardar: con este rango, {tierLabel(cantMin, cantMax)} unidades cuestan <strong>{formatCOP(precio)}</strong> {donde}. Quedará en el historial con tu usuario y la fecha.
                </p>
              )
            })()}
          </div>
          <div className="flex gap-2 justify-end pt-2">
            <Button variant="outline" onClick={() => setModalOpen(false)}>Cancelar</Button>
            <Button data-testid="modal-save" onClick={addTier}>Guardar</Button>
          </div>
        </div>
      </Modal>

      {/* Historial de precios modal - Unified timeline */}
      <Modal open={historyOpen} onClose={() => setHistoryOpen(false)} title={`Historial de precios — ${historyProducto}`}>
        <div className="space-y-4">
          <h3 className="text-lg font-semibold">Historial de cambios</h3>
          {historyLoading ? (
            <div className="text-center text-sm text-muted-foreground py-8">Cargando...</div>
          ) : historyData.length === 0 ? (
            <div className="text-center text-sm text-muted-foreground py-8">No hay registros de historial para este producto</div>
          ) : (
            <div className="space-y-2 max-h-[60vh] overflow-y-auto">
              {historyData.map((entry) => {
                const iconMap: Record<string, { icon: string; color: string }> = {
                  price_change: { icon: '💲', color: 'text-gray-600' },
                  tier_create: { icon: '🟢', color: 'text-green-600' },
                  tier_update: { icon: '🔵', color: 'text-blue-600' },
                  tier_delete: { icon: '🔴', color: 'text-red-600' },
                  tier_restore: { icon: '🟡', color: 'text-yellow-600' },
                }
                const { icon, color } = iconMap[entry.tipo] || { icon: '⚪', color: 'text-muted-foreground' }

                return (
                  <div
                    key={entry.id}
                    className="flex items-start gap-3 p-3 rounded-lg border bg-card"
                    data-testid={`history-entry-${entry.id}`}
                  >
                    <span className={`text-lg shrink-0 mt-0.5`} title={entry.tipo}>{icon}</span>
                    <div className="flex-1 min-w-0">
                      <p className={`text-sm font-medium ${color}`}>{entry.mensaje}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {new Date(entry.fecha).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                        {' · '}{entry.usuario}
                      </p>
                      {/* Restore button for DELETE entries (ADMIN only, tier still exists) */}
                      {entry.tipo === 'tier_delete' && entry.tierExiste && isAdmin && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="mt-2 text-green-700 hover:text-green-800 hover:bg-green-50 border-green-200"
                          onClick={() => restoreTierFromHistory(entry.tierId!)}
                        >
                          Restaurar
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          <div className="flex justify-end pt-2">
            <Button variant="outline" onClick={() => setHistoryOpen(false)}>Cerrar</Button>
          </div>
        </div>
      </Modal>

      {/* Modal de impacto de precios */}
      <Modal open={impactoOpen} onClose={() => setImpactoOpen(false)} title={`Impacto de cambio de precio — ${impactoData?.productoNombre || ''}`}>
        <div className="space-y-4">
          {impactoLoading ? (
            <div className="text-center text-sm text-muted-foreground py-8">Analizando impacto...</div>
          ) : impactoData ? (
            <>
              {/* Resumen del cambio */}
              <div className="bg-muted/50 rounded-lg p-4 space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-sm text-muted-foreground">Precio actual:</span>
                  <span className="font-semibold">{formatCOP(impactoData.precioActual)}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-sm text-muted-foreground">Precio nuevo:</span>
                  <span className="font-semibold text-blue-600">{formatCOP(impactoData.precioNuevo)}</span>
                </div>
                <div className="flex justify-between items-center pt-2 border-t">
                  <span className="text-sm font-medium">Cambio:</span>
                  <span className={`font-bold ${impactoData.cambioPorcentaje > 0 ? 'text-red-600' : impactoData.cambioPorcentaje < 0 ? 'text-green-600' : 'text-muted-foreground'}`}>
                    {impactoData.cambioPorcentaje > 0 ? '+' : ''}{impactoData.cambioPorcentaje}%
                  </span>
                </div>
              </div>

              {/* Clientes afectados */}
              {impactoData.clientesAfectados.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-sm font-semibold flex items-center gap-2">
                    <svg className="w-4 h-4 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                    </svg>
                    Clientes con precios especiales ({impactoData.clientesAfectados.length})
                  </h4>
                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 max-h-40 overflow-y-auto">
                    <ul className="space-y-1.5 text-xs">
                      {impactoData.clientesAfectados.map(cliente => (
                        <li key={cliente.id} className="flex justify-between items-center">
                          <span className="font-medium">{cliente.nombre}</span>
                          <div className="text-right">
                            <span className="text-muted-foreground">{formatCOP(cliente.precioEspecial)}</span>
                            <span className={`ml-2 font-semibold ${Math.abs(cliente.desviacion) > 20 ? 'text-red-600' : 'text-amber-600'}`}>
                              ({cliente.desviacion > 0 ? '+' : ''}{cliente.desviacion}%)
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Estos clientes tienen precios especiales configurados. El cambio no los afecta automáticamente, pero puede generar desviaciones.
                  </p>
                </div>
              )}

              {/* Pedidos pendientes */}
              {impactoData.pedidosPendientes > 0 && (
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                  <div className="flex items-start gap-2">
                    <svg className="w-4 h-4 text-blue-600 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <div className="text-xs">
                      <p className="font-medium text-blue-900">
                        {impactoData.pedidosPendientes} pedido(s) pendiente(s) con este producto
                      </p>
                      <p className="text-blue-700 mt-1">
                        Los pedidos existentes mantendrán su precio actual. Solo los nuevos pedidos usarán el precio actualizado.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Rangos existentes */}
              {impactoData.rangosExistentes.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-sm font-semibold">Rangos de volumen actuales</h4>
                  <div className="bg-muted/30 rounded-lg p-3">
                    <div className="flex flex-wrap gap-2">
                      {impactoData.rangosExistentes.map((rango, idx) => (
                        <span key={idx} className="inline-flex items-center gap-1 text-xs bg-white border rounded px-2 py-1">
                          <span className="font-medium">
                            {rango.cantMax ? `${rango.cantMin}-${rango.cantMax}` : `${rango.cantMin}+`}
                          </span>
                          <span className="text-muted-foreground">→</span>
                          <span className="font-semibold text-blue-600">{formatCOP(rango.precio)}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Acciones */}
              <div className="flex gap-2 justify-end pt-4 border-t">
                <Button variant="outline" onClick={() => setImpactoOpen(false)}>Cancelar</Button>
                <Button
                  onClick={async () => {
                    if (impactoConfirmCallback.current) {
                      await impactoConfirmCallback.current()
                    }
                    setImpactoOpen(false)
                    setImpactoData(null)
                    impactoConfirmCallback.current = null
                  }}
                >
                  Confirmar cambio
                </Button>
              </div>
            </>
          ) : null}
        </div>
      </Modal>

      {modal}
    </div>
  )
}
