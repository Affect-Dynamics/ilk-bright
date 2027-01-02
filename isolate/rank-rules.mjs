import fs from 'node:fs';
const R=JSON.parse(fs.readFileSync('isolate/nace-es-full/earth_science-isolation-report.json','utf8'));
const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;
function ndcg10(ids,gold){const g=new Set(gold.map(String));let dcg=0;ids.slice(0,10).forEach((id,i)=>{if(g.has(id))dcg+=1/Math.log2(i+2);});let ideal=0;for(let i=0;i<Math.min(10,g.size);i++)ideal+=1/Math.log2(i+2);return ideal?dcg/ideal:0;}
const rules=[];
for(const w of [0,0.25,0.5,1,2,3,5])rules.push({name:'rrf_jev'+w,fn:(pool,j,pri)=>{const order=[...pool].sort((a,b)=>(j[b]??-1)-(j[a]??-1)||pri[a]-pri[b]);const jr=new Map(order.map((id,i)=>[id,i]));return [...pool].map(id=>({id,s:(w/(60+jr.get(id)+1))+(1/(60+pri[id]+1))})).sort((a,b)=>b.s-a.s).map(x=>x.id);}});
for(const k of [50,100,150])rules.push({name:'top'+k+'prior_then_jev',fn:(pool,j,pri)=>pool.slice(0,k).sort((a,b)=>(j[b]??-1)-(j[a]??-1)||pri[a]-pri[b])});
for(const k of [50,100])rules.push({name:'top'+k+'jev_then_prior',fn:(pool,j,pri)=>[...pool].sort((a,b)=>(j[b]??-1)-(j[a]??-1)||pri[a]-pri[b]).slice(0,k).sort((a,b)=>pri[a]-pri[b])});
rules.unshift({name:'jev_only',fn:(pool,j,pri)=>[...pool].sort((a,b)=>(j[b]??-1)-(j[a]??-1)||pri[a]-pri[b])});
rules.push({name:'prior_only',fn:(pool,j,pri)=>[...pool]});
const res=[];
for(const r of rules){const vals=R.results.map(x=>{const pool=x.arms.lexical.candidateIds,j=x.judgments,pri={};pool.forEach((id,i)=>pri[id]=i);return ndcg10(r.fn(pool,j,pri),x.gold);});res.push({name:r.name,ndcg:mean(vals)});}
res.sort((a,b)=>b.ndcg-a.ndcg);
for(const r of res)console.log(r.name.padEnd(24),r.ndcg.toFixed(4));
console.log('queries',R.results.length,'baseline oracle',mean(R.results.map(x=>x.arms.lexical.oracle)).toFixed(4));
