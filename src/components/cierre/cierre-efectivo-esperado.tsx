'use client'

import type { ReactNode } from 'react'
import { AyudaTermino } from '@/components/ui/ayuda-termino'
import { calcularEfectivoEsperado } from '@/lib/cierre-totales'
import { formatCurrency } from '@/lib/utils'

/**
 * #601: «¿Cuánto efectivo debe haber en la caja?». Solo billetes y monedas: lo que llegó por Nequi,
 * transferencia, Daviplata o bono no está en la caja y se informa aparte.
 * #688: el efectivo inicial es la base de caja del día y el cierre solo la LEE: aquí no se escribe. Sin base se muestra «—» y el aviso (`pie`).
 * #646: la respuesta va grande y la cuenta como fichas; «Gastos» abre su lista y «Comisiones» lleva a su bloque.
 */
export function efectivoEsperadoDelCierre(d: {
  baseDia: number; efectivoPagos: number; cobroCarteraEfectivo?: number; abonosDeudaEfectivo?: number;
  totalGastos: number; gastosCajaCalculados?: number; comisiones: number; salarios: number;
}): number {
  return calcularEfectivoEsperado({
    baseDia: d.baseDia, efectivoPagos: d.efectivoPagos, cobroCarteraEfectivo: d.cobroCarteraEfectivo ?? 0, abonosDeudaEfectivo: d.abonosDeudaEfectivo ?? 0,
    totalGastos: d.totalGastos, gastosCajaCalculados: d.gastosCajaCalculados, comisiones: d.comisiones, salariosEfectivo: d.salarios,
  })
}

function irA(id: string) {
  return (e: React.MouseEvent) => {
    const el = document.getElementById(id)
    if (!el) return
    e.preventDefault()
    if (el instanceof HTMLDetailsElement) el.open = true
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
}

function Ficha({ texto, valor, tono, destino, ayuda }: {
  texto: string; valor: number; tono?: 'mas' | 'menos'; destino?: string; ayuda?: string
}) {
  const clases = `inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold ${
    tono === 'mas' ? 'border-green-200 bg-green-50 text-green-800' : tono === 'menos' ? 'border-red-200 bg-red-50 text-red-800' : 'border-slate-200 bg-white text-slate-700'}`
  const contenido = <>{texto} <span className="tabular-nums">{formatCurrency(valor)}</span>{destino ? ' ↓' : ''}</>
  return (
    <span className="inline-flex items-center">
      {destino
        ? <a href={`#${destino}`} onClick={irA(destino)} className={`${clases} hover:underline`}>{contenido}</a>
        : <span className={clases}>{contenido}</span>}
      {ayuda && <AyudaTermino texto={ayuda} />}
    </span>
  )
}

export default function CierreEfectivoEsperado({ baseDia, sinBase, pie, efectivoPagos, cobroCarteraEfectivo, abonosDeudaEfectivo = 0, totalGastos, gastosCajaCalculados, gastosSinMedioOperativos = 0, comisiones, salarios, pagosDigitales, pagosDigitalesSinConfirmar, efectivoEnReparto }: {
  baseDia: number; sinBase?: boolean; pie?: ReactNode; efectivoPagos: number; cobroCarteraEfectivo: number;
  /** #570: abonos de deudas de trabajadores recibidos hoy en efectivo. */
  abonosDeudaEfectivo?: number;
  totalGastos: number; gastosCajaCalculados?: number; gastosSinMedioOperativos?: number; comisiones: number; salarios: number; pagosDigitales: number;
  /** #1142: parte de `pagosDigitales` que sigue `REPORTADO`; no se puede afirmar que llegó. */
  pagosDigitalesSinConfirmar?: number;
  /** #1145: parte de `efectivoPagos` cobrada en la calle por un repartidor. Puede no estar
   *  en el cajón. Ausente/undefined en cierres guardados antes del cambio → no se asume 0. */
  efectivoEnReparto?: number;
}) {
  const debeHaber = efectivoEsperadoDelCierre({ baseDia, efectivoPagos, cobroCarteraEfectivo, abonosDeudaEfectivo, totalGastos, gastosCajaCalculados, comisiones, salarios })
  const gastosDescontados = gastosCajaCalculados ?? totalGastos
  // #1142: la frase afirmaba «ese dinero llegó a la cuenta» de cobros que nadie
  // había verificado. Se separa lo que sí entró de lo que solo está reportado.
  const digitalVerificado = pagosDigitales - (pagosDigitalesSinConfirmar ?? 0)
  const hayDigitalSinConfirmar = (pagosDigitalesSinConfirmar ?? 0) > 0
  // #1145: si parte del efectivo se cobró en la calle, la cifra de «debe haber» no es
  // exacta. El modelo lo sabe (`Pago.recibidoPorId`), así que se dice en pantalla en vez
  // de presentar un número redondo que después no cuadra contra el cajón.
  const hayEnReparto = (efectivoEnReparto ?? 0) > 0
  const efectivoEnOficina = efectivoPagos - (efectivoEnReparto ?? 0)
  return (
    <section aria-labelledby="cierre-debe-haber" data-testid="cierre-efectivo-esperado"
      className="rounded-2xl border-2 border-blue-600 bg-gradient-to-br from-blue-50 to-white p-4">
      <h3 id="cierre-debe-haber" className="flex items-center gap-1 text-sm font-semibold text-slate-900">
        ¿Cuánto efectivo debe haber en la caja?
        <AyudaTermino texto="Es solo el dinero en billetes y monedas. No incluye lo que llegó por Nequi, transferencia o Daviplata, ni lo que quedó fiado." />
      </h3>
      <div data-testid="efectivo-debe-haber" className={`my-1 text-4xl font-extrabold tabular-nums ${sinBase ? 'text-slate-400' : 'text-blue-900'}`}>{sinBase ? '—' : formatCurrency(debeHaber)}</div>
      {!sinBase && (
        <div className="flex flex-wrap items-center gap-2">
          <Ficha texto="Empezó con" valor={baseDia} ayuda="Es la base de caja del día: el efectivo que había en la caja al abrir. Si la editan en «Caja base», aquí se actualiza sola." />
          <Ficha texto="+ Cobrado en efectivo" valor={efectivoPagos} tono="mas" ayuda="Ventas de hoy y pagos de deudas anteriores (fiados) que se recibieron en efectivo." />
          {cobroCarteraEfectivo !== 0 && <Ficha texto="+ Abonos en efectivo" valor={cobroCarteraEfectivo} tono="mas" ayuda="Dinero que un cliente pagó a una factura por aparte, en efectivo." />}
          {abonosDeudaEfectivo !== 0 && <Ficha texto="+ Abonos de deudas recibidos" valor={abonosDeudaEfectivo} tono="mas" destino={undefined}
            ayuda="Efectivo que un trabajador entregó hoy para abonar a su deuda (adelanto, faltante…). Los abonos por transferencia no suman aquí." />}
          {gastosDescontados !== 0 && <Ficha texto="− Gastos de caja" valor={gastosDescontados} tono="menos" destino="cierre-gastos" />}
          {comisiones !== 0 && <Ficha texto="− Comisiones pagadas" valor={comisiones} tono="menos" destino="cierre-comisiones"
            ayuda="Solo lo que ya se le pagó en efectivo a repartidores y selladores. Lo pendiente no resta hasta que se pague." />}
          {salarios > 0 && <Ficha texto="− Salarios" valor={salarios} tono="menos" />}
        </div>
      )}
      {gastosSinMedioOperativos > 0 && <p role="status" className="mt-3 text-sm text-amber-800">Cifra provisional: hay {gastosSinMedioOperativos} gasto(s) operativo(s) sin medio registrado; se conserva su resta anterior hasta verificar el medio.</p>}
      {/* #1145: el modelo sabe qué efectivo cobró un repartidor (`Pago.recibidoPorId`), y
          ese dinero puede seguir en la calle. No se resta — restarlo afirmaría que no llegó
          y tampoco lo sabemos — pero tampoco se calla: el número de arriba deja de ser
          exacto, y quien cuenta la caja tiene que saberlo antes de buscar un faltante. */}
      {!sinBase && hayEnReparto && (
        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900" data-testid="cierre-efectivo-en-reparto">
          <p className="font-semibold">De ese efectivo, {formatCurrency(efectivoEnReparto ?? 0)} se cobró en la calle.</p>
          <p className="mt-1">
            Lo recibió un repartidor y puede no haber llegado todavía al cajón.
            {efectivoEnOficina > 0 && <> En oficina hay registrados {formatCurrency(efectivoEnOficina)} de cobros en efectivo.</>}
            {' '}La cifra de arriba los incluye a todos, así que si al contar la caja falta dinero,
            primero hay que confirmar con el repartidor si ya lo entregó.
          </p>
          <p className="mt-1 text-amber-800">
            Falta el dato de cuánto de ese dinero ya volvió a oficina.
          </p>
        </div>
      )}
      {pie}
      {pagosDigitales > 0 && (
        <p className="mt-3 rounded-lg bg-slate-50 p-3 text-xs leading-relaxed text-slate-600" data-testid="cierre-pagos-digitales">
          {hayDigitalSinConfirmar ? (
            <>
              Además se reportaron {formatCurrency(pagosDigitales)} por Nequi, transferencia u otros medios.{' '}
              {digitalVerificado > 0 && (
                <>De esos, {formatCurrency(digitalVerificado)} ya están verificados y sí entraron a la cuenta. </>
              )}
              <strong className="font-semibold text-amber-800">
                {formatCurrency(pagosDigitalesSinConfirmar ?? 0)} siguen sin verificar:
              </strong>{' '}
              alguien dijo que pagó pero todavía no se cruzó contra el extracto, así que no se pueden contar como recibidos.
              En cualquier caso, nada de esto está en la caja: no cuenta para el conteo del efectivo.
            </>
          ) : (
            <>Además entraron {formatCurrency(pagosDigitales)} por Nequi, transferencia u otros medios, ya verificados. Ese dinero está en la cuenta, no en la caja: no cuenta para el conteo del efectivo.</>
          )}
        </p>
      )}
    </section>
  )
}
