'use client'

/**
 * «Nuevo habitual» (#1236): crear un pedido habitual desde su sección.
 * Reemplaza al modal «Esto se repite» que salía después de cada pedido.
 * En PC es un panel lateral; en el celular ocupa la pantalla con el botón
 * Guardar fijo abajo. Maquetas aprobadas por Ernei el 13-dic.
 */
import { useEffect, useMemo, useState } from 'react'
import { useClienteSearch } from '@/hooks/use-cliente-search'
import { useOnlineStatus } from '@/hooks/use-online-status'
import ChipGroup from '../_components/chip-group'
import ProductStepper from '../_components/product-stepper'
import type { Cliente } from '@/components/pedido-form-unified/types'
import type { Recurrente } from './types'
import {
  MINIMO_UNIDADES,
  PRODUCTOS_VACIOS,
  ajustarPrimeraEntrega,
  destinoSinDireccion,
  fechaCorta,
  fechaLarga,
  habitualExistente,
  opcionesDestino,
  payloadHabitual,
  primeraEntregaMinima,
  primeraEntregaPermitida,
  totalUnidades,
  type CanalHabitual,
  type OpcionDestino,
  type ProductosHabitual,
} from './nuevo-habitual-logica'

export interface HabitualGuardado {
  id: string
  nombre: string
  primeraEntrega: string
}

const PRODUCTOS: Array<{ key: keyof ProductosHabitual; label: string; icon: string }> = [
  { key: 'pacaAgua', label: 'Paca de agua', icon: '💧' },
  { key: 'pacaHielo', label: 'Paca de hielo', icon: '❄' },
  { key: 'botellon', label: 'Botellón', icon: '💧' },
  { key: 'bolsaAgua', label: 'Bolsa de agua', icon: '💧' },
  { key: 'bolsaHielo', label: 'Bolsa de hielo', icon: '❄' },
]

const FRECUENCIAS = [
  { value: '1', label: 'Todos los días' },
  { value: '2', label: 'Cada 2 días' },
  { value: '3', label: 'Cada 3 días' },
  { value: '7', label: 'Cada semana' },
  { value: 'otro', label: 'Otro…' },
]

const CANALES = [
  { value: 'DOMICILIO', label: 'Domicilio' },
  { value: 'PUNTO', label: 'Recoge en punto' },
]

/** Sin lista local: la búsqueda va al servidor (/api/clientes?search=). */
const SIN_LISTA: Cliente[] = []

type Estado = { tipo: 'editando' } | { tipo: 'guardando' } | { tipo: 'error' } | { tipo: 'duplicado' }

const inputBase =
  'mt-1 block min-h-11 w-full rounded-lg border border-stone-300 bg-white px-3 text-sm text-stone-900'

export function NuevoHabitual({
  recurrentes,
  onCerrar,
  onGuardado,
}: {
  recurrentes: Recurrente[]
  onCerrar: () => void
  onGuardado: (h: HabitualGuardado) => void
}) {
  const online = useOnlineStatus()
  const [busqueda, setBusqueda] = useState('')
  const [destino, setDestino] = useState<OpcionDestino | null>(null)
  const [destinoDeProductos, setDestinoDeProductos] = useState<OpcionDestino | null>(null)
  const [productos, setProductos] = useState<ProductosHabitual>(PRODUCTOS_VACIOS)
  const [frecuencia, setFrecuencia] = useState('7')
  const [otroDias, setOtroDias] = useState('')
  const minima = useMemo(() => primeraEntregaMinima(), [])
  const [primeraEntrega, setPrimeraEntrega] = useState(minima)
  const [canal, setCanal] = useState<CanalHabitual>('DOMICILIO')
  const [horaPreferida, setHoraPreferida] = useState('')
  const [notas, setNotas] = useState('')
  const [estado, setEstado] = useState<Estado>({ tipo: 'editando' })

  const { resultados, buscando, error: errorBusqueda, reintentar } = useClienteSearch(destino ? '' : busqueda, SIN_LISTA)
  const opciones = useMemo(() => opcionesDestino(resultados), [resultados])

  useEffect(() => {
    const alPresionar = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && estado.tipo !== 'guardando') onCerrar()
    }
    window.addEventListener('keydown', alPresionar)
    return () => window.removeEventListener('keydown', alPresionar)
  }, [estado.tipo, onCerrar])

  const existente = destino ? habitualExistente(recurrentes, destino) : null
  const total = totalUnidades(productos)
  const confirmarProductos = !!destino && !!destinoDeProductos && total > 0 &&
    (destino.tipo !== destinoDeProductos.tipo || destino.id !== destinoDeProductos.id)
  const cadaNDias = frecuencia === 'otro' ? Number.parseInt(otroDias, 10) : Number(frecuencia)
  const cadaNDiasValido = Number.isInteger(cadaNDias) && cadaNDias >= 1 && cadaNDias <= 365
  const ajuste = primeraEntrega ? ajustarPrimeraEntrega(primeraEntrega) : null
  const fechaAntesDeMinima = !!primeraEntrega && !primeraEntregaPermitida(primeraEntrega)
  const guardando = estado.tipo === 'guardando'
  const puedeGuardar =
    !!destino && !existente && !confirmarProductos && total >= MINIMO_UNIDADES && cadaNDiasValido && !!ajuste && !fechaAntesDeMinima && online && !guardando

  async function guardar() {
    if (!destino || !ajuste || !puedeGuardar) return
    setEstado({ tipo: 'guardando' })
    try {
      const res = await fetch('/api/recurrentes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(
          payloadHabitual({ destino, productos, cadaNDias, primeraEntrega, canal, horaPreferida, notas }),
        ),
      })
      if (res.status === 409) {
        setEstado({ tipo: 'duplicado' })
        return
      }
      const data = (await res.json().catch(() => null)) as { recurrente?: { id?: string } } | null
      if (!res.ok || !data?.recurrente?.id) {
        setEstado({ tipo: 'error' })
        return
      }
      onGuardado({ id: data.recurrente.id, nombre: destino.nombre, primeraEntrega: ajuste.fecha })
    } catch {
      setEstado({ tipo: 'error' })
    }
  }

  function elegir(o: OpcionDestino) {
    if (!destinoDeProductos || total === 0) setDestinoDeProductos(o)
    setDestino(o)
    setEstado({ tipo: 'editando' })
  }

  function resolverProductos(conservar: boolean) {
    if (!destino) return
    if (!conservar) setProductos(PRODUCTOS_VACIOS)
    setDestinoDeProductos(destino)
  }

  function cambiar() {
    setDestino(null)
    setEstado({ tipo: 'editando' })
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-stone-900/30" onClick={guardando ? undefined : onCerrar}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="nuevo-habitual-titulo"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full flex-col bg-white shadow-xl sm:max-w-lg"
      >
        <header className="flex items-center justify-between border-b border-stone-200 px-4 py-3">
          <h2 id="nuevo-habitual-titulo" className="text-lg font-bold text-stone-900">
            Nuevo habitual
          </h2>
          <button
            type="button"
            onClick={onCerrar}
            disabled={guardando}
            aria-label="Cerrar"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-stone-600"
          >
            ✕
          </button>
        </header>

        <fieldset disabled={guardando} className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {!online && (
            <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              Sin conexión. Crear un habitual necesita internet para revisar que el cliente no tenga otro; el
              botón se activa cuando vuelva la señal.
            </p>
          )}

          <section>
            {!destino ? (
              <>
                <label className="block text-sm font-medium text-stone-700">
                  ¿Para quién es?
                  <input
                    type="search"
                    value={busqueda}
                    onChange={(e) => setBusqueda(e.target.value)}
                    placeholder="Nombre del cliente o del negocio"
                    autoFocus
                    className={inputBase}
                  />
                </label>
                {buscando && <p className="mt-2 text-xs text-stone-500">Buscando…</p>}
                {errorBusqueda && (
                  <p className="mt-2 text-xs text-red-700">
                    No se pudo buscar.{' '}
                    <button type="button" onClick={reintentar} className="font-semibold underline">
                      Intentar de nuevo
                    </button>
                  </p>
                )}
                {opciones.length > 0 && (
                  <ul className="mt-2 divide-y divide-stone-100 rounded-lg border border-stone-200">
                    {opciones.map((o) => {
                      const tiene = !!habitualExistente(recurrentes, o)
                      return (
                        <li key={`${o.tipo}:${o.id}`}>
                          <button
                            type="button"
                            onClick={() => elegir(o)}
                            aria-label={`Elegir ${o.tipo === 'negocio' ? 'el negocio ' : ''}${o.nombre}`}
                            className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left hover:bg-stone-50"
                          >
                            <span aria-hidden="true">{o.tipo === 'negocio' ? '🏪' : '👤'}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-semibold text-stone-900">{o.nombre}</span>
                              <span className="block truncate text-xs text-stone-500">{o.detalle}</span>
                            </span>
                            {tiene && (
                              <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-700">
                                Ya tiene habitual
                              </span>
                            )}
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </>
            ) : (
              <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 p-3">
                <span aria-hidden="true">{destino.tipo === 'negocio' ? '🏪' : '👤'}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-stone-900">{destino.nombre}</span>
                  <span className="block truncate text-xs text-stone-600">{destino.detalle}</span>
                </span>
                <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-semibold text-blue-800">Elegido</span>
                <button type="button" onClick={cambiar} className="min-h-11 px-2 text-sm font-semibold text-blue-700">
                  Cambiar
                </button>
              </div>
            )}
          </section>

          {destino && (existente || estado.tipo === 'duplicado') && (
            <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              {destino.nombre} ya tiene un pedido habitual. Puedes revisarlo y cambiarlo; no se crea un segundo.
              {existente && (
                <>
                  {' '}
                  <a
                    href={`/recurrentes/${encodeURIComponent(existente.id)}?volverHabituales=${encodeURIComponent('/recurrentes')}`}
                    className="font-semibold underline"
                  >
                    Ver y ajustar su habitual →
                  </a>
                </>
              )}
            </p>
          )}

          {destino && !existente && confirmarProductos && (
            <section aria-labelledby="confirmar-productos-habitual" className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-950">
              <h3 id="confirmar-productos-habitual" className="font-semibold" role="status">
                Cambiaste el destinatario a {destino.nombre}
              </h3>
              <p className="text-sm">
                ¿Quieres conservar los productos y cantidades de {destinoDeProductos?.nombre} o empezar de cero?
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => resolverProductos(false)} className="min-h-11 rounded-lg bg-amber-900 px-4 text-sm font-semibold text-white">
                  Empezar de cero
                </button>
                <button type="button" onClick={() => resolverProductos(true)} className="min-h-11 rounded-lg border border-amber-700 px-4 text-sm font-semibold">
                  Conservar productos
                </button>
              </div>
            </section>
          )}

          {destino && !existente && !confirmarProductos && (
            <>
              <section>
                <p className="mb-2 text-sm font-medium text-stone-700">Productos por entrega</p>
                <div className="grid grid-cols-2 gap-2">
                  {PRODUCTOS.map((p) => (
                    <ProductStepper
                      key={p.key}
                      label={p.label}
                      icon={p.icon}
                      value={productos[p.key]}
                      onChange={(v) => setProductos((prev) => ({ ...prev, [p.key]: v }))}
                    />
                  ))}
                </div>
                {total >= MINIMO_UNIDADES ? (
                  <p className="mt-2 text-sm font-semibold text-emerald-800">
                    Total por entrega {total} unidades ✓
                  </p>
                ) : (
                  <p className="mt-2 text-sm text-amber-800">Cada entrega necesita al menos 3 unidades.</p>
                )}
              </section>

              <section className="space-y-2">
                <ChipGroup label="¿Cada cuánto?" options={FRECUENCIAS} value={frecuencia} onChange={setFrecuencia} />
                {frecuencia === 'otro' && (
                  <label className="block text-sm text-stone-700">
                    Cada cuántos días
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={365}
                      value={otroDias}
                      onChange={(e) => setOtroDias(e.target.value)}
                      className={inputBase}
                    />
                  </label>
                )}
              </section>

              <section>
                <label className="block text-sm font-medium text-stone-700">
                  Primera entrega
                  <input
                    type="date"
                    min={minima}
                    value={primeraEntrega}
                    onChange={(e) => setPrimeraEntrega(e.target.value)}
                    className={inputBase}
                  />
                </label>
                {fechaAntesDeMinima && (
                  <p className="mt-2 text-sm text-red-700">
                    La primera entrega es desde mañana, {fechaLarga(minima)}.
                  </p>
                )}
                {!fechaAntesDeMinima && ajuste?.eraDomingo && (
                  <p className="mt-2 text-sm text-amber-800">
                    El {fechaCorta(primeraEntrega)} es domingo. La primera entrega queda para el {fechaLarga(ajuste.fecha)}.
                  </p>
                )}
              </section>

              <section>
                <ChipGroup
                  label="Entrega"
                  options={CANALES}
                  value={canal}
                  onChange={(v) => setCanal(v === 'PUNTO' ? 'PUNTO' : 'DOMICILIO')}
                />
                {destinoSinDireccion(destino, canal) && (
                  <p className="mt-2 text-sm text-amber-800">
                    No hay dirección escrita ni link de ubicación para {destino.nombre}. Sus pedidos a domicilio
                    pueden quedar sin generar hasta que completes la dirección en Clientes.
                  </p>
                )}
              </section>

              <section className="grid gap-3 sm:grid-cols-2">
                <label className="block text-sm text-stone-700">
                  Hora preferida (opcional)
                  <input
                    type="time"
                    value={horaPreferida}
                    onChange={(e) => setHoraPreferida(e.target.value)}
                    className={inputBase}
                  />
                </label>
                <label className="block text-sm text-stone-700 sm:col-span-2">
                  Notas (opcional)
                  <textarea
                    value={notas}
                    maxLength={500}
                    onChange={(e) => setNotas(e.target.value)}
                    placeholder="Ej.: dejar en la puerta de atrás"
                    rows={2}
                    className={`${inputBase} py-2`}
                  />
                </label>
              </section>

              {estado.tipo === 'error' && (
                <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
                  No se pudo guardar el habitual. Lo que escribiste sigue aquí; intenta de nuevo.{' '}
                  <button type="button" onClick={guardar} className="font-semibold underline">
                    Intentar de nuevo
                  </button>
                </div>
              )}
            </>
          )}
        </fieldset>

        <footer className="sticky bottom-0 flex gap-2 border-t border-stone-200 bg-white px-4 py-3">
          <button
            type="button"
            onClick={onCerrar}
            disabled={guardando}
            className="min-h-11 rounded-lg border border-stone-300 px-4 text-sm font-semibold text-stone-700"
          >
            Cancelar
          </button>
          {destino && !existente && (
            <button
              type="button"
              onClick={guardar}
              disabled={!puedeGuardar}
              className="min-h-11 flex-1 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white disabled:opacity-50"
            >
              {guardando ? (
                'Guardando…'
              ) : (
                <>
                  Guardar habitual
                  {total > 0 && <span className="sm:hidden"> · {total} unidades</span>}
                </>
              )}
            </button>
          )}
        </footer>
      </div>
    </div>
  )
}
