import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { CompartirReporteJefes } from '../compartir-reporte-jefes'
import { ConteosReporteJefes, CONTEOS_VACIOS, conteosDesdeTexto, validarConteosTexto, type ConteosTexto } from '../conteos-reporte-jefes'
import { validarConteosReporte } from '@/lib/reporte-jefes'

const pdfOk = () => new Response(new Blob(['%PDF-1.4'], { type: 'application/pdf' }), { status: 200 })

function montar() {
  const volver = vi.fn()
  render(<CompartirReporteJefes fecha="2026-12-11" archivo="Reporte-Jefes-2026-12-11.pdf" onVolverACaja={volver} />)
  return { volver }
}

describe('#1183 CompartirReporteJefes', () => {
  const nav = navigator
  let clicks: string[]
  beforeEach(() => {
    clicks = []
    vi.stubGlobal('fetch', vi.fn(async () => pdfOk()))
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicks.push(this.download) })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    Reflect.deleteProperty(nav, 'share')
    Reflect.deleteProperty(nav, 'canShare')
  })

  it('comparte el ARCHIVO PDF con Web Share cuando el dispositivo lo permite', async () => {
    const share = vi.fn(async () => undefined)
    Object.assign(nav, { share, canShare: () => true })
    montar()
    const boton = await screen.findByRole('button', { name: 'Compartir PDF por WhatsApp' })
    await waitFor(() => expect(boton).toBeEnabled())
    fireEvent.click(boton)
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    const arg = share.mock.calls[0] as unknown as [{ files: File[] }]
    expect(arg[0].files[0].name).toBe('Reporte-Jefes-2026-12-11.pdf')
    expect(arg[0].files[0].type).toBe('application/pdf')
    expect(clicks).toEqual([])
  })

  it('cancelar el selector no es un error y no descarga', async () => {
    Object.assign(nav, { share: vi.fn(async () => { throw new DOMException('cancel', 'AbortError') }), canShare: () => true })
    montar()
    const boton = await screen.findByRole('button', { name: 'Compartir PDF por WhatsApp' })
    await waitFor(() => expect(boton).toBeEnabled())
    fireEvent.click(boton)
    const aviso = await screen.findByTestId('reporte-compartir-aviso')
    expect(aviso).toHaveTextContent('No se compartió nada')
    expect(aviso).toHaveAttribute('role', 'status')
    expect(clicks).toEqual([])
  })

  it('error al compartir: descarga el PDF y lo avisa', async () => {
    Object.assign(nav, { share: vi.fn(async () => { throw new Error('boom') }), canShare: () => true })
    montar()
    const boton = await screen.findByRole('button', { name: 'Compartir PDF por WhatsApp' })
    await waitFor(() => expect(boton).toBeEnabled())
    fireEvent.click(boton)
    const aviso = await screen.findByTestId('reporte-compartir-aviso')
    expect(aviso).toHaveAttribute('role', 'alert')
    expect(aviso).toHaveTextContent('Se descargó Reporte-Jefes-2026-12-11.pdf')
    expect(clicks).toEqual(['Reporte-Jefes-2026-12-11.pdf'])
  })

  it('dispositivo sin compartir archivos: descarga y avisa con claridad', async () => {
    montar()
    const boton = await screen.findByRole('button', { name: 'Compartir PDF por WhatsApp' })
    await waitFor(() => expect(boton).toBeEnabled())
    fireEvent.click(boton)
    expect(await screen.findByTestId('reporte-compartir-aviso')).toHaveTextContent('no deja adjuntar archivos')
    expect(clicks).toEqual(['Reporte-Jefes-2026-12-11.pdf'])
  })

  it('si el PDF no se puede preparar, no comparte y deja reintentar', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Ese día no tiene un cierre guardado.' } }), { status: 404 }))
      .mockResolvedValueOnce(pdfOk())
    vi.stubGlobal('fetch', f)
    montar()
    expect(await screen.findByTestId('reporte-compartir-aviso')).toHaveTextContent('No se pudo preparar el PDF')
    expect(screen.getByTestId('reporte-compartir')).toBeDisabled()
    fireEvent.click(screen.getByTestId('reporte-reintentar'))
    await waitFor(() => expect(screen.getByTestId('reporte-compartir')).toBeEnabled())
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('«Volver a Caja» sale del reporte; no hay botón al Dashboard', async () => {
    const { volver } = montar()
    fireEvent.click(screen.getByTestId('reporte-volver-caja'))
    expect(volver).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/Dashboard/)).toBeNull()
  })
})

function ConteosControlados({ inicial = CONTEOS_VACIOS, faltantes = false }: { inicial?: ConteosTexto; faltantes?: boolean }) {
  const [v, setV] = useState(inicial)
  return <ConteosReporteJefes valores={v} onChange={(k, x) => setV((t) => ({ ...t, [k]: x }))} mostrarFaltantes={faltantes} deshabilitado={false} />
}

describe('#1183 ConteosReporteJefes', () => {
  it('ningún campo viene prellenado', () => {
    render(<ConteosControlados />)
    for (const k of ['tubularesAgua', 'tubularesHielo', 'reempaquesAgua', 'unidadesSueltas']) {
      expect(screen.getByTestId(`conteo-${k}`)).toHaveValue('')
    }
  })

  it('marca «Falta» en los obligatorios vacíos y confirma el 0 explícito', () => {
    render(<ConteosControlados faltantes />)
    expect(screen.getAllByText('Falta. Si no hay, escribe 0.')).toHaveLength(3)
    fireEvent.change(screen.getByTestId('conteo-tubularesAgua'), { target: { value: '0' } })
    expect(screen.getByText('✓ Cero confirmado')).toBeInTheDocument()
    expect(screen.getAllByText('Falta. Si no hay, escribe 0.')).toHaveLength(2)
  })

  it('cliente y servidor rechazan igual: vacío, decimal y negativo; los tres en 0 pasan', () => {
    const base: ConteosTexto = { tubularesAgua: '1', tubularesHielo: '2', reempaquesAgua: '3', unidadesSueltas: '' }
    for (const k of ['tubularesAgua', 'tubularesHielo', 'reempaquesAgua'] as const) {
      for (const malo of ['', '1.5', '-1', 'abc']) {
        const t = { ...base, [k]: malo }
        expect(validarConteosTexto(t).ok).toBe(false)
        expect(validarConteosReporte(conteosDesdeTexto(t)).ok).toBe(false)
      }
    }
    const ceros: ConteosTexto = { tubularesAgua: '0', tubularesHielo: '0', reempaquesAgua: '0', unidadesSueltas: '' }
    expect(validarConteosTexto(ceros).ok).toBe(true)
    expect(validarConteosReporte(conteosDesdeTexto(ceros))).toEqual({ ok: true, conteos: { tubularesAgua: 0, tubularesHielo: 0, reempaquesAgua: 0, unidadesSueltas: null } })
  })
})
