import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {indexDocs,rank,queryTerms} from './bright.js';
import {buildContextState} from './drex-context-audit.js';
import {rankingQuestion} from './drex-benchmark.js';

const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
const read=async f=>(await fs.readFile(f,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const sha=s=>createHash('sha256').update(s).digest('hex');
export async function auditPayloads({task='economics',cache='data',queryIndex=8,top=20,batch=5,maxContext=12000,provider='deepinfra',model,url,out='drex-payload-audit'}={}){
  const defaults=provider==='deepinfra'?{url:'https://api.deepinfra.com/v1/systemone',model:'nace-ai/drex-v2.0'}:provider==='nace'?{url:'https://console.nace.ai/v1/systemone',model:'drex-max-v2.5'}:null;
  if(!defaults)throw Error('Unknown provider');
  if(!Number.isInteger(queryIndex)||queryIndex<0||!Number.isInteger(top)||top<1||top>100||!Number.isInteger(batch)||batch<1||batch>10||!Number.isInteger(maxContext)||maxContext<500||maxContext>100000)throw Error('Invalid parameters');
  const [docs,articles,examples]=await Promise.all([read(path.join(cache,task+'-documents.jsonl')),read(path.join(cache,'long',task+'-long_documents.jsonl')),read(path.join(cache,task+'-examples.jsonl'))]);
  const e=examples[queryIndex];if(!e)throw Error('Query index not found');
  const idx=indexDocs(docs),parents=new Map(articles.map(p=>[stem(p.id),p]));
  const selected=rank(idx,queryTerms(e.query),e.excluded_ids||[],100).slice(0,top);
  const summary={queryIndex,query:e.query,provider,model:model||defaults.model,endpoint:url||defaults.url,top,batch,maxContext,requests:[],notes:['Exact JSON body reconstructed using the same functions and data as drex-context-audit.js. Authorization header is not included.','Cache SHA matching confirms the exact payload fingerprint used in the previous run.']};
  await fs.mkdir(out,{recursive:true});
  for(let i=0;i<selected.length;i+=batch){
    const part=selected.slice(i,i+batch);
    const passages=part.map(r=>({id:r.id,content:idx.byId.get(r.id).content}));
    const state=buildContextState(e.query,passages,parents,maxContext);
    const questions=Object.fromEntries(part.map((_,j)=>['p'+j,rankingQuestion('p'+j)]));
    const payload={model:model||defaults.model,state,questions};
    const body=JSON.stringify(payload);
    const fingerprint=sha(JSON.stringify({url:url||defaults.url,payload}));
    const cacheFile=path.join(cache,'drex-context-cache',fingerprint+'.json');
    let cached=false,response=null;
    try{response=JSON.parse(await fs.readFile(cacheFile,'utf8'));cached=true;}catch(err){if(err.code!=='ENOENT')throw err;}
    const name='request-'+String(summary.requests.length+1).padStart(2,'0')+'.json';
    await fs.writeFile(path.join(out,name),JSON.stringify(payload,null,2)+'\n');
    const candidates=state.candidates.map((c,j)=>{
      const source=c.sourceArticle,passage=c.passage;
      const siblings=state.candidates.filter(x=>x!==c&&stem(x.fragmentId)===stem(c.fragmentId)).length;
      return {reference:c.reference,id:c.fragmentId,bm25Rank:i+j+1,passageChars:passage.length,sourceChars:source?.length??0,sourceFound:source!==null,passagePresentInContext:source?.includes(passage)??false,sameParentOtherCandidates:siblings,passageSha256:sha(passage),sourceSha256:source===null?null:sha(source),cachedScore:response?.answers?.[c.reference]?.score??null};
    });
    summary.requests.push({file:name,bodyBytes:Buffer.byteLength(body),bodySha256:sha(body),cacheFingerprint:fingerprint,cacheHit:cached,questionKeys:Object.keys(questions),candidates,duplicateSourceCount:candidates.filter((c,j)=>candidates.findIndex(x=>x.sourceSha256&&x.sourceSha256===c.sourceSha256)!==j).length});
  }
  await fs.writeFile(path.join(out,'summary.json'),JSON.stringify(summary,null,2)+'\n');
  console.log(JSON.stringify(summary,null,2));
  return summary;
}
async function main(){const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},query:{type:'string',default:'8'},top:{type:'string',default:'20'},batch:{type:'string',default:'5'},'max-context':{type:'string',default:'12000'},provider:{type:'string',default:'deepinfra'},model:{type:'string'},url:{type:'string'},out:{type:'string',default:'drex-payload-audit'}}});await auditPayloads({task:v.task,cache:v.cache,queryIndex:Number(v.query),top:Number(v.top),batch:Number(v.batch),maxContext:Number(v['max-context']),provider:v.provider,model:v.model,url:v.url,out:v.out});}
if(process.argv[1]&&import.meta.url===new URL('file://'+path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
