'use client'
import { useEffect, useState, useCallback } from 'react'
import { EVENTO_COMANDO_RUTA, leerComandoRuta, type AccionRuta, type LecturaComandoRuta } from '@/lib/db/comando-ruta'

type Estado = LecturaComandoRuta | { estado: 'cargando' | 'error' }
export function useComandoRuta(ownerId: string, embarqueId: string, accion: AccionRuta, activo = true,targetId?:string,scopeExacto?:string) {
  const clave=ownerId+':'+embarqueId+':'+accion+':'+(targetId??'')+':'+(scopeExacto??'')
  const [actual,setActual]=useState<{clave:string;lectura:Estado}>({clave:'',lectura:{estado:'cargando'}})
  const lectura:Estado = !ownerId ? {estado:'error'} : actual.clave===clave ? actual.lectura : {estado:'cargando'}
  const actualizar=useCallback(async()=>{
    if(!activo||!embarqueId||!ownerId)return
    try { setActual({clave,lectura:await leerComandoRuta(ownerId,embarqueId,accion,targetId,scopeExacto)}) }
    catch { setActual({clave,lectura:{estado:'error'}}) }
  },[ownerId,embarqueId,accion,activo,clave,targetId,scopeExacto])
  useEffect(()=>{
    if(!activo)return
    // Lectura de IndexedDB externa, no el estado derivado de un render.
    void Promise.resolve().then(actualizar)
    window.addEventListener(EVENTO_COMANDO_RUTA,actualizar)
    return ()=>window.removeEventListener(EVENTO_COMANDO_RUTA,actualizar)
  },[actualizar,activo])
  return {lectura,actualizar}
}
