import ProduccionClient from './produccion-client'

/** #1207: `?fecha=YYYY-MM-DD` abre Producción en ese día (el cierre enlaza aquí para registrar o completar el conteo final). */
export default async function ProduccionPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const { fecha } = await searchParams
  return <ProduccionClient fechaInicial={typeof fecha === 'string' ? fecha : undefined} />
}
