import type { PrismaClient } from '@prisma/client'
/** La prueba C1 retira una CHECK sólo en una transacción rollback dentro
 * del laboratorio. Validar identidad de servidor además de ambas URLs. */
export async function assertC1Lab(db: Pick<PrismaClient, '$queryRaw'>) {
  const urls=[process.env.DATABASE_URL,process.env.DIRECT_URL??process.env.DATABASE_URL]
  if(process.env.NODE_ENV!=='test'||urls.some(u=>!u||!['localhost','127.0.0.1','[::1]'].includes(new URL(u).hostname))||urls[0]!==urls[1])
    throw new Error('C1 requiere laboratorio local')
  const [v]=await db.$queryRaw<{db:string;usr:string;dir:string;port:string}[]>`
    SELECT current_database() AS db,current_user AS usr,current_setting('data_directory') AS dir,current_setting('port') AS port
  `
  const ci=process.env.GITHUB_ACTIONS==='true'&&process.env.CI==='true'&&v.db==='bambu'&&v.usr==='bambu'&&v.port==='5432'&&v.dir.startsWith('/var/lib/postgresql/')
  const local=v.db==='bambu_qa865_c1'&&v.usr==='qa865c1'&&v.port==='55467'&&/\/qa865-c1(?:-final)?\.[A-Za-z0-9]+\/data$/.test(v.dir)
  const c2b=v.db==='bambu_qa865_c1'&&v.usr==='qa865c1'&&v.port==='55469'&&/\/qa865-c2b\.[A-Za-z0-9]+\/data$/.test(v.dir)
  if(!ci&&!local&&!c2b)throw new Error('C1 identidad de laboratorio no acreditada')
}
