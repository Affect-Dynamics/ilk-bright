import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {indexDocs,rank,queryTerms,metrics} from './bright.js';
import {run as choice} from './drex-choice.js';
const read=async file=>(await fs.readFile(file,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
export async function run({task='economics',cache='data',offset=0,limit=5,top=20,maxContext=5000,provider='deepinfra',requestCap=5,out='drex-choice-benchmark.json'}={}){
  if(![offset,limit,top,maxContext,requestCap].every(Number.isInteger)||offset<0||limit<1||limit>100||top<2||top>52||maxContext<500||maxContext>20000||requestCap<0)throw Error('Invalid arguments');
  const [docs,examples]=await Promise.all([read(path.join(cache,task+'-documents.jsonl')),read(path.join(cache,task+'-examples.jsonl'))]);
  const idx=indexDocs(docs),rows=[];let requests=0;
  for(let i=offset;i<Math.min(offset+limit,examples.length);i++){
    const e=examples[i],base=rank(idx,queryTerms(e.query),e.excluded_ids||[],100);
    const file=path.join(cache,'drex-choice-runs',task+'-'+i+'-top'+top+'.json');
    const result=await choice({task,cache,queryIndex:i,top,maxContext,provider,out:file,requestCap:requests<requestCap?1:0});
    requests+=result.requests;
    const probabilities=result.answer?.probabilities;
    let reranked=null,chosen=null;
    if(probabilities){
      const p=base.slice(0,top).map((r,j)=>({...r,prior:j,probability:probabilities['p'+j]}));
      if(p.some(r=>typeof r.probability!=='number'||!Number.isFinite(r.probability)||r.probability<0))throw Error('Invalid probability distribution for query '+i);
      reranked=[...p.sort((a,b)=>b.probability-a.probability||a.prior-b.prior),...base.slice(top)];
      chosen=reranked[0]?.id??null;
    }
    const bm25=metrics(base,e.gold_ids),drex=reranked?metrics(reranked,e.gold_ids):null;
    const row={queryIndex:i,requests:result.requests,cacheHit:result.cacheHit,complete:!!reranked,bm25,drex,deltaNdcg10:drex?drex.ndcg10-bm25.ndcg10:null,choiceWinner:chosen,winnerGold:chosen?e.gold_ids.map(String).includes(chosen):null,query:e.query};
    rows.push(row);
    console.log(JSON.stringify({queryIndex:i,requests:row.requests,complete:row.complete,bm25Ndcg10:bm25.ndcg10,drexNdcg10:drex?.ndcg10??null,deltaNdcg10:row.deltaNdcg10,winnerGold:row.winnerGold}));
  }
  const complete=rows.filter(r=>r.complete),avg=(xs)=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
  const summary={task,offset,limit,top,requests,completed:complete.length,total:rows.length,meanBm25Ndcg10:avg(complete.map(r=>r.bm25.ndcg10)),meanDrexNdcg10:avg(complete.map(r=>r.drex.ndcg10)),meanDeltaNdcg10:avg(complete.map(r=>r.deltaNdcg10)),wins:complete.filter(r=>r.deltaNdcg10>1e-10).length,losses:complete.filter(r=>r.deltaNdcg10< -1e-10).length,ties:complete.filter(r=>Math.abs(r.deltaNdcg10)<=1e-10).length,winnerGoldRate:avg(complete.map(r=>Number(r.winnerGold))),rows};
  await fs.mkdir(path.dirname(out),{recursive:true});await fs.writeFile(out,JSON.stringify(summary,null,2)+'\n');
  console.log('\nSUMMARY '+JSON.stringify({...summary,rows:undefined},null,2));return summary;
}
async function main(){const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},offset:{type:'string',default:'0'},limit:{type:'string',default:'5'},top:{type:'string',default:'20'},'max-context':{type:'string',default:'5000'},provider:{type:'string',default:'deepinfra'},'request-cap':{type:'string',default:'5'},out:{type:'string',default:'drex-choice-benchmark.json'}}});await run({task:v.task,cache:v.cache,offset:Number(v.offset),limit:Number(v.limit),top:Number(v.top),maxContext:Number(v['max-context']),provider:v.provider,requestCap:Number(v['request-cap']),out:v.out});}
if(process.argv[1]&&import.meta.url===new URL('file://'+path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
