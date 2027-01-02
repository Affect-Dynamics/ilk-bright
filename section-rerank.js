import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {indexDocs,rank,queryTerms,metrics,tokens} from './bright.js';
import {reconstruct} from './reconstruction-benchmark.js';

const mean=(rows,k)=>rows.reduce((a,r)=>a+r[k],0)/(rows.length||1);
export function headingRelevance(heading,query){
  const q=new Set(tokens(query)),h=new Set(tokens(heading));
  if(!q.size||!h.size)return 0;
  let shared=0;for(const t of q)if(h.has(t))shared++;
  return shared/q.size;
}
export function rerankStructure(candidates,sections,query,{weight=0.1,limit=100}={}){
  if(!Number.isFinite(weight)||weight<0)throw Error('Invalid weight');
  const top=candidates[0]?.score||1;
  return candidates.map((r,i)=>({...r,originalRank:i,structure:headingRelevance(sections.get(String(r.id))||'',query),adjusted:r.score+weight*top*headingRelevance(sections.get(String(r.id))||'',query)}))
    .sort((a,b)=>b.adjusted-a.adjusted||a.originalRank-b.originalRank).slice(0,limit);
}
export function evaluateStructure(docs,long,queries,{pool=100,weights=[0,0.025,0.05,0.1,0.2],limit=Infinity}={}){
  if(!Number.isInteger(pool)||pool<100||pool>5000)throw Error('Invalid pool');
  const alignment=reconstruct(docs,long);
  const idx=indexDocs(docs),rows=[];
  const arms=['baseline',...weights.filter(w=>w!==0).map(w=>'w'+w)];
  for(const e of queries.slice(0,limit)){
    const candidates=rank(idx,queryTerms(e.query),e.excluded_ids||[],pool);
    const baseline=candidates.slice(0,100),result={id:String(e.id),metrics:{baseline:metrics(baseline,e.gold_ids)},changed:{}};
    for(const w of weights.filter(w=>w!==0)){
      const scored=rerankStructure(candidates,alignment.section,e.query,{weight:w});
      result.metrics['w'+w]=metrics(scored,e.gold_ids);
      result.changed['w'+w]=baseline.some((r,i)=>r.id!==scored[i]?.id);
    }
    rows.push(result);
  }
  return {queries:rows.length,documents:docs.length,pool,weights,alignment:alignment.stats,summary:Object.fromEntries(arms.map(arm=>[arm,Object.fromEntries(['ndcg10','recall100','mrr100'].map(k=>[k,mean(rows.map(r=>r.metrics[arm]),k)]))])),changed:Object.fromEntries(arms.slice(1).map(arm=>[arm,rows.filter(r=>r.changed[arm]).length])),rows};
}
async function load(file){return (await fs.readFile(file,'utf8')).split(/\r?\n/).filter(Boolean).map(JSON.parse);}
async function main(){
  const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},out:{type:'string',default:'section-rerank.json'},pool:{type:'string',default:'100'},weights:{type:'string',default:'0,0.025,0.05,0.1,0.2'},limit:{type:'string'}}});
  const pool=Number(v.pool),weights=v.weights.split(',').map(Number),limit=v.limit===undefined?Infinity:Number(v.limit);
  if(!Number.isInteger(pool)||pool<100||pool>5000||!weights.length||weights.some(w=>!Number.isFinite(w)||w<0||w>1)||!(limit===Infinity||Number.isInteger(limit)&&limit>0))throw Error('Invalid args');
  const [docs,long,queries]=await Promise.all([load(path.join(v.cache,v.task+'-documents.jsonl')),load(path.join(v.cache,'long',v.task+'-long_documents.jsonl')),load(path.join(v.cache,v.task+'-examples.jsonl'))]);
  const report=evaluateStructure(docs,long,queries,{pool,weights,limit});
  await fs.writeFile(v.out,JSON.stringify({task:v.task,methodology:'Offline BM25 fixed candidate retrieval; inherited source headings as separate query-token overlap signal, normalized by top BM25 score. No external data or model calls. Weight sweep is exploratory.',...report},null,2)+'\n');
  console.log(JSON.stringify({queries:report.queries,pool:report.pool,alignment:report.alignment,changed:report.changed,summary:report.summary},null,2));
  console.log('Wrote',v.out);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
