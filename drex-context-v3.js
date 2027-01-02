import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {indexDocs,rank,queryTerms,metrics} from './bright.js';
import {relevanceLevels} from './drex-benchmark.js';
const read=async f=>(await fs.readFile(f,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
export function windowFor(article,fragment,max=5000){
  if(!article)return null;
  const at=article.indexOf(fragment);
  if(at<0)return null;
  const start=Math.max(0,Math.min(at-Math.max(0,Math.floor((max-fragment.length)/2)),article.length-max));
  return article.slice(start,start+Math.max(max,fragment.length));
}
export function buildPayload({query,part,byId,parents,model,maxContext=5000}){
  const grouped=new Map();
  for(let i=0;i<part.length;i++){
    const id=part[i].id,key=stem(id);
    if(!grouped.has(key))grouped.set(key,[]);
    grouped.get(key).push({id,reference:'p'+i,passage:byId.get(id).content});
  }
  const sources={},candidates=[];
  for(const [sourceId,items] of grouped){
    const article=parents.get(sourceId)?.content;
    let text=null;
    if(article){
      const positions=items.map(x=>article.indexOf(x.passage)).filter(x=>x>=0);
      if(positions.length){
        const min=Math.min(...positions),max=Math.max(...positions.map(p=>p+items.find(x=>article.indexOf(x.passage)===p).passage.length));
        const center=Math.floor((min+max)/2),start=Math.max(0,Math.min(center-Math.floor(maxContext/2),article.length-maxContext));
        text=article.slice(start,start+maxContext);
      }
    }
    const contextRef=text===null?null:'s'+Object.keys(sources).length;
    if(contextRef)sources[contextRef]={sourceId,text};
    for(const item of items)candidates.push({reference:item.reference,fragmentId:item.id,passage:item.passage,contextRef});
  }
  candidates.sort((a,b)=>Number(a.reference.slice(1))-Number(b.reference.slice(1)));
  const instructions='Rank the candidate passages as evidence for resolving the actual user question. Distinguish evidence that resolves the concern from information already supplied by the user. Score the candidate passage itself, not facts that appear only elsewhere in its parent article. Context is background, not an independent candidate. Compare all candidates against one shared relevance scale. Do not reward topic similarity alone.';
  const questions=Object.fromEntries(part.map((_,i)=>['p'+i,{type:'score',instructions:instructions+' Score candidate p'+i+'.',criteria:relevanceLevels}]));
  return {model,state:{query,instructions,sources,candidates},questions};
}
export async function run({task='economics',cache='data',queryIndex=8,top=20,batch=10,maxContext=5000,provider='deepinfra',out='drex-context-v3.json',requestCap=0}={}){
  if(!Number.isInteger(queryIndex)||queryIndex<0||!Number.isInteger(top)||top<1||top>100||!Number.isInteger(batch)||batch<1||batch>16||!Number.isInteger(maxContext)||maxContext<500||maxContext>20000||!Number.isInteger(requestCap)||requestCap<0)throw Error('Invalid arguments');
  const config=provider==='deepinfra'?{url:'https://api.deepinfra.com/v1/systemone',model:'nace-ai/drex-v2.0',key:process.env.DEEPINFRA_TOKEN}:provider==='nace'?{url:'https://console.nace.ai/v1/systemone',model:'drex-max-v2.5',key:process.env.NACE_API_KEY}:null;
  if(!config)throw Error('Unknown provider');
  const [docs,articles,examples]=await Promise.all([read(path.join(cache,task+'-documents.jsonl')),read(path.join(cache,'long',task+'-long_documents.jsonl')),read(path.join(cache,task+'-examples.jsonl'))]);
  const e=examples[queryIndex];if(!e)throw Error('Unknown query');
  const idx=indexDocs(docs),parents=new Map(articles.map(p=>[stem(p.id),p]));
  const base=rank(idx,queryTerms(e.query),e.excluded_ids||[],100),selected=base.slice(0,top),scores=new Map(),payloads=[],cacheDir=path.join(cache,'drex-context-v3-cache');
  let requests=0,cacheHits=0;
  const shared=buildPayload({query:e.query,part:selected,byId:idx.byId,parents,model:config.model,maxContext});
  for(let i=0;i<selected.length;i+=batch){
    const part=selected.slice(i,i+batch);
    const keys=part.map((_,j)=>'p'+(i+j));
    const payload={model:shared.model,state:shared.state,questions:Object.fromEntries(keys.map(k=>[k,shared.questions[k]]))};
    const body=JSON.stringify(payload),fingerprint=createHash('sha256').update(JSON.stringify({url:config.url,payload})).digest('hex');
    payloads.push({batch:i/batch+1,bytes:Buffer.byteLength(body),sourceCount:Object.keys(payload.state.sources).length,candidateCount:part.length,missingContext:payload.state.candidates.filter(c=>c.contextRef===null).map(c=>c.fragmentId),sha256:createHash('sha256').update(body).digest('hex')});
    await fs.mkdir(path.dirname(out),{recursive:true});await fs.writeFile(out.replace(/\.json$/,'')+'-request-'+(i/batch+1)+'.json',JSON.stringify(payload,null,2)+'\n');
    let response;
    try{response=JSON.parse(await fs.readFile(path.join(cacheDir,fingerprint+'.json'),'utf8'));cacheHits++;}
    catch(err){
      if(err.code!=='ENOENT')throw err;
      if(requests>=requestCap)continue;
      if(!config.key)throw Error('Missing '+(provider==='deepinfra'?'DEEPINFRA_TOKEN':'NACE_API_KEY'));
      requests++;
      const res=await fetch(config.url,{method:'POST',headers:{Authorization:'Bearer '+config.key,'Content-Type':'application/json'},body,signal:AbortSignal.timeout(120000)});
      const raw=await res.text();if(!res.ok)throw Error('Drex HTTP '+res.status+': '+raw.slice(0,500));
      response=JSON.parse(raw);await fs.mkdir(cacheDir,{recursive:true});await fs.writeFile(path.join(cacheDir,fingerprint+'.json'),JSON.stringify(response));
    }
    if(response)part.forEach((r,j)=>{const value=response.answers?.['p'+(i+j)]?.score;if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>4)throw Error('Invalid score for '+r.id);scores.set(r.id,value);});
  }
  const complete=scores.size===selected.length,ranked=complete?[...selected.map((r,i)=>({...r,prior:i,decision:scores.get(r.id)})).sort((a,b)=>b.decision-a.decision||a.prior-b.prior),...base.slice(top)]:null;
  const gold=new Set(e.gold_ids.map(String));
  const report={method:'shared-state-question-batches-v3',queryIndex,query:e.query,requests,cacheHits,complete,payloads,baseline:metrics(base,e.gold_ids),drex:ranked?metrics(ranked,e.gold_ids):null,rankedTop:ranked?.slice(0,top).map((r,i)=>({id:r.id,rank:i+1,score:scores.get(r.id),gold:gold.has(r.id)}))??null};
  await fs.writeFile(out,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));return report;
}
async function main(){const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},query:{type:'string',default:'8'},top:{type:'string',default:'10'},batch:{type:'string',default:'20'},'max-context':{type:'string',default:'5000'},provider:{type:'string',default:'deepinfra'},out:{type:'string',default:'drex-context-v3.json'},'request-cap':{type:'string',default:'0'}}});await run({task:v.task,cache:v.cache,queryIndex:Number(v.query),top:Number(v.top),batch:Number(v.batch),maxContext:Number(v['max-context']),provider:v.provider,out:v.out,requestCap:Number(v['request-cap'])});}
if(process.argv[1]&&import.meta.url===new URL('file://'+path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
