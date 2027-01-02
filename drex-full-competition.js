import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';

const read=async file=>(await fs.readFile(file,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
const words=s=>[...new Set((s.toLowerCase().match(/[a-z]{3,}/g)||[]).filter(w=>!STOP.has(w)))];
const STOP=new Set('the and for with from that this which what when where would could should about into their there these those have has had were was are how why who whose does did not but can will its use using between among through given based such than more less most some each all any other been being over under also your you they them then only one two three find explain describe determine identify discuss evidence document relevant answer question'.split(' '));
const hash=s=>createHash('sha256').update(s).digest('hex');
function shuffle(a,seed){let x=seed>>>0;const next=()=>{x^=x<<13;x^=x>>>17;x^=x<<5;return (x>>>0)/4294967296;};for(let i=a.length-1;i>0;i--){const j=Math.floor(next()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;}
async function drex(payload,dir,allowed){
 const serialized=JSON.stringify(payload),file=path.join(dir,'drex-full-competition-cache',hash(serialized)+'.json');
 try{return {response:JSON.parse(await fs.readFile(file,'utf8')),calls:0,cached:true};}catch(e){if(e.code!=='ENOENT')throw e;}
 if(!allowed)return {pending:true,calls:0};
 if(!process.env.DEEPINFRA_TOKEN)throw Error('DEEPINFRA_TOKEN required');
 const res=await fetch('https://api.deepinfra.com/v1/systemone',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.DEEPINFRA_TOKEN},body:serialized,signal:AbortSignal.timeout(180000)});
 const body=await res.text();
 if(!res.ok){const err=new Error('Drex HTTP '+res.status+' (payload bytes '+Buffer.byteLength(serialized)+'): '+body.slice(0,1200));err.status=res.status;err.contextExceeded=res.status===400&&/over the [\\d,]+-token limit|context.length|context window|too many tokens/i.test(body);throw err;}
 const response=JSON.parse(body);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(response,null,2)+'\n');
 return {response,calls:1,cached:false};
}
export async function run({task='economics',data='data',queries=[1,2,3],documents=10,requestCap=3,seed=42,out='drex-full-competition.json'}={}){
 const [parents,examples,passages]=await Promise.all([read(path.join(data,'long',task+'-long_documents.jsonl')),read(path.join(data,task+'-examples.jsonl')),read(path.join(data,task+'-documents.jsonl'))]);
 const parentById=new Map(parents.map(d=>[stem(d.id),d]));
 const passageById=new Map(passages.map(p=>[p.id,p]));
 const results=[];let calls=0;
 for(const qi of queries){
  const example=examples[qi];if(!example)throw Error('Query index not found: '+qi);
  const terms=words(example.query);
  // Query-aware candidate discovery using complete document text. No gold labels, passage chunking or BM25.
  // DF-weighted term presence makes similarly themed documents compete rather than random unrelated negatives.
  const documentTerms=parents.map(p=>new Set(words(p.content)));
  const df=new Map(terms.map(t=>[t,documentTerms.reduce((n,ts)=>n+Number(ts.has(t)),0)]));
  const scored=parents.map((p,i)=>({doc:p,score:terms.reduce((n,t)=>n+(documentTerms[i].has(t)?Math.log(1+(parents.length+1)/(1+df.get(t))):0),0)}));
  scored.sort((a,b)=>b.score-a.score||a.doc.id.localeCompare(b.doc.id));
  let selected=shuffle(scored.slice(0,documents),seed+qi*7919);
  const goldParentIds=new Set((example.gold_ids||[]).map(stem));
  const removed=[],attempts=[];
  let payload,response;
  while(selected.length){
   const candidates=Object.fromEntries(selected.map((item,i)=>['d'+i,'Document ID: '+item.doc.id+'\\n\\n'+item.doc.content]));
   payload={model:'nace-ai/drex-v2.0',state:{query:example.query,instructions:'Compare complete original documents. Choose the one containing the strongest evidence to resolve the query. Judge evidence, not just shared words.'},questions:{best:{type:'choice',instructions:'Which document is the strongest evidence source for the query?',criteria:candidates}}};
   const bytes=Buffer.byteLength(JSON.stringify(payload));
   if(calls>=requestCap){response={pending:true};break;}
   try{response=await drex(payload,data,true);calls+=response.calls;attempts.push({documents:selected.length,requestBytes:bytes,status:'success'});break;}
   catch(err){
    calls++;attempts.push({documents:selected.length,requestBytes:bytes,status:err.status||'error',contextExceeded:!!err.contextExceeded});
    if(!err.contextExceeded||selected.length===1)throw err;
    // Drop the lowest discovery-ranked whole document, not the last shuffled position.
    const weakest=selected.reduce((idx,item,i)=>item.score<selected[idx].score?i:idx,0);
    const [drop]=selected.splice(weakest,1);
    removed.push({id:drop.doc.id,characters:drop.doc.content.length,discoveryScore:drop.score});
    console.warn('Drex context exceeded. Dropped whole document '+drop.doc.id+'; retrying with '+selected.length+' documents.');
   }
  }
  const row={queryIndex:qi,query:example.query,requestBytes:Buffer.byteLength(JSON.stringify(payload)),candidateCount:selected.length,goldParentsInCorpus:[...goldParentIds].filter(id=>parentById.has(id)).length,goldParentsInCandidates:selected.filter(s=>goldParentIds.has(stem(s.doc.id))).length,oracle:false,cacheHit:response.cached||false,attempts,removedForContext:removed,documents:selected.map((s,i)=>({id:s.doc.id,reference:'d'+i,characters:s.doc.content.length,discoveryScore:s.score,goldParent:goldParentIds.has(stem(s.doc.id))}))};
  if(response.pending)row.pending=true;
  else{
   const answer=response.response.answers?.best;
   if(!answer?.probabilities)throw Error('Missing choice probabilities for query '+qi);
   row.choice=answer.choice;
   row.ranked=row.documents.map(d=>({...d,probability:answer.probabilities[d.reference]})).sort((a,b)=>b.probability-a.probability);
   if(row.ranked.some(d=>!Number.isFinite(d.probability)))throw Error('Invalid Drex probability');
   row.bestGoldRank=row.ranked.findIndex(d=>d.goldParent)+1;
   row.goldAt1=Number(row.bestGoldRank===1);
   row.goldAt5=Number(row.bestGoldRank>0&&row.bestGoldRank<=5);
   // Diagnostic projection only: all passage IDs of each parent inherit its document rank.
   // This is NOT passage retrieval and NOT official BRIGHT nDCG.
   const rankedPassages=row.ranked.flatMap(d=>passages.filter(p=>stem(p.id)===stem(d.id)).map(p=>p.id));
   row.projectedGoldPassageRecallAt10=example.gold_ids.filter(id=>rankedPassages.slice(0,10).includes(id)).length/Math.max(1,example.gold_ids.length);
  }
  results.push(row);console.log(JSON.stringify({queryIndex:qi,candidates:row.candidateCount,goldCandidates:row.goldParentsInCandidates,bestGoldRank:row.bestGoldRank??null,requestBytes:row.requestBytes,calls}));
 }
 const finished=results.filter(r=>r.ranked),report={task,queries,documents,seed,requestCap,requests:calls,summary:{completed:finished.length,goldParentCandidateRecall:results.reduce((n,r)=>n+Number(r.goldParentsInCandidates>0),0)+'/'+results.length,goldParentAt1:finished.reduce((n,r)=>n+r.goldAt1,0)+'/'+finished.length},rows:results,note:'Non-oracle, query-aware full-document candidate discovery; complete documents sent together. Gold labels used only after selection for evaluation. Passage projection is diagnostic, not official BRIGHT nDCG.'};
 await fs.writeFile(out,JSON.stringify(report,null,2)+'\n');return report;
}
async function main(){
 const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},data:{type:'string',default:'data'},queries:{type:'string',default:'1,2,3'},documents:{type:'string',default:'10'},'request-cap':{type:'string',default:'3'},seed:{type:'string',default:'42'},out:{type:'string',default:'drex-full-competition.json'}}});
 await run({task:v.task,data:v.data,queries:v.queries.split(',').map(Number),documents:Number(v.documents),requestCap:Number(v['request-cap']),seed:Number(v.seed),out:v.out});
}
if(import.meta.url===new URL('file://'+path.resolve(process.argv[1]||'')).href)main().catch(e=>{console.error(e);process.exitCode=1;});
