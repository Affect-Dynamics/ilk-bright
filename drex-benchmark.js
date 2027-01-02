import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {indexDocs,rank,queryTerms,metrics,excerpt} from './bright.js';

const PROVIDERS={
  deepinfra:{url:'https://api.deepinfra.com/v1/systemone',model:'nace-ai/drex-v2.0',key:'DEEPINFRA_TOKEN'},
  nace:{url:'https://console.nace.ai/v1/systemone',model:'drex-max-v2.5',key:'NACE_API_KEY'}
};
const read=async file=>(await fs.readFile(file,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const mean=(rows,key)=>rows.reduce((sum,r)=>sum+r[key],0)/(rows.length||1);
const summary=rows=>Object.fromEntries(['ndcg10','recall100','mrr100'].map(k=>[k,mean(rows,k)]));
const hash=async input=>{const {createHash}=await import('node:crypto');return createHash('sha256').update(JSON.stringify(input)).digest('hex');};
export const relevanceLevels=[
  'Irrelevant: no useful connection to resolving the query.',
  'Background: related topic or terminology but little actionable evidence.',
  'Supporting: provides a useful definition, fact, constraint, or partial reasoning step.',
  'Strong: directly supports a substantial step toward the answer.',
  'Decisive: contains the answer or a directly applicable solution or proof.'
];
export const rankingQuestion=id=>({
  type:'score',
  instructions:'For the user query in state, rate passage '+id+' specifically for its usefulness in finding, deriving, or verifying an answer. Judge the evidence or reasoning in that passage, not just shared words. Partial evidence is useful even when it does not solve the query alone. Compare against the same relevance scale used for every passage.',
  criteria:relevanceLevels
});
export function blend(base,scores,weight=0.5){
  if(!Number.isFinite(weight)||weight<0||weight>1)throw Error('Invalid blend weight');
  return base.map((r,i)=>({...r,prior:i,decision:scores.get(r.id)??0,score:(1-weight)*(1-i/base.length)+weight*(scores.get(r.id)??0)}))
    .sort((a,b)=>b.score-a.score||a.prior-b.prior).map(({prior,decision,...r})=>r);
}
export async function decide({url,model,key,query,passages,cacheDir,requestCap,stats}){
  const questions=Object.fromEntries(passages.map((_,i)=>['p'+i,rankingQuestion('p'+i)]));
  const state={query,passages:passages.map((p,i)=>({reference:'p'+i,text:p.text}))};
  const payload={model,state,questions};
  const fingerprint=await hash({url,payload});
  const file=path.join(cacheDir,fingerprint+'.json');
  let body;
  try{body=JSON.parse(await fs.readFile(file,'utf8'));stats.cacheHits++;}
  catch(err){
    if(err.code!=='ENOENT')throw err;
    if(stats.requests>=requestCap)throw Error('Request cap reached before completing selected queries. Partial report retained.');
    if(!key)throw Error('Missing API key');
    stats.requests++;
    const res=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(120000)});
    const raw=await res.text();
    if(!res.ok)throw Error('Drex HTTP '+res.status+': '+raw.slice(0,500));
    body=JSON.parse(raw);
    if(!body.answers)throw Error('Missing answers in Drex response');
    await fs.mkdir(cacheDir,{recursive:true});
    await fs.writeFile(file,JSON.stringify(body));
  }
  const out=new Map();
  passages.forEach((p,i)=>{const value=body.answers?.['p'+i]?.score;if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>relevanceLevels.length-1)throw Error('Invalid Drex relevance score for p'+i);out.set(p.id,value);});
  stats.inputTokens+=Number(body.usage?.input_tokens||body.usage?.prompt_tokens||0);
  return out;
}
export async function evaluate({docs,examples,provider='deepinfra',model,url,key,limit=10,top=20,batch=10,weight=0.5,requestCap=30,cacheDir='data/drex-cache',out='drex-results.json'}){
  const config=PROVIDERS[provider];if(!config)throw Error('Unknown provider');
  if(!Number.isInteger(limit)||limit<1||!Number.isInteger(top)||top<1||top>100||!Number.isInteger(batch)||batch<1||batch>16||!Number.isInteger(requestCap)||requestCap<1)throw Error('Invalid numeric arguments');
  const endpoint=url||config.url,modelId=model||config.model,token=key||process.env[config.key];
  const index=indexDocs(docs),rows=[],stats={requests:0,cacheHits:0,inputTokens:0};
  for(const e of examples.slice(0,limit)){
    const baseline=rank(index,queryTerms(e.query),e.excluded_ids||[],100);
    const selected=baseline.slice(0,top),scores=new Map();
    for(let i=0;i<selected.length;i+=batch){
      const passages=selected.slice(i,i+batch).map(r=>({id:r.id,text:excerpt(index.byId.get(r.id).content,e.query,1600)}));
      const result=await decide({url:endpoint,model:modelId,key:token,query:e.query,passages,cacheDir,requestCap,stats});
      for(const [id,p] of result)scores.set(id,p);
    }
    // Keep all 100 baseline IDs: rerank the judged prefix, then append untouched tail.
    const reranked=[...selected.map((r,i)=>({...r,decision:scores.get(r.id),prior:i})).sort((a,b)=>b.decision-a.decision||a.prior-b.prior).map(({decision,prior,...r})=>r),...baseline.slice(top)];
    const row={id:String(e.id),baseline:metrics(baseline,e.gold_ids),drex:metrics(reranked,e.gold_ids),judgments:scores.size,topIds:reranked.slice(0,10).map(r=>r.id)};
    rows.push(row);
    await fs.writeFile(out,JSON.stringify({provider,model:modelId,endpoint,top,batch,weight,queries:rows.length,stats,summary:{baseline:summary(rows.map(r=>r.baseline)),drex:summary(rows.map(r=>r.drex))},rows},null,2)+'\n');
    console.log(JSON.stringify({id:row.id,baseline:row.baseline.ndcg10,drex:row.drex.ndcg10,requests:stats.requests,cacheHits:stats.cacheHits}));
  }
  return {rows,stats};
}
async function main(){
  const {values:v}=parseArgs({options:{provider:{type:'string',default:'deepinfra'},model:{type:'string'},url:{type:'string'},task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},'decision-cache':{type:'string',default:'data/drex-cache'},out:{type:'string',default:'drex-results.json'},limit:{type:'string',default:'10'},top:{type:'string',default:'20'},batch:{type:'string',default:'10'},weight:{type:'string',default:'0.5'},'request-cap':{type:'string',default:'30'}}});
  const config=PROVIDERS[v.provider];if(!config)throw Error('Unknown provider');
  const docs=await read(path.join(v.cache,v.task+'-documents.jsonl'));
  const examples=await read(path.join(v.cache,v.task+'-examples.jsonl'));
  await evaluate({docs,examples,provider:v.provider,model:v.model,url:v.url,limit:Number(v.limit),top:Number(v.top),batch:Number(v.batch),weight:Number(v.weight),requestCap:Number(v['request-cap']),cacheDir:v['decision-cache'],out:v.out});
}
if(process.argv[1]&&import.meta.url===new URL('file://'+path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
