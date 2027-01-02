import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {TASKS,indexDocs,metrics,parseAnswers,rerankRequests,applyRerankGroup,loadEnv} from './bright.js';
import {CAPABILITIES,deterministicCapabilities,enhancedDocs,codeTokens} from './capabilities.js';
import {PROFILES,getActiveArms,setActiveArms,generatePools,candidateStats,uniqueContribution,onlineRanking,summarize,selectUnion} from './isolate.js';
import {BatchClient,batchSettings,chunkTasks} from './batch-client.mjs';
const ids=rs=>rs.map(r=>r.id),unique=rs=>[...new Map(rs.map(r=>[r.id,r])).values()],cmp=(a,b)=>a<b?-1:a>b?1:0;
const CAP_DEP=new Set(['capability','both','allocation_90_10']);
async function read(file){const s=await fs.readFile(file,'utf8');return s.trimStart().startsWith('[')?JSON.parse(s):s.trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);}
async function atomic(file,obj){await fs.writeFile(file+'.tmp',JSON.stringify(obj,null,2));await fs.rename(file+'.tmp',file);}
function chunkObj(o,n){const e=Object.entries(o),out=[];for(let i=0;i<e.length;i+=n)out.push(Object.fromEntries(e.slice(i,i+n)));return out;}
const capQuestions=()=>Object.fromEntries(CAPABILITIES.map(([id,terms])=>[id,{type:'noul',instructions:`Would knowledge of ${terms} materially help solve the query? Judge required or useful solution capabilities, not shared vocabulary. Evaluate independently.`}]));
async function main(){
 loadEnv();
 const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},out:{type:'string',default:'isolation-batch'},offset:{type:'string',default:'0'},limit:{type:'string'},arms:{type:'string'},profile:{type:'string',default:'published'},grade:{type:'string',default:'choice'},excerpt:{type:'string'},batch:{type:'string',default:'16'},'max-docs':{type:'string',default:'200'},'choice-style':{type:'string',default:'ids'},blind:{type:'boolean'},plan:{type:'boolean'},poll:{type:'string',default:'30'},model:{type:'string'},idem:{type:'string'}},strict:true});
 if(!TASKS.includes(v.task))throw Error('Invalid task');const profile=v.profile||'published',prof=PROFILES[profile];if(!prof)throw Error('Invalid profile');if(!['noul','score','choice'].includes(v.grade))throw Error('Invalid grade');if(!['ids','articles'].includes(v['choice-style']))throw Error('Invalid choice-style');
 const offset=Number(v.offset),limit=v.limit===undefined?Infinity:Number(v.limit),excerpt=Number(v.excerpt??prof.excerpt),batch=Number(v.batch),maxDocs=Number(v['max-docs']);
 if(!Number.isInteger(offset)||offset<0||!(limit===Infinity||Number.isInteger(limit)&&limit>0)||!Number.isInteger(excerpt)||excerpt<0||excerpt>100000||(excerpt>0&&excerpt<100)||!Number.isInteger(batch)||batch<1||batch>16||!Number.isInteger(maxDocs)||maxDocs<1||maxDocs>255)throw Error('Invalid numeric options');
 setActiveArms(v.arms?v.arms.split(','):prof.arms);const active=getActiveArms(),blind=!!v.blind,grade=v.grade,prompt=prof.prompt,choiceStyle=v['choice-style'];
 const docs=await read(path.join(v.cache,v.task+'-documents.jsonl')),examples=await read(path.join(v.cache,v.task+'-examples.jsonl')),selected=examples.slice(offset,offset+limit);if(!selected.length)throw Error('No queries');
 const idx=indexDocs(docs),enhanced=indexDocs(blind?docs.map(d=>({...d,content:codeTokens(d.content).join(' ')})):enhancedDocs(docs));
 const bs=batchSettings({model:v.model});const client=new BatchClient(bs);const pollMs=Number(v.poll)*1000;
 const capNeeded=active.some(a=>CAP_DEP.has(a)),probsByQ=new Map(),usageByQ=new Map(),countsByQ=new Map();
 const addUse=(qid,u,nq)=>{const u0=usageByQ.get(qid)||{input:0,output:0};u0.input+=u?.input_tokens||0;u0.output+=u?.output_tokens||0;usageByQ.set(qid,u0);const c=countsByQ.get(qid)||{posts:0,questions:0};c.posts+=1;c.questions+=nq;countsByQ.set(qid,c);};
 const capTasks=[];
 if(capNeeded){const chunks=chunkObj(capQuestions(),16);for(const e of selected){const qid=String(e.id);chunks.forEach((ch,ci)=>capTasks.push({custom_id:`cap|${qid}|${ci}`,state:{query:e.query},questions:ch}));}}
 if(capNeeded&&!v.plan){
  const res=await client.run(capTasks,{intervalMs:pollMs,idempotencyKey:v.idem?`${v.idem}-cap`:null});
  for(const t of capTasks){const item=res.byId.get(t.custom_id);if(!item||item.status!=='succeeded')throw Error(`Capability task ${t.custom_id} failed: ${JSON.stringify(item?.error||item?.status)}`);const qid=t.custom_id.split('|')[1],p=probsByQ.get(qid)||{};Object.assign(p,parseAnswers(t.questions,item.answers||{}));probsByQ.set(qid,p);addUse(qid,item.usage,Object.keys(t.questions).length);}
 }
 const ctxs=[],rerankTasks=[];
 for(const e of selected){
  const qid=String(e.id),probs=probsByQ.get(qid)||deterministicCapabilities(e.query);
  if(capNeeded&&!v.plan&&!CAPABILITIES.every(([id])=>Number.isFinite(probs[id])))throw Error('Incomplete capability probabilities for '+qid);
  probsByQ.set(qid,probs);
  const {pools,channels,fallback,allocation}=generatePools(idx,enhanced,e.query,e.excluded_ids||[],probs,{offline:true});
  const union=selectUnion(pools,active,maxDocs).sort((a,b)=>cmp(a.id,b.id));
  let rowsU=union,view=idx,reverse=null;
  if(blind){const aliases=new Map(union.map((r,i)=>[r.id,'doc_'+String(i).padStart(6,'0')]));reverse=new Map([...aliases].map(([a,b])=>[b,a]));view={byId:new Map(union.map(r=>[aliases.get(r.id),idx.byId.get(r.id)]))};rowsU=union.map(r=>({...r,id:aliases.get(r.id)}));}
  const groups=rerankRequests(view,e.query,rowsU,{batch,excerptMax:excerpt,promptStyle:prompt,grade,choiceStyle});
  const taskIds=groups.map((g,gi)=>{const cid=`r|${qid}|${gi}`;rerankTasks.push({custom_id:cid,state:g.state,questions:g.questions});return cid;});
  ctxs.push({e,qid,probs,pools,channels,fallback,allocation,union,groups,taskIds,reverse});
 }
 if(v.plan){const chunks=chunkTasks(rerankTasks);console.log(JSON.stringify({plan:true,task:v.task,queries:selected.length,arms:active,grade,blind,excerpt,capabilityTasks:capTasks.length,rerankTasks:rerankTasks.length,totalTasks:capTasks.length+rerankTasks.length,rerankBatches:chunks.length,rerankBatchSizes:chunks.map(c=>c.length),bytes:rerankTasks.reduce((n,t)=>n+Buffer.byteLength(JSON.stringify(t),'utf8'),0),model:bs.model,base:bs.base},null,2));return;}
 const res=await client.run(rerankTasks,{intervalMs:pollMs,idempotencyKey:v.idem?`${v.idem}-rerank`:null}),results=[];
 for(const c of ctxs){
  const {e,qid,probs,pools,channels,fallback,allocation,union,groups,taskIds,reverse}=c,judged=new Map();
  groups.forEach((g,gi)=>{const item=res.byId.get(taskIds[gi]);if(!item||item.status!=='succeeded')throw Error(`Rerank task ${taskIds[gi]} failed: ${JSON.stringify(item?.error||item?.status)}`);const scores=parseAnswers(g.questions,item.answers||{});for(const r of applyRerankGroup(g,scores))judged.set(blind?reverse.get(r.id):r.id,r.jev);addUse(qid,item.usage,Object.keys(g.questions).length);});
  const gold=e.gold_ids,arms={};for(const name of active){const rows=pools[name],stats=candidateStats(rows,gold,pools.bm25_100),ranked=onlineRanking(name,rows,judged);arms[name]={...stats,fallback:fallback[name],candidateIds:ids(rows),metrics:metrics(ranked,gold),rankedIds:ids(ranked)};}
  const counts=countsByQ.get(qid)||{posts:0,questions:0},usage=usageByQ.get(qid)||{input:0,output:0};
  results.push({id:qid,query:e.query,gold,probs,arms,allocation,channels:Object.fromEntries(Object.entries(channels).map(([k,v])=>[k,ids(v)])),unique:uniqueContribution(channels,pools.bm25_100,gold),unionSize:union.length,judgments:Object.fromEntries(judged),posts:counts.posts,questions:counts.questions,tokens:{input:usage.input,output:usage.output},ms:0,audit:[]});
 }
 const config={task:v.task,mode:'batch',blind,grade,excerpt,profile,prompt,choiceStyle,arms:active,batch,maxDocs,model:bs.model,base:bs.base,queries:selected.length};
 await fs.mkdir(v.out,{recursive:true});await atomic(path.join(v.out,`${v.task}-isolation-report.json`),{config,results});const sum=summarize(results);await atomic(path.join(v.out,`${v.task}-isolation-summary.json`),{config,...sum});console.log(JSON.stringify(sum,null,2));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
