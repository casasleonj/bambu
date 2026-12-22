# #865 — modelo diagnóstico reproducible (sin producto)

Ejecutado con Node.js 22, exclusivamente con datos sintéticos; copiar el bloque a un archivo `.cjs` y ejecutar `node archivo.cjs`. Resultado: `{"transitions":26889,"replays":16040,"stale":4010,"conflicts":4010,"rejected":20050,"totalChecks":70999}`. Los contadores son casos simulados, no cobertura de producción, DB, autorizaciones reales ni concurrencia. El código es un modelo pedagógico de estado serial, no apto para reutilizar como motor productivo.

```js
const assert = require('node:assert/strict');
// Modelo de referencia aislado. No importa código de Bambú ni usa BD.
const clone = x => structuredClone(x);
const sum = a => a.reduce((x,y)=>x+y,0);
function create(t,p,a){assert(a>0 && p+a<=t);return {total:t,paid:p,root:a,client:t-p-a,balances:[a,0,0],recoveries:[0,0,0],cash:0,digital:0,deductions:0,version:0,keys:{}}}
function invariant(s){assert.equal(s.root,sum(s.balances)+sum(s.recoveries));assert.equal(s.total,s.paid+s.client+s.root);assert.equal(sum(s.recoveries),s.cash+s.digital+s.deductions);assert(s.balances.every(x=>Number.isSafeInteger(x)&&x>=0));assert(s.client>=0)}
function command(s,q){const key=q.key;const fingerprint=JSON.stringify(q);if(s.keys[key]){if(s.keys[key]!==fingerprint)throw Error('KEY_CONFLICT');return s;}if(q.version!==s.version)throw Error('STALE');const n=clone(s);if(q.kind==='transfer'){if(!q.approved||q.from===q.to||q.amount<=0||q.amount>n.balances[q.from])throw Error('INVALID_TRANSFER');n.balances[q.from]-=q.amount;n.balances[q.to]+=q.amount;}else if(q.kind==='recover'){if(q.amount<=0||q.amount>n.balances[q.from])throw Error('INVALID_RECOVERY');n.balances[q.from]-=q.amount;n.recoveries[q.from]+=q.amount;n[q.medium]+=q.amount;}else if(q.kind==='client'){if(q.amount<=0||q.amount>n.client)throw Error('INVALID_CLIENT');n.paid+=q.amount;n.client-=q.amount;}else throw Error('UNKNOWN');n.version++;n.keys[key]=fingerprint;invariant(n);return n;}
let transitions=0,replays=0,stale=0,conflicts=0,rejected=0;
for(let t=1;t<=20;t++)for(let p=0;p<t;p++)for(let a=1;a<=t-p;a++){
 const s=create(t,p,a);invariant(s);
 for(const m of new Set([1,Math.ceil(a/2),a])){
  const q={kind:'transfer',from:0,to:1,amount:m,approved:true,key:'move',version:0};const n=command(s,q);transitions++;
  assert.deepEqual(command(n,q),n);replays++;
  assert.throws(()=>command(n,{...q,to:2}),/KEY_CONFLICT/);conflicts++;
  assert.throws(()=>command(n,{kind:'recover',from:0,amount:1,medium:'cash',key:'late',version:0}),/STALE/);stale++;
  assert.throws(()=>command(s,{...q,approved:false}),/INVALID_TRANSFER/);rejected++;
  assert.throws(()=>command(s,{...q,amount:a+1}),/INVALID_TRANSFER/);rejected++;
  for(const medium of ['cash','digital','deductions']){
    const recover={kind:'recover',from:1,amount:m,medium,key:'rec',version:1};const z=command(n,recover);transitions++;
    assert.equal(z.balances[1],0);assert.equal(z[medium],m);assert.deepEqual(command(z,recover),z);replays++;
    if(z.balances[0]){const y=command(z,{kind:'transfer',from:0,to:2,amount:z.balances[0],approved:true,key:'move2',version:2});transitions++;assert.equal(sum(y.balances),a-m);}
    assert.throws(()=>command(z,{kind:'recover',from:1,amount:1,medium,key:'excess',version:2}),/INVALID_RECOVERY/);rejected++;
  }
  if(n.client){const y=command(n,{kind:'client',amount:n.client,key:'client',version:1});transitions++;assert.equal(y.client,0);assert.equal(y.root,a);assert.equal(y.cash,0);}
 }
}
console.log(JSON.stringify({transitions,replays,stale,conflicts,rejected,totalChecks:transitions+replays+stale+conflicts+rejected}));
```
