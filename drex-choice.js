import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {indexDocs,rank,queryTerms} from './bright.js';
import {buildPayload} from './drex-context-v3.js';
const read=async file=>(await fs.readFile(file,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
export async function run({task='economics',cache='data',queryIndex=8,top=20,maxContext=5000,provider='deepinfra',out='drex-choice.json',requestCap=0}={}){
  if(!Number.isInteger(queryIndex)||queryIndex<0||!Number.isInteger(top)||top<2||top>52||!Number.isInteger(maxContext)||maxContext<500||maxContext>20000||![0,1].includes(requestCap))throw Error('Invalid arguments');
  const config=provider==='deepinfra'?{url:'https://api.deepinfra.com/v1/systemone',model:'nace-ai/drex-v2.0',key:process.env.DEEPINFRA_TOKEN}:provider==='nace'?{url:'https://console.nace.ai/v1/systemone',model:'drex-max-v2.5',key:process.env.NACE_API_KEY}:null;
  if(!config)throw Error('Unknown provider');
  const [docs,articles,examples]=await Promise.all([read(path.join(cache,task+'-documents.jsonl')),read(path.join(cache,'long',task+'-long_documents.jsonl')),read(path.join(cache,task+'-examples.jsonl'))]);
  const e=examples[queryIndex];if(!e)throw Error('Unknown query');
  const idx=indexDocs(docs),stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
  const parents=new Map(articles.map(p=>[stem(p.id),p]));
  const baseline=rank(idx,queryTerms(e.query),e.excluded_ids||[],100),part=baseline.slice(0,top);
  const shared=buildPayload({query:e.query,part,byId:idx.byId,parents,model:config.model,maxContext});
  const criteria=Object.fromEntries(part.map((r,i)=>['p'+i,'Candidate passage p'+i+' (fragmentId '+r.id+'). Choose this only if the passage itself is the most useful evidence for answering the user query.']));
  const payload={model:config.model,state:{...shared.state,instructions:'Choose the single candidate passage providing the strongest direct evidence for resolving the user query. Judge candidate passage text, not surrounding source context. Do not reward topical overlap or repetition of facts already in the query. Source context only clarifies passage meaning.'},questions:{best:{type:'choice',instructions:'Which ONE candidate passage is most useful for finding, deriving, or verifying the answer to the user query? Choose its p-number. Base the decision on the candidate passage, not on facts elsewhere in its parent source.',criteria}}};
  const body=JSON.stringify(payload),fingerprint=createHash('sha256').update(JSON.stringify({url:config.url,payload})).digest('hex'),cacheDir=path.join(cache,'drex-choice-cache'),file=path.join(cacheDir,fingerprint+'.json');
  await fs.mkdir(path.dirname(out),{recursive:true});
  await fs.writeFile(out.replace(/\.json$/,'')+'-request.json',JSON.stringify(payload,null,2)+'\n');
  let response=null,cacheHit=false,requests=0;
  try{response=JSON.parse(await fs.readFile(file,'utf8'));cacheHit=true;}
  catch(err){
    if(err.code!=='ENOENT')throw err;
    if(requestCap===1){
      if(!config.key)throw Error('Missing '+(provider==='deepinfra'?'DEEPINFRA_TOKEN':'NACE_API_KEY'));
      requests=1;
      const res=await fetch(config.url,{method:'POST',headers:{Authorization:'Bearer '+config.key,'Content-Type':'application/json'},body,signal:AbortSignal.timeout(120000)});
      const raw=await res.text();
      if(!res.ok)throw Error('Drex HTTP '+res.status+': '+raw.slice(0,1000));
      response=JSON.parse(raw);await fs.mkdir(cacheDir,{recursive:true});await fs.writeFile(file,JSON.stringify(response,null,2)+'\n');
    }
  }
  // Preserve the unmodified provider response: choice response structure must be verified empirically.
  if(response)await fs.writeFile(out.replace(/\.json$/,'')+'-response.json',JSON.stringify(response,null,2)+'\n');
  const answer=response?.answers?.best??null;
  const gold=new Set(e.gold_ids.map(String));
  const report={method:'single-choice-top-n',queryIndex,top,requests,cacheHit,bytes:Buffer.byteLength(body),sourceCount:Object.keys(payload.state.sources).length,candidateCount:part.length,questionCount:1,answer,rawResponseFile:response?out.replace(/\.json$/,'')+'-response.json':null,baselineTop:part.map((r,i)=>({reference:'p'+i,id:r.id,bm25Rank:i+1,gold:gold.has(r.id)})),note:'Choice selects a winner; this does not produce an nDCG ranking.'};
  await fs.writeFile(out,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));return report;
}
async function main(){const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},query:{type:'string',default:'8'},top:{type:'string',default:'20'},'max-context':{type:'string',default:'5000'},provider:{type:'string',default:'deepinfra'},out:{type:'string',default:'drex-choice.json'},'request-cap':{type:'string',default:'0'}}});await run({task:v.task,cache:v.cache,queryIndex:Number(v.query),top:Number(v.top),maxContext:Number(v['max-context']),provider:v.provider,out:v.out,requestCap:Number(v['request-cap'])});}
if(process.argv[1]&&import.meta.url===new URL('file://'+path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
