import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {indexDocs,rank,queryTerms,metrics,excerpt} from './bright.js';
import {rankingQuestion,relevanceLevels} from './drex-benchmark.js';

const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
const read=async f=>(await fs.readFile(f,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
export function buildContextState(query,passages,parents,maxContext=12000){
  return {query,candidates:passages.map((p,i)=>({
    reference:'p'+i,fragmentId:p.id,passage:p.content,
    sourceArticle:parents.get(stem(p.id))?.content?.slice(0,maxContext)??null
  }))};
}
export function ordered(rows,scores){
  return rows.map((r,i)=>({...r,originalRank:i+1,drexScore:scores.get(r.id)}))
    .sort((a,b)=>b.drexScore-a.drexScore||a.originalRank-b.originalRank);
}
export async function run({task='economics',cache='data',queryIndex=8,top=20,batch=5,maxContext=12000,provider='deepinfra',model,url,out='drex-context-audit.json',requestCap=4}={}){
  if(!Number.isInteger(queryIndex)||queryIndex<0||!Number.isInteger(top)||top<1||top>100||!Number.isInteger(batch)||batch<1||batch>10||!Number.isInteger(maxContext)||maxContext<500||maxContext>100000||!Number.isInteger(requestCap)||requestCap<0)throw Error('Invalid arguments');
  const config=provider==='deepinfra'?{url:'https://api.deepinfra.com/v1/systemone',model:'nace-ai/drex-v2.0',key:process.env.DEEPINFRA_TOKEN}:provider==='nace'?{url:'https://console.nace.ai/v1/systemone',model:'drex-max-v2.5',key:process.env.NACE_API_KEY}:null;
  if(!config)throw Error('Invalid provider');
  const [docs,articles,examples]=await Promise.all([read(path.join(cache,task+'-documents.jsonl')),read(path.join(cache,'long',task+'-long_documents.jsonl')),read(path.join(cache,task+'-examples.jsonl'))]);
  const e=examples[queryIndex];if(!e)throw Error('Query index not found');
  const index=indexDocs(docs),parentMap=new Map(articles.map(p=>[stem(p.id),p]));
  const baseline=rank(index,queryTerms(e.query),e.excluded_ids||[],100),selected=baseline.slice(0,top);
  const gold=new Set(e.gold_ids.map(String)),scores=new Map(),audit=[],cacheDir=path.join(cache,'drex-context-cache');
  let requests=0,cacheHits=0;
  for(let i=0;i<selected.length;i+=batch){
    const part=selected.slice(i,i+batch);
    const passages=part.map(r=>({id:r.id,content:index.byId.get(r.id).content}));
    const state=buildContextState(e.query,passages,parentMap,maxContext);
    const questions=Object.fromEntries(part.map((_,j)=>['p'+j,rankingQuestion('p'+j)]));
    const payload={model:model||config.model,state,questions};
    const fingerprint=createHash('sha256').update(JSON.stringify({url:url||config.url,payload})).digest('hex');
    const file=path.join(cacheDir,fingerprint+'.json');
    let response;
    try{response=JSON.parse(await fs.readFile(file,'utf8'));cacheHits++;}
    catch(err){
      if(err.code!=='ENOENT')throw err;
      if(requests>=requestCap)throw Error('Request cap reached. Increase --request-cap to finish.');
      if(!config.key)throw Error('Missing API key for '+provider);
      requests++;
      const res=await fetch(url||config.url,{method:'POST',headers:{Authorization:'Bearer '+config.key,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(120000)});
      const raw=await res.text();if(!res.ok)throw Error('Drex HTTP '+res.status+': '+raw.slice(0,500));
      response=JSON.parse(raw);await fs.mkdir(cacheDir,{recursive:true});await fs.writeFile(file,JSON.stringify(response));
    }
    part.forEach((r,j)=>{
      const score=response.answers?.['p'+j]?.score;
      if(typeof score!=='number'||!Number.isFinite(score)||score<0||score>relevanceLevels.length-1)throw Error('Invalid score for '+r.id);
      scores.set(r.id,score);
      audit.push({id:r.id,bm25Rank:i+j+1,gold:gold.has(r.id),drexScore:score,parent:stem(r.id),parentFound:parentMap.has(stem(r.id)),passagePreview:excerpt(index.byId.get(r.id).content,e.query,350)});
    });
  }
  const ranked=[...ordered(selected,scores),...baseline.slice(top)];
  const report={task,queryIndex,query:e.query,provider,model:model||config.model,top,batch,maxContext,requests,cacheHits,goldInTop20:selected.filter(r=>gold.has(r.id)).length,goldInTop100:baseline.filter(r=>gold.has(r.id)).length,baseline:metrics(baseline,e.gold_ids),drex:metrics(ranked,e.gold_ids),rankedTop20:ranked.slice(0,top).map((r,i)=>({id:r.id,rank:i+1,bm25Rank:audit.find(a=>a.id===r.id)?.bm25Rank,score:scores.get(r.id),gold:gold.has(r.id)})),audit};
  await fs.writeFile(out,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({queryIndex,requests,cacheHits,goldInTop20:report.goldInTop20,goldInTop100:report.goldInTop100,baseline:report.baseline,drex:report.drex,rankedTop20:report.rankedTop20},null,2));
  return report;
}
async function main(){const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},query:{type:'string',default:'8'},top:{type:'string',default:'20'},batch:{type:'string',default:'5'},'max-context':{type:'string',default:'12000'},provider:{type:'string',default:'deepinfra'},model:{type:'string'},url:{type:'string'},out:{type:'string',default:'drex-context-audit.json'},'request-cap':{type:'string',default:'4'}}});await run({task:v.task,cache:v.cache,queryIndex:Number(v.query),top:Number(v.top),batch:Number(v.batch),maxContext:Number(v['max-context']),provider:v.provider,model:v.model,url:v.url,out:v.out,requestCap:Number(v['request-cap'])});}
if(process.argv[1]&&import.meta.url===new URL('file://'+path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
