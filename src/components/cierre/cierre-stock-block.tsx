'use client'

import { useState } from 'react'
import Link from 'next/link'
import { CheckCircle2, XCircle, AlertTriangle } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { AyudaTermino } from '@/components/ui/ayuda-termino'
import { cn } from '@/lib/utils'
import { consultaHipotetica, leerNumeroConsulta } from '@/lib/inventario-calculado'
import type { InventarioProductoCierre } from '@/lib/inventario-cierre'
import type { InventarioUbicacion, MotivoUbicaciones } from '@/lib/cierre-inventario-ubicaciones'
import { mensajeProduccionSinVerificar } from '@/lib/foto-bodega'

interface CierreStockBlockProps {
  label: string
  icon: React.ReactNode
  /** Stock inicial: sale del último cierre (solo lectura, #645). */
  ini: number
  /** Producido del día: viene de la(s) producción(es) registrada(s) (solo lectura, #645). */
  prod: number
  vend: number
  /** Pérdidas del día: filtradas + merma (rotas) + consumo interno (#645). */
  perdidas: number
  /** Conteo final oficial. `null`: no hay conteo oficial (el campo se ve vacío, no en 0). */
  fin: number | null
  /**
   * Con esto, y sin producción reportada, el campo es el conteo oficial (#645): «Ese día no se produjo» o un día fuera de
   * la ventana de producción atrasada. Sin esto el campo es una consulta (#1029) que no sale del bloque.
   * Con producción reportada nunca se llama: el oficial es el de la producción.
   */
  onFinChange?: (v: number) => void
  /** ¿Hay producción registrada ese día? Sin ella el bloque avisa que falta (o que se marcó «no se produjo»). */
  hayProduccion: boolean
  sinProduccion?: boolean
  /** Unidades de pedidos sin detalle por día incluidas en «Vendido» (aviso del cierre). */
  aproximadas?: number
  /** #618: botellones llenos: «Llenados» en vez de «Producido» y sin pérdidas. */
  esBotellon?: boolean
  /** #1029 HU-03-B: de dónde sale el inventario final (último conteo − salidas + entradas) según el servidor. */
  produccionInciertaDesde?: string
  calculo?: Omit<InventarioProductoCierre, 'producto' | 'selladorId' | 'produccionId'>
  /** #1029 HU-03-B: ajustes de revisión que entraron este día (suman a lo que debería haber). */
  ajustes?: number
  ubicacion?: InventarioUbicacion
  /**
   * #1207: con producción pero sin conteo final, enlace a Producción para completarlo. Con esto el bloque dice
   * «Falta el conteo final» y el cierre no se puede confirmar. Sin esto (día cerrado, fuera de la ventana) queda el aviso
   * neutro «Sin conteo final».
   */
  hrefConteoFinal?: string
}

const conSigno = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}`

/** #1029: diferencia con su signo; rojo si faltan, naranja si sobran. Las palabras quedan para el lector de pantalla. */
function Diferencia({ valor }: { valor: number }) {
  const palabra = valor < 0 ? 'Faltan' : 'Sobran'
  return (
    <span
      data-testid="stock-diferencia"
      title={`${palabra} ${Math.abs(valor)}`}
      aria-label={`Diferencia: ${palabra.toLowerCase()} ${Math.abs(valor)}`}
      className={cn('text-xs font-semibold', valor < 0 ? 'text-red-700' : 'text-orange-700')}
    >
      Diferencia: {conSigno(valor)}
    </span>
  )
}

/** HU-03-B: los negativos de la consulta se muestran con el signo menos tipográfico, como la diferencia. */
const conMenos = (n: number): string => (n < 0 ? `−${-n}` : String(n))

/** #1029: insignia gris con el valor reportado; al pasar el cursor, enfocar o tocar explica qué es. */
function InsigniaReportada({ valor, explicacion }: { valor: number; explicacion: string }) {
  return (
    <span
      role="note"
      tabIndex={0}
      aria-label={`${explicacion}: ${valor}`}
      className="group relative mt-0.5 inline-flex cursor-help whitespace-nowrap rounded-full border border-gray-300 bg-gray-200 px-2 text-xs font-bold text-gray-700 focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-indigo-500"
    >
      {valor}
      <span role="tooltip" className="pointer-events-none absolute left-1/2 top-[calc(100%+6px)] z-10 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-gray-900 px-2 py-1 text-xs font-medium text-white shadow-lg group-hover:block group-focus:block">
        {explicacion}
      </span>
    </span>
  )
}

function Insignia({ tono, children, testId }: { tono: 'ok' | 'mal' | 'aviso'; children: React.ReactNode; testId?: string }) {
  const Icono = tono === 'ok' ? CheckCircle2 : tono === 'mal' ? XCircle : AlertTriangle
  return (
    <span
      data-testid={testId}
      className={cn('ml-auto inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full',
        tono === 'ok' ? 'text-green-600 bg-green-100' : tono === 'mal' ? 'text-red-600 bg-red-100' : 'text-amber-700 bg-amber-100')}
    >
      <Icono className="w-3 h-3" /> {children}
    </span>
  )
}

const TURNO: Record<string, string> = { MANANA: 'turno mañana', TARDE: 'turno tarde', NOCHE: 'turno noche', JORNADA: 'jornada completa' }
const quien = (sellador: string | null, turno: string) => [sellador, TURNO[turno] ?? turno].filter(Boolean).join(', ')

const MOTIVOS_UBICACION:Record<MotivoUbicaciones,string>={
  CORTE_HISTORICO:'No se puede reconstruir la carga al final de esa fecha con los datos actuales.',
  ARRASTRE_ANTERIOR:'Hay mercancía en un embarque que cruza el corte; falta verificar si estaba incluida en las cifras de esa jornada.',
  FABRICA_SIN_CONTEO:'Falta el conteo de fábrica.',
  FABRICA_SIN_EVIDENCIA:'El conteo calculado de fábrica requiere revisión.',
  INICIAL_INCIERTO:'El inventario inicial requiere verificar su origen.',
  ENTREGAS_APROXIMADAS:'Hay entregas sin cantidades verificadas para esta fecha.',
  ORIGEN_ENTREGA_INCIERTO:'Hay entregas cuya salida de fábrica o embarque aún no está comprobada.',
  CUSTODIA_SIN_EVIDENCIA:'Hay carga de embarque sin verificar.',
}
const cifra=(n:number|null)=>n===null?'Sin verificar':String(n)
function DetalleUbicaciones({u,comparado,consulta,diferencia}:{u:InventarioUbicacion;comparado:number|null;consulta:boolean;diferencia:number|null}){
  return <div className="mt-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 space-y-2" data-testid="stock-ubicaciones">
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      <div><span className="block text-xs text-muted-foreground">Stock en fábrica{consulta?' (consulta)':''}</span><b data-testid="stock-fabrica">{cifra(consulta?comparado:u.fabrica)}</b></div>
      <div><span className="block text-xs text-muted-foreground">Stock en ruta</span><b data-testid="stock-ruta">{cifra(u.enRuta)}</b></div>
      {u.cargadasSinSalir!==0&&<div><span className="block text-xs text-muted-foreground">Cargadas sin salir</span><b data-testid="stock-preparacion">{cifra(u.cargadasSinSalir)}</b></div>}
    </div>
    {u.detalle.length>0&&<ul className="space-y-1 text-xs border-t pt-2">
      {u.detalle.map(d=><li key={d.embarqueId} className="flex items-baseline justify-between gap-2">
        <Link href={`/embarques/${d.embarqueId}`} className="min-w-0 break-words text-blue-700 underline decoration-dotted">{d.repartidor} · {d.estado==='ABIERTO'?'Preparación':d.viaje!==null?`Embarque ${d.viaje}`:`ID #${d.numero}`}{d.anterior?' · jornada anterior':''}</Link>
        <b className="shrink-0">{cifra(d.unidades)}</b>
      </li>)}
    </ul>}
    <p className="text-xs text-muted-foreground border-t pt-2">Fábrica + ruta{u.cargadasSinSalir!==0?' + preparaciones':''}</p>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span>Stock total{consulta?' (consulta)':''}: <b data-testid="stock-localizado">{cifra(consulta&&comparado!==null&&u.enRuta!==null&&u.cargadasSinSalir!==null?comparado+u.enRuta+u.cargadasSinSalir:u.localizado)}</b></span>
      <span data-testid="stock-diferencia-real">{diferencia===null?'Diferencia sin verificar':diferencia===0?'Diferencia: 0':<Diferencia valor={diferencia}/>}</span>
    </div>
    {u.entregasPorGestion&&(u.entregasPorGestion.pedidos+u.entregasPorGestion.embarques+u.entregasPorGestion.sinIndicar>0)&&
      <div className="text-xs text-muted-foreground" data-testid="stock-entregas-gestion">
        <span className="font-medium">Entregas registradas desde:</span>{' '}
        Pedidos {u.entregasPorGestion.pedidos} · Embarques {u.entregasPorGestion.embarques}
        {u.entregasPorGestion.sinIndicar>0&&<> · Sin indicar {u.entregasPorGestion.sinIndicar}</>}
      </div>}
    {u.motivos.length>0&&<p className="text-xs text-amber-800">{u.motivos.map(m=>MOTIVOS_UBICACION[m]).join(' ')} No es un faltante comprobado.</p>}
    {u.motivos.length===0&&(u.enRuta||u.cargadasSinSalir)?<p className="text-xs text-amber-800">La mercancía sigue en custodia. Falta conciliar los embarques antes de cerrar.</p>:null}
  </div>
}

export default function CierreStockBlock({ label, icon, ini, prod, vend, perdidas, fin, onFinChange, hayProduccion, sinProduccion, aproximadas = 0, esBotellon, hrefConteoFinal, calculo, produccionInciertaDesde, ajustes = 0, ubicacion }: CierreStockBlockProps) {
  const esperado = ubicacion?.esperado ?? ini + ajustes + prod - vend - perdidas
  const falta = !hayProduccion && !sinProduccion
  // Sin producción reportada no hay conteo oficial que mostrar: el campo arranca vacío.
  const finOficial = falta ? null : ubicacion&&hayProduccion ? ubicacion.fabrica : fin
  const editaOficial = !!onFinChange && !hayProduccion
  // #1029: texto de la consulta. `null` = el campo muestra el conteo oficial. Estado local: nunca sale del bloque.
  const [texto, setTexto] = useState<string | null>(null)
  // HU-03-B: acepta negativos («-» del teclado numérico) y números menores; solo consulta, nada se guarda.
  const numero = texto !== null ? leerNumeroConsulta(texto) : null
  const consulta = !editaOficial && numero !== null && numero !== finOficial

  const custodia=ubicacion&&ubicacion.enRuta!==null&&ubicacion.cargadasSinSalir!==null?ubicacion.enRuta+ubicacion.cargadasSinSalir:0
  const comparable=!ubicacion||ubicacion.diferencia!==null
  const cuadra = comparable && finOficial !== null && finOficial + custodia === esperado
  const pre = consulta ? 'Oficial: ' : ''
  const comparado = consulta ? numero : finOficial
  const comparadoGlobal=comparado===null?null:comparado+custodia
  const diferencia = !falta && comparadoGlobal !== null && comparable ? comparadoGlobal - esperado : 0
  const diferenciaUbicacion=comparable&&!falta&&comparadoGlobal!==null?diferencia:null

  // Sin producción: lo producido se estima del conteo de prueba (lo que hay − lo que había + lo que salió).
  const estimado = falta && consulta && numero !== null && !ubicacion ? numero - (ini - vend - perdidas) : null
  const producidoConsulta = consulta && comparadoGlobal !== null && comparable ? consultaHipotetica({ numero:comparadoGlobal, esperado, producido: prod }).producidoEstimado : null
  // HU-03-B: cuadre hipotético de la consulta, al lado del estado oficial.
  const cuadraria = consulta && comparadoGlobal !== null && !falta && comparable && consultaHipotetica({ numero:comparadoGlobal, esperado, producido: prod }).cuadraria

  const valorCampo = editaOficial ? fin ?? '' : texto ?? (finOficial ?? '')
  const faltaConteoFinal = hayProduccion && finOficial === null && !!hrefConteoFinal
  // HU-03-B (pedido del dueño 22-dic): si lo que muestra la etiqueta no cuadra (la consulta o, sin consulta, el
  // oficial), la tarjeta toma un tinte muy suave del color de la etiqueta; si cuadra, vuelve a su fondo normal.
  const noCuadra = comparable && !falta && !faltaConteoFinal && (consulta ? !cuadraria : finOficial !== null && !cuadra)

  if (!ubicacion && (calculo?.incierta || produccionInciertaDesde)) return (
    <div data-testid="stock-tarjeta" className="rounded-lg bg-amber-50 p-4">
      <div className="flex items-center gap-2"><span>{icon}</span><h4 className="text-sm font-semibold">{label}</h4><Insignia tono="aviso" testId="stock-sin-evidencia">Sin verificar</Insignia></div>
      <p className="mt-2 text-sm text-amber-900">{produccionInciertaDesde?mensajeProduccionSinVerificar(produccionInciertaDesde):'Hay cargas de embarque sin verificar.'}{produccionInciertaDesde&&calculo?.incierta&&' También revisa las cargas.'}{calculo&&<> Último conteo registrado: <b>{calculo.conteo}</b>.</>} No es un faltante comprobado.</p>
    </div>
  )

  return (
    <div data-testid="stock-tarjeta" data-cuadre={noCuadra ? 'no' : 'normal'} className={cn('rounded-lg p-4 transition-none', noCuadra ? 'bg-red-50/60' : 'bg-gray-50')}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-3">
        <span className="text-lg">{icon}</span>
        <h4 className="text-sm font-semibold">{label}</h4>
        {ubicacion&&!comparable ? (
          <Insignia tono="aviso" testId="stock-ubicacion-sin-verificar">Sin verificar</Insignia>
        ) : falta ? (
          <Insignia tono="aviso" testId="stock-falta-produccion">{consulta ? 'Oficial: falta producción' : 'Falta producción'}</Insignia>
        ) : faltaConteoFinal ? (
          <Insignia tono="mal" testId="stock-falta-conteo-final">Falta el conteo final</Insignia>
        ) : finOficial === null ? (
          <Insignia tono="aviso">{consulta ? 'Oficial: sin conteo final' : 'Sin conteo final'}</Insignia>
        ) : consulta ? (
          <>
            <Insignia tono={cuadraria ? 'ok' : 'mal'} testId="stock-cuadraria">{cuadraria ? 'Cuadraría' : 'No cuadraría'}</Insignia>
            <span className="text-xs text-muted-foreground" data-testid="stock-oficial">{pre}{cuadra ? 'cuadrado' : 'no cuadra'}</span>
          </>
        ) : cuadra ? (
          <Insignia tono="ok">{ubicacion?'Cuadra por ubicación':'Cuadrado'}</Insignia>
        ) : (
          <Insignia tono="mal">No cuadra</Insignia>
        )}
      </div>

      {/* Fórmula visual: Inicial + Producido − Vendido − Pérdidas = Esperado (botellones: sin pérdidas) */}
      <div className="flex items-start gap-2 text-sm flex-wrap mb-3">
        <div className="flex flex-col items-center">
          <span className="text-xs text-muted-foreground">Había al empezar</span>
          <span className="font-bold text-lg">{ini}</span>
        </div>
        {ajustes !== 0 && (
          <>
            <span className="text-muted-foreground text-lg font-medium mt-4">+</span>
            <div className="flex flex-col items-center" data-testid="stock-ajustes">
              <span className="text-xs text-muted-foreground">Ajustes<AyudaTermino texto="Correcciones hechas al revisar un caso de inventario de un día anterior. Entran en este día; el cierre de ese día no cambia." /></span>
              <span className="font-bold text-lg">{ajustes > 0 ? `+${ajustes}` : `−${-ajustes}`}</span>
            </div>
          </>
        )}
        <span className="text-muted-foreground text-lg font-medium mt-4">+</span>
        <div className="flex flex-col items-center" data-testid="stock-producido">
          <span className="text-xs text-muted-foreground">{esBotellon ? 'Llenados' : 'Producido'}</span>
          {falta ? (
            <span className={cn('font-bold text-lg', estimado !== null && 'text-slate-500 underline decoration-dotted decoration-slate-400 underline-offset-4')}>{estimado === null ? '—' : conMenos(estimado)}</span>
          ) : consulta && comparable ? (
            <>
              <span className="font-bold text-lg text-slate-500 underline decoration-dotted decoration-slate-400 underline-offset-4">{producidoConsulta === null ? null : conMenos(producidoConsulta)}</span>
              <InsigniaReportada valor={prod} explicacion="Producción reportada hasta ahora" />
            </>
          ) : (
            <span className="font-bold text-lg">{prod}</span>
          )}
        </div>
        <span className="text-muted-foreground text-lg font-medium mt-4">−</span>
        <div className="flex flex-col items-center">
          <span className="text-xs text-muted-foreground">Vendido</span>
          <span className="font-bold text-lg">{vend}</span>
        </div>
        {!esBotellon && (
          <>
            <span className="text-muted-foreground text-lg font-medium mt-4">−</span>
            <div className="flex flex-col items-center">
              <span className="text-xs text-muted-foreground">Pérdidas<AyudaTermino texto="Lo que se filtró, se rompió o se consumió en la fábrica. No es venta ni queda en el stock." /></span>
              <span className="font-bold text-lg">{perdidas}</span>
            </div>
          </>
        )}
        <span className="text-muted-foreground text-lg font-medium mt-4">=</span>
        <div className="flex flex-col items-center" data-testid="stock-esperado">
          <span className="text-xs text-muted-foreground">{ubicacion?'Esperado total':'Debería haber'}<AyudaTermino texto="Lo que había al empezar + lo producido − lo vendido − las pérdidas. Compáralo con tu conteo final." /></span>
          {consulta && comparable ? (
            <>
              <span className="font-bold text-lg text-slate-500 underline decoration-dotted decoration-slate-400 underline-offset-4">{comparadoGlobal === null ? null : conMenos(comparadoGlobal)}</span>
              {!falta && <InsigniaReportada valor={esperado} explicacion="Esperado según lo reportado" />}
            </>
          ) : (
            <span className={cn('font-bold text-lg', falta || finOficial === null || !comparable ? '' : cuadra ? 'text-green-600' : 'text-red-600')}>{falta ? '—' : conMenos(esperado)}</span>
          )}
        </div>
      </div>

      {aproximadas > 0 && (
        <p className="mb-2 text-xs text-amber-700" data-testid="stock-incluye-aproximadas">
          Incluye {aproximadas} de pedidos sin detalle por día (ver aviso)
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <label className="text-xs text-muted-foreground" htmlFor={`conteo-${label}`}>{ubicacion?'Cantidad contada en fábrica:':'Tu conteo final:'}</label>
        <Input
          id={`conteo-${label}`}
          type="number"
          min={editaOficial ? 0 : undefined}
          inputMode="numeric"
          placeholder="—"
          value={valorCampo}
          onChange={(e) => {
            if (editaOficial) onFinChange?.(Number(e.target.value))
            else setTexto(e.target.value)
          }}
          onBlur={() => {
            // Borrar el campo (o volver al valor oficial) y salir de él deja de nuevo el conteo oficial.
            if (!editaOficial && (texto === null || texto.trim() === '' || numero === finOficial)) setTexto(null)
          }}
          className={cn('w-20 h-8 text-sm',
            consulta ? 'border-indigo-300 bg-white' : comparable && !falta && finOficial !== null && !cuadra && 'border-red-300 bg-red-50')}
        />
        {consulta && <span className="inline-flex rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-bold text-indigo-800">Consulta</span>}
        {!consulta && calculo?.esCalculado && (
          <span className="inline-flex items-center gap-1" data-testid="stock-calculado">
            <span className="inline-flex rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700">Calculado</span>
            <AyudaTermino texto={`El sellador contó ${calculo.conteo}. Después salieron ${calculo.salidas}${calculo.entradas ? ` y volvieron ${calculo.entradas}` : ''}. Si alguien vuelve a contar, se corrige en Producción.`} />
          </span>
        )}
        {!ubicacion && diferencia !== 0 && <Diferencia valor={diferencia} />}
      </div>

      {ubicacion&&<DetalleUbicaciones u={ubicacion} comparado={comparado} consulta={consulta} diferencia={diferenciaUbicacion}/>}
      {calculo?.esCalculado && !calculo.incierta && (
        <div className="mt-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700" data-testid="stock-calculo-detalle">
          <div className="flex justify-between gap-3 py-0.5"><span>Conteo del sellador ({quien(calculo.sellador, calculo.turno)})</span><b>{calculo.conteo}</b></div>
          <div className="flex justify-between gap-3 py-0.5"><span>− Salieron después de ese conteo</span><b>{calculo.salidas}</b></div>
          {calculo.entradas > 0 && <div className="flex justify-between gap-3 py-0.5"><span>+ Volvieron a la fábrica después del conteo</span><b>{calculo.entradas}</b></div>}
          <div className="mt-1 flex justify-between gap-3 border-t border-slate-200 pt-1 font-bold"><span>Quedan (calculado)</span><b className={calculo.calculado < 0 ? 'text-red-700' : ''}>{conMenos(calculo.calculado)}</b></div>
        </div>
      )}
      {calculo && calculo.conteosDelDia.length > 1 && (
        <ul className="mt-2 space-y-0.5 text-xs text-slate-600" data-testid="stock-conteos-turnos">
          {calculo.conteosDelDia.map((c) => (
            <li key={c.produccionId}>
              {quien(c.sellador, c.turno)}: contó {c.conteo} · {c.diferenciaSinEvidencia ? 'diferencia histórica sin verificar' : c.diferenciaPropia === 0 ? 'cuadró en su turno' : c.diferenciaPropia > 0 ? `faltaban ${c.diferenciaPropia} en su turno` : `sobraban ${-c.diferenciaPropia} en su turno`}{!c.diferenciaSinEvidencia && c.diferenciaRegistrada!==undefined && (c.diferenciaRevisionProduccion ? ' · revisado por producción registrada después' : ' · revisado con evidencia de carga')}
            </li>
          ))}
        </ul>
      )}
      {calculo && calculo.negativoPor > 0 && (
        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="stock-negativo">
          El cálculo da −{calculo.negativoPor}: después del conteo salieron {calculo.negativoPor} pacas más de las que se contaron. El inventario queda en 0 y el día pasa a la lista para revisar.
        </p>
      )}

      {faltaConteoFinal && hrefConteoFinal && (
        <div className="mt-3 space-y-2" data-testid="stock-conteo-final-en-produccion">
          <p className="text-xs text-red-800">La producción de este día no trae conteo final. El conteo oficial se guarda en Producción; aquí es solo consulta.</p>
          <Link
            href={hrefConteoFinal}
            className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-input bg-background px-4 text-sm font-semibold hover:bg-accent"
          >
            Agregar el conteo final en Producción
          </Link>
        </div>
      )}
    </div>
  )
}
