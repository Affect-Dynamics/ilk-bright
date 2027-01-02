import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';

const read=async p=>(await fs.readFile(p,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
const hash=s=>createHash('sha256').update(s).digest('hex');
const ndcg10=(ranked,gold)=>{const dcg=ranked.slice(0,10).reduce((sum,x,i)=>sum+(gold.has(stem(x.id))?1/Math.log2(i+2):0),0);const ideal=Array.from({length:Math.min(10,gold.size)},(_,i)=>1/Math.log2(i+2)).reduce((a,b)=>a+b,0);return ideal?dcg/ideal:null;};
async function atomicJson(file,value){await fs.mkdir(path.dirname(path.resolve(file)),{recursive:true});const tmp=file+'.tmp-'+process.pid;await fs.writeFile(tmp,JSON.stringify(value,null,2)+'\n');await fs.rename(tmp,file);}

const STOP=new Set('the and for with from that this which what when where would could should about into their there these those have has had were was are how why who whose does did not but can will its use using between among through given based such than more less most some each all any other been being over under also your you they them then only one two three find explain describe determine identify discuss evidence document relevant answer question'.split(' '));
const terms=s=>[...new Set((String(s).toLowerCase().match(/[a-z]{3,}/g)||[]).filter(t=>!STOP.has(t)))];
function synopsis(doc,max=1400){
 // Discovery-only representation: title/id, beginning of document, and structural headings.
 // Never used as evidence in the full-document stage.
 const lines=doc.content.split(/\r?\n/);
 const headings=lines.filter(l=>/^\s{0,3}(?:#{1,5}\s|(?:[1-9]\d?(?:\.\d+)*[.)]\s))[^\n]{5,130}$/.test(l)).slice(0,16);
 return ['ID: '+doc.id,'Opening: '+doc.content.slice(0,max),'Headings: '+headings.join(' | ')].join('\n');
}
async function request(payload,dir,canCall){
 const endpoint=process.env.DREX_ENDPOINT||'https://api.deepinfra.com/v1/systemone'; const local=['localhost','127.0.0.1'].includes(new URL(endpoint).hostname); const raw=JSON.stringify(payload),file=path.join(dir,'drex-rejection-cache',local?'local-q4':'deepinfra',hash(raw)+'.json');
 try{return {data:JSON.parse(await fs.readFile(file,'utf8')),calls:0,cached:true};}catch(e){if(e.code!=='ENOENT')throw e;}
 if(!canCall)return {pending:true,calls:0};
 if(!local&&!process.env.DEEPINFRA_TOKEN)throw Error('DEEPINFRA_TOKEN is required');
 const r=await fetch(endpoint,{method:'POST',headers:{...(local?{}:{Authorization:'Bearer '+process.env.DEEPINFRA_TOKEN}),'Content-Type':'application/json'},body:raw,signal:AbortSignal.timeout(180000)});
 const body=await r.text();
 if(!r.ok){
  const error=new Error('Drex HTTP '+r.status+': '+body.slice(0,1200));
  error.contextExceeded=r.status===400&&/over the [0-9,]+-token limit|context.length|context window|too many tokens/i.test(body);
  throw error;
 }
 const data=JSON.parse(body);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(data,null,2)+'\n');
 return {data,calls:1,cached:false};
}
function yesScore(answer){
 const p=answer?.probabilities;
 if(!p)throw Error('Missing Drex probabilities');
 const y=p.yes??p.Yes??p.YES;
 if(!Number.isFinite(y))throw Error('Missing yes probability: '+JSON.stringify(answer));
 return y;
}
function shortPayload(query,items){
 return {model:'nace-ai/drex-v2.0',state:{query,instructions:'For each independent candidate, decide whether its short document description could plausibly contain evidence useful for answering the query. YES includes uncertainty. NO only when clearly irrelevant. Do not compare candidates to one another.'},questions:Object.fromEntries(items.map((item,i)=>['q'+i,{type:'choice',instructions:'Could this document plausibly help answer the query?\n'+item.summary,criteria:{yes:'Yes, possibly relevant or uncertain',no:'No, clearly irrelevant'}}]))};
}
function fullPayload(query,items){
 return {model:'nace-ai/drex-v2.0',state:{query,instructions:'Rank original full documents by strength of evidence for this query. All candidate texts are complete, not chunks.'},questions:{best:{type:'choice',instructions:'Which complete document provides the strongest evidence?',criteria:Object.fromEntries(items.map((item,i)=>['d'+i,'Document ID: '+item.doc.id+'\n\n'+item.doc.content]))}}};
}
export async function run({task='economics',data='data',queries=Array.from({length:20},(_,i)=>i),shortBatch=12,negatives=6,margin=0.2,floor=12,fullGroup=5,requestCap=200,shortOnly=false,top=20,advance=2,out='drex-rejection.json'}={}){
 if(!Number.isInteger(advance)||advance<1||advance>=fullGroup)throw Error('--advance must be >=1 and less than --full-group');
 const [docs,examples]=await Promise.all([read(path.join(data,'long',task+'-long_documents.jsonl')),read(path.join(data,task+'-examples.jsonl'))]);
 const descriptions=docs.map(doc=>({doc,summary:synopsis(doc)}));
 const corpusIds=new Set(docs.map(d=>stem(d.id)));
 const rows=[];let calls=0;
 const endpoint=process.env.DREX_ENDPOINT||'https://api.deepinfra.com/v1/systemone';
 const local=['localhost','127.0.0.1'].includes(new URL(endpoint).hostname);
 const cap=local?Infinity:requestCap;
 const progress=out.replace(/\.json$/i,'')+'.progress.json';
 const startedAll=Date.now();
 const save=async(active=null)=>{const completed=rows.filter(r=>r.shortComplete&&r.ndcg10!==null);await atomicJson(progress,{task,queries,local,requestCap:local?null:requestCap,requests:calls,updatedAt:new Date().toISOString(),elapsedSeconds:Math.round((Date.now()-startedAll)/1000),completedQueries:completed.length,meanNdcg10:completed.length?completed.reduce((a,r)=>a+r.ndcg10,0)/completed.length:null,metric:'binary gold_ids nDCG@10, local diagnostic; not official BRIGHT score',rows,active});};

 for(const qi of queries){
  const ex=examples[qi];if(!ex)throw Error('Unknown query index '+qi);
  const queryTerms=terms(ex.query);
  const lexical=descriptions.map(item=>({...item,overlap:queryTerms.filter(t=>terms(item.summary).includes(t)).length}));
  lexical.sort((a,b)=>a.overlap-b.overlap||a.doc.id.localeCompare(b.doc.id));
  // Fixed query-specific negative controls, chosen without using gold labels.
  const controls=lexical.slice(0,negatives);
  const items=[...controls.map(item=>({...item,control:true})),...descriptions.map(item=>({...item,control:false}))];
  const scored=[];let pending=false;
  const gold=new Set((ex.gold_ids||[]).map(stem));
  const started=performance.now();
  console.log('[Drex] Query '+qi+' | '+docs.length+' docs | '+Math.ceil(items.length/shortBatch)+' batches');
  for(let start=0;start<items.length;start+=shortBatch){
   const batch=items.slice(start,start+shortBatch);
   const tick=performance.now();
   const r=await request(shortPayload(ex.query,batch),data,calls<cap);calls+=r.calls;
   if(r.pending){pending=true;break;}
   batch.forEach((item,i)=>scored.push({...item,score:yesScore(r.data.answers?.['q'+i])}));
   const done=Math.min(start+batch.length,items.length);
   const partial=scored.filter(x=>!x.control).sort((a,b)=>b.score-a.score||a.doc.id.localeCompare(b.doc.id));
   await save({queryIndex:qi,scored:partial.length,totalDocuments:docs.length,complete:false,ranked:partial.map((x,i)=>({id:x.doc.id,rank:i+1,score:x.score})),batchesDone:Math.ceil(done/shortBatch),totalBatches:Math.ceil(items.length/shortBatch)});
   const elapsed=(performance.now()-started)/1000;
   const duration=(performance.now()-tick)/1000;
   const rate=done/Math.max(elapsed,0.001);
   const eta=(items.length-done)/Math.max(rate,0.001);
   console.log('[Drex] '+done+'/'+items.length+
     ' | '+(100*done/items.length).toFixed(1)+'%'+
     ' | calls '+calls+'/'+(local?'unlimited':requestCap)+
     ' | '+(r.cached?'CACHE':'GPU')+
     ' | '+duration.toFixed(1)+'s'+
     ' | '+rate.toFixed(2)+' docs/s'+
     ' | ETA '+(eta/60).toFixed(1)+'m');
  }
  const controlScores=scored.filter(x=>x.control).map(x=>x.score);
  const row={queryIndex:qi,query:ex.query,shortScored:scored.filter(x=>!x.control).length,totalDocuments:docs.length,controls:scored.filter(x=>x.control).map(x=>({id:x.doc.id,score:x.score})),pending,fullGroups:[]};
  if(!controlScores.length){rows.push(row);break;}
  const negativeCeiling=Math.max(...controlScores);
  // Margin is deliberately subtracted to retain borderline documents.
  if(!(margin>=0&&margin<1))throw Error('margin must be between 0 (inclusive) and 1 (exclusive)');
  const cutoff=negativeCeiling*(1-margin);
  const candidates=scored.filter(x=>!x.control).sort((a,b)=>b.score-a.score||a.doc.id.localeCompare(b.doc.id));
  const retained=top>0?candidates.slice(0,top):candidates.filter(x=>x.score>=cutoff);
  const kept=new Set(retained.map(x=>x.doc.id));
  for(const item of candidates.slice(0,top>0?0:floor))if(!kept.has(item.doc.id)){retained.push(item);kept.add(item.doc.id);}
  retained.sort((a,b)=>b.score-a.score||a.doc.id.localeCompare(b.doc.id));
  row.shortComplete=!pending&&row.shortScored===docs.length;
  row.ndcg10=row.shortComplete?ndcg10(candidates.map(x=>({id:x.doc.id})),gold):null;
  row.recallAt20=row.shortComplete&&row.goldInCorpus?candidates.slice(0,20).filter(x=>gold.has(stem(x.doc.id))).length/row.goldInCorpus:null;
  row.negativeCeiling=negativeCeiling;row.cutoff=cutoff;row.selectionMode=top>0?'top-'+top:'rejection';row.retained=retained.length;
  row.goldInCorpus=[...gold].filter(id=>corpusIds.has(id)).length;
  row.goldRetained=retained.filter(x=>gold.has(stem(x.doc.id))).length;
  row.shortRanked=candidates.map((x,i)=>({id:x.doc.id,rank:i+1,yes:x.score,retained:kept.has(x.doc.id),gold:gold.has(stem(x.doc.id))}));
  if(pending||shortOnly){rows.push(row);await save();await atomicJson(out,{task,queries,requestCap:local?null:requestCap,requests:calls,rows,meanNdcg10:rows.filter(r=>r.ndcg10!==null).length?rows.filter(r=>r.ndcg10!==null).reduce((a,r)=>a+r.ndcg10,0)/rows.filter(r=>r.ndcg10!==null).length:null,note:'Binary gold_ids nDCG@10 diagnostic, not official BRIGHT score.'});if(pending)break;continue;}
  // Full-document groups never discard a surviving document. On context errors, split
  // the group and enqueue both halves. Each survivor is evaluated when budget permits.
  const queue=[];for(let i=0;i<retained.length;i+=fullGroup)queue.push(retained.slice(i,i+fullGroup));
  while(queue.length){
   const group=queue.shift();
   const rPayload=fullPayload(ex.query,group);
   let r;
   try{r=await request(rPayload,data,calls<cap);calls+=r.calls;}
   catch(e){
    if(!e.contextExceeded||group.length===1)throw e;
    calls++;const half=Math.ceil(group.length/2);
    queue.unshift(group.slice(half));queue.unshift(group.slice(0,half));
    row.fullGroups.push({ids:group.map(x=>x.doc.id),contextExceeded:true});
    continue;
   }
   if(r.pending){row.fullPending=queue.length+1;break;}
   const p=r.data.answers?.best?.probabilities;
   if(!p)throw Error('Missing full-document probabilities');
   row.fullGroups.push({ids:group.map(x=>x.doc.id),ranked:group.map((x,i)=>({id:x.doc.id,probability:p['d'+i],gold:gold.has(stem(x.doc.id))})).sort((a,b)=>b.probability-a.probability)});
  }
  // Tournament across complete-document group winners. Split on context errors;
  // no document is shortened. A single finalist wins without an extra request.
  let finalists=row.fullGroups.filter(g=>g.ranked?.length).flatMap(g=>g.ranked.slice(0,advance).map(r=>retained.find(x=>x.doc.id===r.id))).filter(Boolean);
  row.goldAdvanced=finalists.filter(x=>gold.has(stem(x.doc.id))).length;
  row.advanced=finalists.length;
  row.tournament=[];
  if(!row.fullPending){
   while(finalists.length>1){
    const finalRound=finalists.length<=fullGroup;
    const next=[];
    for(let i=0;i<finalists.length;i+=fullGroup){
     const group=finalists.slice(i,i+fullGroup);
     if(group.length===1){next.push(group[0]);continue;}
     const pendingGroups=[group],winners=[];
     while(pendingGroups.length){
      const subset=pendingGroups.shift();
      if(subset.length===1){winners.push(subset[0]);continue;}
      let r;
      try{r=await request(fullPayload(ex.query,subset),data,calls<cap);calls+=r.calls;}
      catch(e){
       if(!e.contextExceeded||subset.length===1)throw e;
       calls++;const mid=Math.ceil(subset.length/2);
       pendingGroups.unshift(subset.slice(mid));pendingGroups.unshift(subset.slice(0,mid));
       row.tournament.push({ids:subset.map(x=>x.doc.id),contextExceeded:true});
       continue;
      }
      if(r.pending){row.tournamentPending=true;break;}
      const p=r.data.answers?.best?.probabilities;
      if(!p)throw Error('Missing tournament probabilities');
      const ranked=subset.map((x,j)=>({id:x.doc.id,probability:p['d'+j]})).sort((a,b)=>b.probability-a.probability);
      row.tournament.push({ids:subset.map(x=>x.doc.id),ranked});
      winners.push(...ranked.slice(0,finalRound?1:Math.min(advance,ranked.length)).map(r=>subset.find(x=>x.doc.id===r.id)));
     }
     if(row.tournamentPending)break;
     next.push(...winners);
    }
    if(row.tournamentPending)break;
    if(next.length>=finalists.length){row.tournamentStalled=true;row.finalists=next.map(x=>x.doc.id);break;}
    finalists=next;
   }
   if(!row.tournamentPending&&!row.tournamentStalled&&finalists.length===1){row.winner=finalists[0].doc.id;row.winnerGold=gold.has(stem(row.winner));}
  }
  rows.push(row);
  await save();
  console.log(JSON.stringify({queryIndex:qi,negativeCeiling,cutoff,retained:row.retained,goldRetained:row.goldRetained,fullGroups:row.fullGroups.length,calls}));
  await fs.writeFile(out,JSON.stringify({task,queries,requestCap,requests:calls,rows,note:'Non-oracle query-relative negative calibration. Full documents are never truncated. Group probabilities are not globally comparable; this is a discovery/coverage diagnostic, not BRIGHT nDCG.'},null,2)+'\n');
  if(row.fullPending||row.tournamentPending||pending)break;
 }
 const report={task,queries,requestCap,requests:calls,rows,note:'Non-oracle query-relative negative calibration. Full documents are never truncated. Group probabilities are not globally comparable; this is a discovery/coverage diagnostic, not BRIGHT nDCG.'};
 report.meanNdcg10=rows.filter(r=>r.ndcg10!==null).length?rows.filter(r=>r.ndcg10!==null).reduce((a,r)=>a+r.ndcg10,0)/rows.filter(r=>r.ndcg10!==null).length:null;
 await atomicJson(out,report);await save();return report;
}
async function main(){
 const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},data:{type:'string',default:'data'},queries:{type:'string',default:'0-19'},'short-batch':{type:'string',default:'12'},negatives:{type:'string',default:'6'},margin:{type:'string',default:'0.02'},floor:{type:'string',default:'12'},'full-group':{type:'string',default:'5'},'request-cap':{type:'string',default:'200'},'short-only':{type:'boolean',default:false},top:{type:'string',default:'20'},advance:{type:'string',default:'2'},out:{type:'string',default:'drex-rejection.json'}}});
 await run({task:v.task,data:v.data,queries:v.queries.split(',').flatMap(part=>{const m=/^(\d+)-(\d+)$/.exec(part.trim());return m?Array.from({length:Number(m[2])-Number(m[1])+1},(_,i)=>Number(m[1])+i):[Number(part)];}),shortBatch:Number(v['short-batch']),negatives:Number(v.negatives),margin:Number(v.margin),floor:Number(v.floor),fullGroup:Number(v['full-group']),requestCap:Number(v['request-cap']),shortOnly:v['short-only'],top:Number(v.top),advance:Number(v.advance),out:v.out});
}
if(process.argv[1]&&import.meta.url===new URL('file://'+path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e);process.exitCode=1;});
