import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {indexDocs,rank,queryTerms,metrics} from './bright.js';

const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
const mean=(rows,key)=>rows.reduce((sum,row)=>sum+row[key],0)/(rows.length||1);
const scoreSummary=rows=>Object.fromEntries(['ndcg10','recall100','mrr100'].map(key=>[key,mean(rows,key)]));
const rrf=(position,k)=>1/(k+position+1);

/**
 * Retrieve from original BRIGHT fragments and full source articles.
 * Parent hits fan out to the corresponding original fragment IDs.
 * All returned IDs belong to the official short-document corpus.
 */
export function fullDocumentRank(fragmentIndex,parentIndex,fragments,query,excluded=[],{
  fragmentPool=1000,parentPool=100,top=100,k=60,fragmentWeight=1,parentWeight=1
}={}){
  if(!Number.isInteger(fragmentPool)||fragmentPool<top||!Number.isInteger(parentPool)||parentPool<1||!Number.isInteger(top)||top<1||!Number.isFinite(k)||k<0||fragmentWeight<0||parentWeight<0)throw Error('Invalid ranking parameters');
  const skip=new Set(excluded.map(String));
  const terms=queryTerms(query);
  const local=rank(fragmentIndex,terms,excluded,fragmentPool);
  const parents=rank(parentIndex,terms,[],parentPool);
  const parentPositions=new Map(parents.map((r,i)=>[stem(r.id),i]));
  const localPositions=new Map(local.map((r,i)=>[r.id,i]));
  const candidates=new Map();
  // Include the local candidate set, plus every fragment of retrieved parents.
  for(const r of local)candidates.set(r.id,0);
  for(const d of fragments)if(!skip.has(String(d.id))&&parentPositions.has(stem(d.id)))candidates.set(String(d.id),0);
  for(const id of candidates.keys()){
    const lp=localPositions.get(id),pp=parentPositions.get(stem(id));
    const score=(lp===undefined?0:fragmentWeight*rrf(lp,k))+
      (pp===undefined?0:parentWeight*rrf(pp,k));
    candidates.set(id,score);
  }
  // Parent-only hits tie at the same parent score; break ties with local
  // lexical score when available, then stable document ID.
  return [...candidates].sort((a,b)=>b[1]-a[1]||
    (localPositions.get(a[0])??Infinity)-(localPositions.get(b[0])??Infinity)||
    a[0].localeCompare(b[0])).slice(0,top).map(([id,score])=>({id,score}));
}
export function evaluateFullDocuments(fragments,parents,examples,{
  limit=Infinity,fragmentPool=1000,parentPool=100,weights=[0.25,0.5,1,2]
}={}){
  const fragmentIndex=indexDocs(fragments),parentIndex=indexDocs(parents);
  const availableParents=new Set(parents.map(p=>stem(p.id)));
  const mapped=fragments.filter(d=>availableParents.has(stem(d.id))).length;
  const parentFragments=new Map();
  for(const d of fragments){const key=stem(d.id);if(!parentFragments.has(key))parentFragments.set(key,[]);parentFragments.get(key).push(String(d.id));}
  const rows=[];
  for(const e of examples.slice(0,limit)){
    const terms=queryTerms(e.query),excluded=e.excluded_ids||[];
    const baseline=rank(fragmentIndex,terms,excluded,100);
    const result={id:String(e.id),metrics:{baseline:metrics(baseline,e.gold_ids)},changed:{}};
    const local=rank(fragmentIndex,terms,excluded,fragmentPool);
    const source=rank(parentIndex,terms,[],parentPool);
    const localPositions=new Map(local.map((r,i)=>[r.id,i]));
    const parentPositions=new Map(source.map((r,i)=>[stem(r.id),i]));
    const skip=new Set(excluded.map(String));
    const candidateIds=new Set(local.map(r=>r.id));
    for(const p of source)for(const id of parentFragments.get(stem(p.id))||[])if(!skip.has(id))candidateIds.add(id);
    const candidates=[...candidateIds].map(id=>({id,localRank:localPositions.get(id),parentRank:parentPositions.get(stem(id))}));
    for(const weight of weights){
      const name='parent_w'+weight;
      const ranked=candidates.map(c=>({id:c.id,score:(c.localRank===undefined?0:rrf(c.localRank,60))+(c.parentRank===undefined?0:weight*rrf(c.parentRank,60)),localRank:c.localRank}))
        .sort((a,b)=>b.score-a.score||(a.localRank??Infinity)-(b.localRank??Infinity)||a.id.localeCompare(b.id)).slice(0,100);
      result.metrics[name]=metrics(ranked,e.gold_ids);
      result.changed[name]=baseline.some((r,i)=>r.id!==ranked[i]?.id);
    }
    rows.push(result);
  }
  const arms=['baseline',...weights.map(w=>'parent_w'+w)];
  return {
    queries:rows.length,documents:fragments.length,longDocuments:parents.length,
    mappedFragments:mapped,fragmentPool,parentPool,weights,
    summary:Object.fromEntries(arms.map(arm=>[arm,scoreSummary(rows.map(r=>r.metrics[arm]))])),
    changed:Object.fromEntries(arms.slice(1).map(arm=>[arm,rows.filter(r=>r.changed[arm]).length])),
    rows
  };
}
async function load(file){return (await fs.readFile(file,'utf8')).split(/\r?\n/).filter(Boolean).map(JSON.parse);}
async function main(){
  const {values:v}=parseArgs({options:{
    task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},
    out:{type:'string',default:'full-document-benchmark.json'},
    limit:{type:'string'},'fragment-pool':{type:'string',default:'1000'},
    'parent-pool':{type:'string',default:'100'},
    weights:{type:'string',default:'0.25,0.5,1,2'}
  }});
  const limit=v.limit===undefined?Infinity:Number(v.limit);
  const fragmentPool=Number(v['fragment-pool']),parentPool=Number(v['parent-pool']);
  const weights=v.weights.split(',').map(Number);
  if(!(limit===Infinity||Number.isInteger(limit)&&limit>0)||
    !Number.isInteger(fragmentPool)||fragmentPool<100||fragmentPool>10000||
    !Number.isInteger(parentPool)||parentPool<1||parentPool>10000||
    !weights.length||weights.some(w=>!Number.isFinite(w)||w<0||w>10))
    throw Error('Invalid arguments');
  const [fragments,parents,examples]=await Promise.all([
    load(path.join(v.cache,v.task+'-documents.jsonl')),
    load(path.join(v.cache,'long',v.task+'-long_documents.jsonl')),
    load(path.join(v.cache,v.task+'-examples.jsonl'))
  ]);
  const report=evaluateFullDocuments(fragments,parents,examples,{limit,fragmentPool,parentPool,weights});
  await fs.writeFile(v.out,JSON.stringify({
    task:v.task,methodology:'Offline BM25 indexes over original BRIGHT fragments and supplied long_documents. Reciprocal-rank fusion of fragment ranks and source-article ranks, source ID stem mapping, original fragment IDs only, exclusions honored, no external data or models. Weight sweep exploratory.',...report
  },null,2)+'\n');
  console.log(JSON.stringify({queries:report.queries,documents:report.documents,longDocuments:report.longDocuments,mappedFragments:report.mappedFragments,changed:report.changed,summary:report.summary},null,2));
  console.log('Wrote',v.out);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)
  main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
