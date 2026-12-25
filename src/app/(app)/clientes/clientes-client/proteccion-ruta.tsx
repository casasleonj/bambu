'use client'

import { useState } from 'react'
import { toast } from 'sonner'

interface Proteccion {
  protegerEntregaRuta: boolean
  negocios: { id: string; nombre: string; protegerEntregaRuta: boolean }[]
}

export function ProteccionRuta({ clienteId }: { clienteId: string }) {
  const [datos, setDatos] = useState<Proteccion | null>(null)
  const [cargando, setCargando] = useState(false)
  const [error, setError] = useState('')
  const ruta = `/api/clientes/${clienteId}/proteccion-ruta`
  const cargar = async () => {
    setCargando(true); setError('')
    try {
      const r = await fetch(ruta)
      const d = await r.json()
      if (!r.ok || !d.success) throw new Error(d.error?.message || 'No se pudo consultar la protección.')
      setDatos(d.cliente)
    } catch (e) { setError(e instanceof Error ? e.message : 'Error consultando la protección') }
    finally { setCargando(false) }
  }
  const cambiar = async (proteger: boolean, negocioId?: string) => {
    setCargando(true); setError('')
    try {
      const r = await fetch(ruta, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ proteger, negocioId }) })
      const d = await r.json()
      if (!r.ok || !d.success) throw new Error(d.error?.message || 'No se pudo actualizar la protección.')
      setDatos(prev => prev && (negocioId ? { ...prev, negocios: prev.negocios.map(n => n.id === negocioId ? { ...n, protegerEntregaRuta: proteger } : n) } : { ...prev, protegerEntregaRuta: proteger }))
      toast.success(proteger ? 'Destino protegido en la ruta' : 'Protección de ruta retirada')
    } catch (e) { setError(e instanceof Error ? e.message : 'Error guardando la protección') }
    finally { setCargando(false) }
  }
  return <section className="rounded-lg border p-3 text-sm">
    <button type="button" onClick={() => datos ? setDatos(null) : void cargar()} disabled={cargando} className="font-medium text-blue-700">
      {datos ? 'Ocultar protección de ruta' : 'Protección de ruta'}
    </button>
    {datos && <div className="mt-2 space-y-2">
      <p>Evita que unidades comprometidas se cedan a otro cliente por falta de mercancía. No bloquea fiados ni pedidos. No garantiza mercancía cuando existe una imposibilidad física.</p>
      <label className="flex gap-2 items-start"><input type="checkbox" disabled={cargando} checked={datos.protegerEntregaRuta} onChange={e => void cambiar(e.target.checked)} /> Proteger al titular y todos sus negocios</label>
      {datos.negocios.map(n => <label key={n.id} className="flex gap-2 items-start">
        <input type="checkbox" disabled={cargando} checked={n.protegerEntregaRuta} onChange={e => void cambiar(e.target.checked, n.id)} />
        Proteger solo {n.nombre}{datos.protegerEntregaRuta && ' (también protegido por el titular)'}
      </label>)}
    </div>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
  </section>
}
