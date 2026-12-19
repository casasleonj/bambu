import assert from 'node:assert/strict'
import test from 'node:test'
import { decideNight, verifyFull, observePush, MAX_AGE_MS } from '../reuso-ci.mjs'
const sha='a'.repeat(40), repo='casasleonj/bambu', now=Date.parse('2026-11-19T07:17:00Z')
const ctx={sha,repo,now,event:'schedule',schedule:'17 7 * * 0,2-6',currentRun:200}
const ok={status:'completed',conclusion:'success'}
const stamp=(delta=1000)=>new Date(now-delta).toISOString()
const run={...ok,id:100,path:'.github/workflows/ci.yml',event:'push',head_branch:'main',head_sha:sha,run_attempt:1,created_at:stamp(20000),repository:{full_name:repo},head_repository:{full_name:repo}}
const contract=[['Detect change scope (docs-only vs. executable)','Unit tests of the classifier','Classify diff (declarative vs. requires E2E)'],['Type check + Tests','Type check','Unit tests'],['Lint (non-blocking)','Lint'],['Integration tests (non-blocking)','Run integration tests'],['E2E Hub (V2 ON)','Run Playwright tests (suite del Hub, V2 ON)'],['CI gate (resumen)','Evaluar resultados exigidos'],...Array.from({length:8},(_,i)=>[`E2E (${i+1}/8)`,`Run Playwright tests (shard ${i+1})`])]
function suite(r=run,prefix=''){return contract.map(([name,...steps])=>({...ok,name:prefix+name,completed_at:stamp(),run_id:r.id,run_attempt:r.run_attempt,head_sha:r.head_sha,steps:steps.map(name=>({...ok,name}))}))}
const decide=(runs=[run],jobs=suite(),context=ctx)=>decideNight(context,runs,async()=>jobs)
test('same main SHA and all actual jobs/steps fresh permit nightly reuse only',async()=>{assert.deepEqual(await decide(),{runFull:false,reason:'fresh-exact-main-full',source:100})})
test('force weekly and manual; unknown event or schedule never skip',async()=>{for(const c of [{...ctx,schedule:'17 7 * * 1'},{...ctx,event:'workflow_dispatch'},{...ctx,schedule:''},{...ctx,event:'pull_request'}])assert.equal((await decide([run],suite(),c)).runFull,true)})
test('mismatch SHA, repository, branch, source, current run or PR cannot reuse',async()=>{for(const r of [{...run,head_sha:'b'.repeat(40)},{...run,repository:{full_name:'other/repo'}},{...run,head_repository:{full_name:'other/repo'}},{...run,head_branch:'other'},{...run,event:'pull_request'},{...run,path:'.github/workflows/other.yml'},{...run,id:200}]) assert.equal((await decide([r],suite(r))).runFull,true)})
test('each required job or step missing, duplicated, failed, skipped or cancelled prevents reuse',()=>{for(let i=0;i<contract.length;i++){const jobs=suite();assert.equal(verifyFull(run,jobs.filter((_,j)=>j!==i),ctx),false);assert.equal(verifyFull(run,[...jobs,jobs[i]],ctx),false);for(const conclusion of ['failure','skipped','cancelled',null]){assert.equal(verifyFull(run,jobs.map((j,k)=>k===i?{...j,conclusion}:j),ctx),false);assert.equal(verifyFull(run,jobs.map((j,k)=>k===i?{...j,steps:j.steps.map((s,l)=>l===0?{...s,conclusion}:s)}:j),ctx),false)}assert.equal(verifyFull(run,jobs.map((j,k)=>k===i?{...j,steps:[]}:j),ctx),false)}})
test('integration continue-on-error green job with failed step is not full',()=>{const jobs=suite();jobs.find(j=>j.name.startsWith('Integration')).steps[0].conclusion='failure';assert.equal(verifyFull(run,jobs,ctx),false)})
test('stale, future, invalid job times and mixed run identity or attempts rejected',()=>{for(const patch of [{completed_at:stamp(MAX_AGE_MS)},{completed_at:stamp(-1000)},{completed_at:'bad'},{run_id:999},{head_sha:'b'.repeat(40)},{run_attempt:2}]){const j=suite();Object.assign(j[0],patch);assert.equal(verifyFull(run,j,ctx),false)}assert.equal(verifyFull({...run,run_attempt:2},suite(),ctx),false)})
test('newer red or in-progress candidate prevents falling back to old green',async()=>{for(const patch of [{conclusion:'failure'},{status:'in_progress',conclusion:null},{run_attempt:2}]){const r={...run,id:101,created_at:stamp(2000),...patch};assert.equal((await decide([run,r])).runFull,true)}assert.equal((await decide([{...run,created_at:'bad'}])).runFull,true)})
test('nightly reusable full permitted, nightly reused or missing jobs not certified',async()=>{const r={...run,path:'.github/workflows/ci-nightly.yml',event:'schedule'};assert.equal((await decide([r],suite(r,'Regression full / '))).runFull,false);assert.equal((await decide([r],[])).runFull,true);assert.equal((await decide([r],suite(r))).runFull,true)})
test('PR artifacts are observation only, never permission to skip release',async()=>{const pr={...run,event:'pull_request',head_branch:'topic',head_sha:'b'.repeat(40)};const a={name:`ci-candidate-${sha}`,expired:false,workflow_run:{id:pr.id}};const result=await observePush({...ctx,event:'push'},[a,a,{...a,expired:true},{...a,name:'wrong'}],async()=>pr,async()=>suite(pr));assert.deepEqual(result.possibleDuplicatePRRuns,[100]);assert.equal(result.canSkipRelease,false);assert.equal((await decide([pr],suite(pr))).runFull,true)})
test('no evidence or malformed job payload gives full; API exception is propagated for CLI fallback',async()=>{assert.equal((await decide([])).runFull,true);assert.equal((await decide([run],null)).runFull,true);await assert.rejects(decideNight(ctx,[run],async()=>{throw Error('unavailable')}))})
test('unrecognized additional jobs invalidate the contract',()=>{assert.equal(verifyFull(run,[...suite(),{...ok,name:'New suite'}],ctx),false)})
test('newer direct dispatch blocks reuse because its profile is unproven',async()=>{const direct={...run,id:101,created_at:stamp(2000),event:'workflow_dispatch'};assert.equal((await decide([run,direct],suite(direct))).runFull,true)})

test('solo el build compartido manual omitido y de la misma ejecución conserva evidencia full', () => {
  for (const path of [run.path, '.github/workflows/ci-nightly.yml']) {
    const prefix = path === run.path ? '' : 'Regression full / '
    const r = { ...run, path, event: prefix ? 'schedule' : 'push' }
    const jobs = suite(r, prefix)
    const opt = { status:'completed', conclusion:'skipped', name:prefix+'Preparar build compartido E2E (piloto #896)',
      run_id:r.id, head_sha:r.head_sha, run_attempt:r.run_attempt, steps:null }
    assert.equal(verifyFull(r, [...jobs, opt], ctx), true)
    assert.equal(verifyFull(r, [...jobs, { ...opt, steps:[] }], ctx), true)
    assert.equal(verifyFull(r, [...jobs, opt, opt], ctx), false)
    for (const change of [
      { status:'queued' }, { conclusion:'success' }, { conclusion:'failure' }, { conclusion:'cancelled' },
      { run_id:r.id+1 }, { head_sha:'b'.repeat(40) }, { run_attempt:2 },
      { steps:[{ status:'completed', conclusion:'success' }] }, { steps:'invalid' },
      { name:prefix+'Build similar no reconocido' },
    ]) assert.equal(verifyFull(r, [...jobs, { ...opt, ...change }], ctx), false)
  }
})
