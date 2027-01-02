import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {indexDocs,rank,queryTerms,metrics} from './bright.js';
import {buildPayload} from './drex-context-v3.js';
const read=async f=>(await fs.readFile(f,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
function config(provider){if(provider==='deepinfra')return {url:'https://api.deepinfra.com/v1/systemone',model:'nace-ai/drex-v2.0',key:process.env.DEEPINFRA_TOKEN};if(provider==='nace')return {url:'https://console.nace.ai/v1/systemone',model:'drex-max-v2.5',key:process.env.NACE_API_KEY};throw Error('Unknown provider');}
async function choose({query,part,idx,parents,conf,maxContext,cache,requestAllowed}){
  const shared=buildPayload({query,part,byId:idx.byId,parents,model:conf.model,maxContext});
  const criteria=Object.fromEntries(part.map((r,i)=>['p'+i,'Candidate p'+i+' (fragment '+r.id+'). Select only if this passage gives the strongest evidence to resolve the query.']));
  const payload={model:conf.model,state:{...shared.state,instructions:'Choose the passage that provides the strongest direct evidence for resolving the question. Evaluate passage text, not parent context. Do not reward repetition of the query.'},questions:{best:{type:'choice',instructions:'Which ONE passage best helps answer the question? Judge candidate passage only.',criteria}}};
  const key=createHash('sha256').update(JSON.stringify({url:conf.url,payload})).digest('hex'),file=path.join(cache,'drex-tournament-cache',key+'.json');
  let response,requests=0,cacheHit=false;
  try{response=JSON.parse(await fs.readFile(file,'utf8'));cacheHit=true;}catch(e){if(e.code!=='ENOENT')throw e;if(!requestAllowed)return {pending:true,requests:0,cacheHit:false};if(!conf.key)throw Error('Missing provider API key');const res=await fetch(conf.url,{method:'POST',headers:{Authorization:'Bearer '+conf.key,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(120000)});const raw=await res.text();if(!res.ok)throw Error('Drex HTTP '+res.status+': '+raw.slice(0,1000));response=JSON.parse(raw);requests=1;await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(response,null,2)+'\n');}
  const answer=response?.answers?.best,probs=answer?.probabilities;
  if(!probs)throw Error('Missing choice probabilities');
  const ranked=part.map((r,i)=>({...r,prior:i,probability:probs['p'+i]}));
  if(ranked.some(r=>typeof r.probability!=='number'||!Number.isFinite(r.probability)||r.probability<0))throw Error('Invalid choice probabilities');
  ranked.sort((a,b)=>b.probability-a.probability||a.prior-b.prior);
  return {ranked,requests,cacheHit,selected:answer.choice};
}
export async function run({task='economics',cache='data',queries=[1,2,3],pool=100,groupSize=20,advance=3,maxContext=5000,provider='deepinfra',requestCap=18,out='drex-tournament.json'}={}){
  if(![pool,groupSize,advance,maxContext,requestCap].every(Number.isInteger)||pool<2||pool>100||groupSize<2||groupSize>52||advance<1||advance* Math.ceil(pool/groupSize)>52||maxContext<500||maxContext>20000||requestCap<0)throw Error('Invalid settings');
  const [docs,articles,examples]=await Promise.all([read(path.join(cache,task+'-documents.jsonl')),read(path.join(cache,'long',task+'-long_documents.jsonl')),read(path.join(cache,task+'-examples.jsonl'))]);
  const idx=indexDocs(docs),parents=new Map(articles.map(p=>[stem(p.id),p])),conf=config(provider);let requests=0;const rows=[];
  for(const queryIndex of queries){
    const e=examples[queryIndex];if(!e)throw Error('Unknown query '+queryIndex);
    const baseline=rank(idx,queryTerms(e.query),e.excluded_ids||[],100).slice(0,pool),gold=new Set(e.gold_ids.map(String));
    const groups=[],finalists=[];let pending=false;
    for(let j=0;j<baseline.length;j+=groupSize){
      const part=baseline.slice(j,j+groupSize);
      if(part.length===1){finalists.push({...part[0],bm25Rank:j+1});continue;}
      const r=await choose({query:e.query,part,idx,parents,conf,maxContext,cache,requestAllowed:requests<requestCap});requests+=r.requests;
      if(r.pending){pending=true;break;}
      const selected=r.ranked.slice(0,advance).map(x=>({id:x.id,bm25Rank:j+x.prior+1,groupProbability:x.probability,gold:gold.has(x.id)}));
      groups.push({startRank:j+1,endRank:j+part.length,cacheHit:r.cacheHit,selected});
      finalists.push(...selected);
    }
    let final=null;
    if(!pending&&finalists.length>=2){
      const part=finalists.map(x=>({id:x.id,score:baseline.find(y=>y.id===x.id)?.score??0}));
      const r=await choose({query:e.query,part,idx,parents,conf,maxContext,cache,requestAllowed:requests<requestCap});requests+=r.requests;
      if(r.pending)pending=true;else final=r.ranked.map(x=>({id:x.id,bm25Rank:finalists[x.prior].bm25Rank,finalProbability:x.probability,gold:gold.has(x.id)}));
    }
    const goldRanks=baseline.flatMap((x,i)=>gold.has(x.id)?[i+1]:[]);
    const row={queryIndex,complete:!pending,baseline:metrics(baseline,e.gold_ids),goldRanks,groupCount:groups.length,groups,finalists:finalists.length,finalistsGold:finalists.filter(x=>x.gold).length,final,finalTopGold:final?.[0]?.gold??null,finalTopGoldInTop10:final?final.slice(0,10).filter(x=>x.gold).length:null};
    rows.push(row);console.log(JSON.stringify({queryIndex,complete:row.complete,goldRanks,finalists:row.finalists,finalistsGold:row.finalistsGold,finalTopGold:row.finalTopGold,finalTopGoldInTop10:row.finalTopGoldInTop10,requests}));
    if(pending)break;
  }
  const report={task,pool,groupSize,advance,requestCap,requests,rows,note:'Diagnostic gold promotion only. Finalist probabilities do not constitute a full-corpus nDCG ranking.'};
  await fs.mkdir(path.dirname(out),{recursive:true});await fs.writeFile(out,JSON.stringify(report,null,2)+'\n');return report;
}
async function main(){const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},queries:{type:'string',default:'1,2,3'},pool:{type:'string',default:'100'},'group-size':{type:'string',default:'20'},advance:{type:'string',default:'3'},'max-context':{type:'string',default:'5000'},provider:{type:'string',default:'deepinfra'},'request-cap':{type:'string',default:'18'},out:{type:'string',default:'drex-tournament.json'}}});await run({task:v.task,cache:v.cache,queries:v.queries.split(',').map(Number),pool:Number(v.pool),groupSize:Number(v['group-size']),advance:Number(v.advance),maxContext:Number(v['max-context']),provider:v.provider,requestCap:Number(v['request-cap']),out:v.out});}
if(process.argv[1]&&import.meta.url===new URL('file://'+path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
