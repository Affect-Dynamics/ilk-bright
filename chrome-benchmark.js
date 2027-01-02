import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {indexDocs,rank,queryTerms,metrics} from './bright.js';
import {auditChrome} from './chrome-audit.js';

const SAFE=new Set(['navigation','sharing','forms','editing']);
export function chromeRank(candidates,flags,{factor=0.1,limit=100}={}){
  return candidates.map((r,i)=>{
    const reasons=flags.get(r.id)||[];
    const demoted=reasons.some(x=>SAFE.has(x));
    return {...r,score:demoted?r.score*factor:r.score,demoted,originalRank:i+1};
  }).sort((a,b)=>b.score-a.score||a.originalRank-b.originalRank).slice(0,limit);
}
const mean=(rows,k)=>rows.reduce((sum,r)=>sum+r[k],0)/(rows.length||1);
export function evaluateChrome(docs,long,queries,{pool=1000,factor=0.1,limit=Infinity}={}){
  const audit=auditChrome(docs,long,{sample:3});
  const flags=new Map(audit.records.map(r=>[r.id,r.reasons]));
  const idx=indexDocs(docs),rows=[];
  let demotedInPool=0,demotedInTop100=0;
  for(const e of queries.slice(0,limit)){
    const candidates=rank(idx,queryTerms(e.query),e.excluded_ids||[],pool);
    const baseline=candidates.slice(0,100);
    const challenger=chromeRank(candidates,flags,{factor,limit:100});
    demotedInPool+=candidates.filter(r=>(flags.get(r.id)||[]).some(x=>SAFE.has(x))).length;
    demotedInTop100+=baseline.filter(r=>(flags.get(r.id)||[]).some(x=>SAFE.has(x))).length;
    rows.push({id:String(e.id),baseline:metrics(baseline,e.gold_ids),chrome:metrics(challenger,e.gold_ids),changed:baseline.some((r,i)=>r.id!==challenger[i]?.id)});
  }
  return {queries:rows.length,documents:docs.length,pool,factor,demotedInPool,demotedInTop100,changedQueries:rows.filter(r=>r.changed).length,summary:Object.fromEntries(['baseline','chrome'].map(arm=>[arm,Object.fromEntries(['ndcg10','recall100','mrr100'].map(k=>[k,mean(rows.map(r=>r[arm]),k)]))])),rows};
}
async function load(file){return (await fs.readFile(file,'utf8')).split(/\r?\n/).filter(Boolean).map(JSON.parse);}
async function main(){
  const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},out:{type:'string',default:'chrome-benchmark.json'},pool:{type:'string',default:'1000'},factor:{type:'string',default:'0.1'},limit:{type:'string'}}});
  const pool=Number(v.pool),factor=Number(v.factor),limit=v.limit===undefined?Infinity:Number(v.limit);
  if(!Number.isInteger(pool)||pool<100||pool>5000||!Number.isFinite(factor)||factor<0||factor>1||!(limit===Infinity||Number.isInteger(limit)&&limit>0))throw Error('Invalid arguments');
  const [docs,long,queries]=await Promise.all([load(path.join(v.cache,v.task+'-documents.jsonl')),load(path.join(v.cache,'long',v.task+'-long_documents.jsonl')),load(path.join(v.cache,v.task+'-examples.jsonl'))]);
  const result=evaluateChrome(docs,long,queries,{pool,factor,limit});
  await fs.writeFile(v.out,JSON.stringify({task:v.task,methodology:'Offline BM25 top-pool rescoring. Only explicit navigation/sharing/forms/editing flags demoted. All original documents and IDs retained. No gold used for ranking. No model calls.',...result},null,2)+'\n');
  console.log(JSON.stringify({queries:result.queries,demotedInPool:result.demotedInPool,demotedInTop100:result.demotedInTop100,changedQueries:result.changedQueries,summary:result.summary},null,2));
  console.log('Wrote',v.out);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
