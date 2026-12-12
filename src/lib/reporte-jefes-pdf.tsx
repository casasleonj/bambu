import { Document, Page, Text, View, StyleSheet } from '@react-pdf/renderer'
import type { BloqueReporte, ReporteJefes, SeccionReporte, TonoReporte } from '@/lib/reporte-jefes'

// #1183: el PDF dibuja el mismo modelo que la pantalla (`construirReporteJefes`); aquí no se calcula ninguna cifra.
// Una página A4 vertical por sección: caja, ventas y cartera, operación e inventario.

/** Helvetica del PDF usa WinAnsi: el signo menos tipográfico no existe ahí y se cambia por el guion. */
const pdfTxt = (s: string): string => s.replace(/−/g, '-')

const c = {
  ink: '#111827',
  gris: '#4b5563',
  claro: '#6b7280',
  linea: '#d1d5db',
  suave: '#f3f4f6',
}

const TONO: Record<TonoReporte, { fondo: string; borde: string; texto: string }> = {
  ok: { fondo: '#ecfdf5', borde: '#10b981', texto: '#065f46' },
  mal: { fondo: '#fef2f2', borde: '#ef4444', texto: '#991b1b' },
  aviso: { fondo: '#fffbeb', borde: '#f59e0b', texto: '#92400e' },
  info: { fondo: '#eff6ff', borde: '#3b82f6', texto: '#1e40af' },
  neutro: { fondo: '#f9fafb', borde: '#9ca3af', texto: '#374151' },
}

const st = StyleSheet.create({
  page: { paddingTop: 34, paddingBottom: 50, paddingHorizontal: 40, fontFamily: 'Helvetica', fontSize: 9.5, color: c.ink },
  cab: { flexDirection: 'row', borderBottomWidth: 2, borderBottomColor: '#1f2937', paddingBottom: 6, marginBottom: 10 },
  cabTxt: { fontSize: 10, fontFamily: 'Helvetica-Bold', letterSpacing: 0.6 },
  cabSep: { fontSize: 10, color: c.claro, marginHorizontal: 6 },
  titulo: { fontSize: 18, fontFamily: 'Helvetica-Bold' },
  subtitulo: { fontSize: 9, color: c.gris, marginTop: 2, marginBottom: 8 },
  h4: { fontSize: 10.5, fontFamily: 'Helvetica-Bold', marginTop: 10, marginBottom: 4 },
  h4Nota: { fontSize: 8.5, color: c.gris, fontFamily: 'Helvetica' },
  destacado: { borderWidth: 1, borderColor: c.linea, borderRadius: 6, padding: 10, marginBottom: 4 },
  destEtq: { fontSize: 8, color: c.claro, textTransform: 'uppercase', fontFamily: 'Helvetica-Bold' },
  destVal: { fontSize: 22, fontFamily: 'Helvetica-Bold', marginTop: 2 },
  destDet: { fontSize: 8.5, color: c.gris, marginTop: 2 },
  fila: { flexDirection: 'row', borderTopWidth: 0.5, borderTopColor: '#e5e7eb', paddingVertical: 3 },
  filaCab: { flexDirection: 'row', backgroundColor: c.suave, paddingVertical: 3 },
  celdaCab: { fontSize: 8, fontFamily: 'Helvetica-Bold', color: c.gris },
  aviso: { borderLeftWidth: 4, borderRadius: 4, padding: 8, marginTop: 6 },
  avisoTxt: { fontSize: 10, fontFamily: 'Helvetica-Bold' },
  avisoDet: { fontSize: 8.5, marginTop: 2 },
  nota: { fontSize: 8.5, color: c.gris, marginTop: 4 },
  pie: { position: 'absolute', left: 40, right: 40, bottom: 22, fontSize: 7.5, color: c.claro, borderTopWidth: 0.5, borderTopColor: c.linea, paddingTop: 5, flexDirection: 'row', justifyContent: 'space-between' },
})

function Tabla({ b }: { b: Extract<BloqueReporte, { tipo: 'tabla' }> }) {
  const ancho = (i: number) => (i === 0 ? (b.columnas ? 2.2 : 3) : 1)
  const alinear = (i: number) => (i === 0 ? 'left' as const : 'right' as const)
  return (
    <View>
      {b.columnas && (
        <View style={st.filaCab}>
          {b.columnas.map((col, i) => (
            <Text key={i} style={[st.celdaCab, { flex: ancho(i), textAlign: alinear(i), paddingHorizontal: 3 }]}>{pdfTxt(col)}</Text>
          ))}
        </View>
      )}
      {b.filas.map((f, j) => (
        <View key={j} style={[st.fila, f.estilo === 'total' ? { borderTopWidth: 1, borderTopColor: c.ink } : {}, f.estilo === 'subtotal' ? { backgroundColor: c.suave } : {}]}>
          {f.celdas.map((celda, i) => (
            <Text key={i} style={{ flex: ancho(i), textAlign: alinear(i), paddingHorizontal: 3, fontFamily: f.estilo ? 'Helvetica-Bold' : 'Helvetica' }}>{pdfTxt(celda)}</Text>
          ))}
        </View>
      ))}
    </View>
  )
}

function Bloque({ b }: { b: BloqueReporte }) {
  switch (b.tipo) {
    case 'destacado':
      return (
        <View style={st.destacado}>
          <Text style={st.destEtq}>{pdfTxt(b.etiqueta)}</Text>
          <Text style={st.destVal}>{pdfTxt(b.valor)}</Text>
          {b.detalle && <Text style={st.destDet}>{pdfTxt(b.detalle)}</Text>}
        </View>
      )
    case 'subtitulo':
      return (
        <Text style={st.h4}>
          {pdfTxt(b.texto)}{b.nota ? <Text style={st.h4Nota}>{` ${pdfTxt(b.nota)}`}</Text> : null}
        </Text>
      )
    case 'tabla':
      return <Tabla b={b} />
    case 'aviso': {
      const t = TONO[b.tono]
      return (
        <View style={[st.aviso, { backgroundColor: t.fondo, borderLeftColor: t.borde }]} wrap={false}>
          <Text style={[st.avisoTxt, { color: t.texto }]}>{pdfTxt(b.texto)}</Text>
          {b.detalle && <Text style={[st.avisoDet, { color: t.texto }]}>{pdfTxt(b.detalle)}</Text>}
        </View>
      )
    }
    case 'nota':
      return <Text style={st.nota}>{pdfTxt(b.texto)}</Text>
  }
}

function Pagina({ r, s, n }: { r: ReporteJefes; s: SeccionReporte; n: number }) {
  return (
    <Page size="A4" style={st.page}>
      <View style={st.cab}>
        <Text style={st.cabTxt}>AGUA BAMBÚ</Text>
        <Text style={st.cabSep}>/</Text>
        <Text style={st.cabTxt}>{pdfTxt(r.fechaLarga.toUpperCase())}</Text>
      </View>
      <Text style={st.titulo}>{pdfTxt(s.titulo)}</Text>
      <Text style={st.subtitulo}>{pdfTxt(s.subtitulo)}{n === 0 && r.horaCierre ? ` · Cierre registrado a las ${r.horaCierre}` : ''}</Text>
      {s.bloques.map((b, i) => <Bloque key={i} b={b} />)}
      <View style={st.pie} fixed>
        <Text>Agua Bambú · Reporte Jefes · Cifras en pesos colombianos</Text>
        <Text render={({ pageNumber, totalPages }) => `${pageNumber}/${totalPages}`} />
      </View>
    </Page>
  )
}

export function ReporteJefesPdf({ reporte }: { reporte: ReporteJefes }) {
  return (
    <Document title={`Reporte Jefes ${reporte.fecha}`} author="Agua Bambú">
      {reporte.secciones.map((s, i) => <Pagina key={s.numero} r={reporte} s={s} n={i} />)}
    </Document>
  )
}
