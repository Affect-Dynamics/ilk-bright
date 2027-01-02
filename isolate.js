import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {TASKS,indexDocs,rank,queryTerms,metrics,makeJev,rerank,DEFAULT_MODEL,DEFAULT_MODEL_BASE,loadEnv,DEFAULT_EXCERPT,modelSettings,tokens} from './bright.js';
import {CAPABILITIES,discoverCapabilities,capabilityRank,facetRank,deterministicFacetRank,tunedFacetRank,filteredFacetRank,deterministicCapabilities,enhancedDocs,enhancedDocsDedup,codeTokens,codeTokensDedup,protectedMerge,discoverTechniques,deterministicTechniques,techniqueRank} from './capabilities.js';
export const ARMS=['bm25_100','bm25_200','lexical','lexical_rrf','lexical_rrf_2x','lexical_fused','capability','facets','tuned_facets','filtered_facets','adaptive_facets','both','allocation_90_10','lexical_coverage','lexical_rescue','techniques'];
export const PUBLISHED_ARMS=['bm25_100','bm25_200','lexical','capability','both','allocation_90_10'];
export const PROFILES={published:{arms:PUBLISHED_ARMS,batch:10,excerpt:1800,prompt:'original'},cheap:{arms:['lexical'],batch:16,excerpt:600,prompt:'short'},full:{arms:['lexical'],batch:16,excerpt:0,prompt:'original'},fullcov:{arms:['lexical_coverage'],batch:16,excerpt:0,prompt:'original'},rescue:{arms:['lexical_rescue'],batch:16,excerpt:0,prompt:'original'},aops:{arms:['lexical'],batch:16,excerpt:0,prompt:'method'}};
export const filterDocsByPrefix=(docs,prefixes)=>docs.filter(d=>prefixes.some(p=>String(d.id).startsWith(p)));
const PROB_ARMS=new Set(['capability','both','allocation_90_10','facets','tuned_facets','filtered_facets','adaptive_facets']);
let ACTIVE_ARMS=ARMS.slice();
export const getActiveArms=()=>ACTIVE_ARMS;
export function setActiveArms(list){if(!Array.isArray(list)||!list.length||new Set(list).size!==list.length||list.some(a=>!ARMS.includes(a)))throw Error('Invalid arms');ACTIVE_ARMS=list.slice();return ACTIVE_ARMS;}
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const ids=rs=>rs.map(r=>r.id);
const unique=rs=>[...new Map(rs.map(r=>[r.id,r])).values()];
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
export const familyOf=id=>String(id).replace(/\.[^./\\]+$/,'').replace(/_\d+$/,'');
export function diversifyRanking(ranked,{top=10,perFamily=1}={}){if(!(top>0))return ranked.slice();const head=[],tail=[],seen=new Map();for(const row of ranked){const f=familyOf(row.id),n=seen.get(f)||0;if(head.length<top&&n<perFamily){head.push(row);seen.set(f,n+1);}else tail.push(row);}return [...head,...tail];}
// Deterministic coverage+title channel: score = distinct query-term idf coverage
// of the content text + a weighted coverage of tokens from the document id
// (the "title"). No model calls, no tf, no length normalization.
export const COVERAGE_TITLE_WEIGHT=.5;
export const stemToken=t=>{if(t.length<=3||/^\d+$/.test(t))return t;if(/ies$/.test(t))return t.slice(0,-3)+'y';if(/sses$/.test(t))return t.slice(0,-2);if(/s$/.test(t)&&!/ss$/.test(t))return t.slice(0,-1);if(/ing$/.test(t)&&t.length>5)return t.slice(0,-3);if(/ed$/.test(t)&&t.length>4)return t.slice(0,-2);return t;};
const titleTokens=id=>tokens(String(id).replace(/\.[^./\\]+$/,'').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/([A-Za-z])(\d)/g,'$1 $2').replace(/(\d)([A-Za-z])/g,'$1 $2').replace(/[_/.\-%#()]+/g,' '));
export function buildCoverageIndex(docs){const postings=new Map(),titlePostings=new Map(),ids=new Array(docs.length);for(let i=0;i<docs.length;i++){const d=docs[i];ids[i]=String(d.id);const seen=new Set();for(const t of codeTokens(d.content))seen.add(stemToken(t));for(const t of seen){let p=postings.get(t);if(!p){p=[];postings.set(t,p);}p.push(i);}const titles=new Set();for(const t of titleTokens(d.id))titles.add(stemToken(t));for(const t of titles){let p=titlePostings.get(t);if(!p){p=[];titlePostings.set(t,p);}p.push(i);}}return {postings,titlePostings,ids,N:docs.length};}
const coverageIdf=(N,df)=>Math.log(1+(N-df+.5)/(df+.5));
const coverageMax=values=>{let m=0;for(const v of values)if(v>m)m=v;return m||1;};
export function coverageRank(cov,q,excluded=[],limit=100,titleWeight=COVERAGE_TITLE_WEIGHT){
 const skip=new Set(excluded.map(String));
 const terms=[...new Set(codeTokens(q).map(stemToken))];
 const content=new Map(),title=new Map();
 for(const t of terms){
  const p=cov.postings.get(t);if(p){const w=coverageIdf(cov.N,p.length);for(const d of p)content.set(d,(content.get(d)||0)+w);}
  const tp=cov.titlePostings.get(t);if(tp){const w=coverageIdf(cov.N,tp.length);for(const d of tp)title.set(d,(title.get(d)||0)+w);}
 }
 if(!content.size&&!title.size)return [];
 const maxC=coverageMax(content.values()),maxT=coverageMax(title.values());
 const scores=new Map();
 for(const [d,s] of content)scores.set(d,(scores.get(d)||0)+s/maxC);
 for(const [d,s] of title)scores.set(d,(scores.get(d)||0)+titleWeight*s/maxT);
 return [...scores].filter(([d])=>!skip.has(cov.ids[d])).sort((a,b)=>b[1]-a[1]||cmp(cov.ids[a[0]],cov.ids[b[0]])).slice(0,limit).map(([d,score])=>({id:cov.ids[d],score}));
}
const rrf=(channels,limit=100)=>{const scores=new Map(),rows=new Map();for(const channel of channels)channel.forEach((r,i)=>{rows.set(r.id,r);scores.set(r.id,(scores.get(r.id)||0)+1/(60+i+1));});return [...scores].sort((a,b)=>b[1]-a[1]||cmp(a[0],b[0])).slice(0,limit).map(([id,score])=>({...rows.get(id),score}));};
const weightedRrf=(channels,weights,limit=100)=>{const scores=new Map(),rows=new Map();channels.forEach((channel,j)=>channel.forEach((r,i)=>{rows.set(r.id,r);scores.set(r.id,(scores.get(r.id)||0)+weights[j]/(60+i+1));}));return [...scores].sort((a,b)=>b[1]-a[1]||cmp(a[0],b[0])).slice(0,limit).map(([id,score])=>({...rows.get(id),score}));};
export function allocate90_10(base,lexical,capability,extended,budget=200){
 const slots=Math.max(0,budget-base.length),capSlots=Math.round(slots*.1);
 const reserved=protectedMerge(base,[capability],capSlots);
 const filled=protectedMerge(reserved,[lexical],slots-capSlots);
 const backfilled=protectedMerge(filled,[lexical,capability,extended],Math.max(0,budget-filled.length));
 return {rows:backfilled,fallback:backfilled.length-filled.length,capabilitySeats:reserved.length-base.length,lexicalSeats:filled.length-reserved.length};
}
export function generatePools(idx,ex,q,excluded,probs,{baseSize=100,budget=200,offline=false,exDedup=null,coverage=null,coverageSize=100,techProbs=null}={}){
 const extended=rank(idx,queryTerms(q),excluded,budget),base=extended.slice(0,baseSize);
 const queryCode=new Map([...new Set(codeTokens(q))].map(t=>[t,1]));
 const lexical=rank(ex,queryCode,excluded,budget),lexicalDedup=exDedup?rank(exDedup,queryCode,excluded,budget):null;
 const cap=capabilityRank(ex,probs,excluded,budget),tech=techProbs?techniqueRank(ex,q,techProbs,excluded,budget):null;
 const facets=offline?deterministicFacetRank(ex,q,excluded,budget):facetRank(ex,q,probs,excluded,budget),tunedFacets=offline?tunedFacetRank(ex,q,excluded,budget):facets,filteredFacets=offline?filteredFacetRank(ex,q,excluded,budget):facets;
 const pools={bm25_100:base,bm25_200:extended},fallback={bm25_100:0,bm25_200:0};
 for(const [name,channels] of [['lexical',[lexical]],['lexical_dedup',[lexicalDedup??lexical]],['capability',[cap]],['techniques',[tech||[]]],['facets',[facets]],['tuned_facets',[tunedFacets]],['filtered_facets',[filteredFacets]],['both',[cap,lexical]]]){
  const raw=protectedMerge(base,channels,budget-baseSize);
  pools[name]=protectedMerge(raw,[extended],Math.max(0,budget-raw.length));fallback[name]=pools[name].length-raw.length;
 }
 for(const [name,fused] of [['lexical_rrf',rrf([base,lexical],budget)],['lexical_rrf_2x',weightedRrf([base,lexical],[1,2],budget)]]){
  const raw=protectedMerge(base,[fused],budget-baseSize);
  pools[name]=protectedMerge(raw,[extended],Math.max(0,budget-raw.length));fallback[name]=pools[name].length-raw.length;
 }
 pools.lexical_fused=pools.lexical;fallback.lexical_fused=fallback.lexical;
 pools.adaptive_facets=pools.facets;fallback.adaptive_facets=fallback.facets;
 const covRank=coverage?coverageRank(coverage,q,excluded,Math.max(coverageSize,budget)):null;
 pools.lexical_coverage=covRank?protectedMerge(pools.lexical,[covRank],coverageSize):pools.lexical;
 fallback.lexical_coverage=0;
 pools.lexical_rescue=pools.lexical;fallback.lexical_rescue=0;
 const allocation=allocate90_10(base,lexical,cap,extended,budget);
 pools.allocation_90_10=allocation.rows;fallback.allocation_90_10=allocation.fallback;
 return {pools,channels:{lexical,capability:cap,facets,tunedFacets,filteredFacets,coverage:covRank||[],techniques:tech||[]},fallback,allocation:{capabilitySeats:allocation.capabilitySeats,lexicalSeats:allocation.lexicalSeats}};
}
export function candidateStats(rows,gold,base){const g=new Set(gold.map(String)),hits=rows.filter(r=>g.has(r.id)),baseline=new Set(ids(base));return {size:rows.length,goldHits:hits.length,recall:g.size?hits.length/g.size:0,oracle:metrics(hits,gold).ndcg10,addedGold:hits.filter(r=>!baseline.has(r.id)).length,rescued:!base.some(r=>g.has(r.id))&&hits.length>0};}
export function uniqueContribution(channels,base,gold){const g=new Set(gold.map(String)),b=new Set(ids(base)),l=new Set(ids(channels.lexical)),c=new Set(ids(channels.capability));const only=(a,other)=>[...a].filter(id=>g.has(id)&&!b.has(id)&&!other.has(id));return {lexicalOnly:only(l,c),capabilityOnly:only(c,l),shared:[...l].filter(id=>g.has(id)&&!b.has(id)&&c.has(id)),lexicalRescue:!base.some(r=>g.has(r.id))&&[...l].some(id=>g.has(id))&&! [...c].some(id=>g.has(id)),capabilityRescue:!base.some(r=>g.has(r.id))&&[...c].some(id=>g.has(id))&&! [...l].some(id=>g.has(id))};}
const fusedRanking=(rows,judged,limit=100)=>{const det=new Map(rows.map((r,i)=>[r.id,i]));const jev=[...rows].sort((a,b)=>(judged.get(b.id)??-1)-(judged.get(a.id)??-1)||det.get(a.id)-det.get(b.id));const jr=new Map(jev.map((r,i)=>[r.id,i]));return rows.map(r=>({...r,jev:judged.has(r.id)?judged.get(r.id):-1,prior:det.get(r.id),fused:1/(60+det.get(r.id)+1)+1/(60+(jr.get(r.id)??rows.length)+1)})).sort((a,b)=>b.fused-a.fused||b.jev-a.jev||a.prior-b.prior).slice(0,limit);};
export function selectUnion(pools,arms,cap=200){const base=pools.bm25_100||[],union=unique(arms.flatMap(a=>pools[a])).sort((a,b)=>cmp(a.id,b.id));if(!cap||union.length<=cap)return union;const um=new Map(union.map(r=>[r.id,r])),score=new Map();for(const a of arms){const pool=pools[a]||[];pool.forEach((r,i)=>score.set(r.id,(score.get(r.id)||0)+1/(60+i+1)));}const baseIds=new Set(ids(base)),keep=[],seen=new Set();for(const r of base){if(keep.length>=cap)break;const u=um.get(r.id);if(u&&!seen.has(u.id)){seen.add(u.id);keep.push(u);}}const rest=union.filter(r=>!seen.has(r.id)&&!baseIds.has(r.id)).sort((x,y)=>(score.get(y.id)||0)-(score.get(x.id)||0)||cmp(x.id,y.id));for(const r of rest){if(keep.length>=cap)break;keep.push(r);}return keep;}
export const onlineRanking=(name,rows,judged,{diversify=false}={})=>{const ranked=name==='lexical_fused'?fusedRanking(rows,judged):rows.map((r,i)=>({...r,prior:i,jev:judged.has(r.id)?judged.get(r.id):-1})).sort((a,b)=>b.jev-a.jev||a.prior-b.prior||cmp(a.id,b.id)).slice(0,100);return diversify?diversifyRanking(ranked):ranked;};
export const offlineRanking=(name,pools,channels)=>{const rows=pools[name];return name==='lexical_rrf'||name==='lexical_fused'?rrf([pools.bm25_100,channels.lexical],100):name==='lexical_rrf_2x'?weightedRrf([pools.bm25_100,channels.lexical],[1,2],100):name==='lexical_coverage'?rrf([pools.bm25_100,channels.lexical,channels.coverage||[]],100):name==='facets'?rrf([pools.bm25_100,channels.facets],100):name==='tuned_facets'?rrf([pools.bm25_100,channels.tunedFacets],100):name==='filtered_facets'?rrf([pools.bm25_100,channels.filteredFacets],100):name==='adaptive_facets'?weightedRrf([pools.bm25_100,channels.facets],[2,1],100):rows.slice().sort((a,b)=>(b.score??0)-(a.score??0)||cmp(a.id,b.id)).slice(0,100);};
export const RESCUE_MAX_CHARS=400000;
export function chunkRescueRows(idx,rows,batch=16,maxChars=RESCUE_MAX_CHARS){const out=[];let cur=[],chars=0;for(const r of rows){const n=idx.byId.get(r.id)?.content?.length??0;if(cur.length&&(cur.length>=batch||chars+n>maxChars)){out.push(cur);cur=[];chars=0;}cur.push(r);chars+=n;}if(cur.length)out.push(cur);return out;}
export async function runQuery(idx,ex,e,jev,{probs,batch=10,offline=false,baseSize=100,budget=200,blind=false,exDedup=null,excerptMax=DEFAULT_EXCERPT,promptStyle='short',grade='noul',maxDocs=200,choiceStyle='ids',diversify=false,coverage=null,coverageSize=100,coverageThreshold=.5,rescueMaxChars=RESCUE_MAX_CHARS,techProbs=null,techDiscovery=false}={}){
 const start=performance.now(),log=[],q=e.query,excluded=e.excluded_ids||[];
 if(!probs&&!offline&&ACTIVE_ARMS.some(a=>PROB_ARMS.has(a)))probs=await discoverCapabilities(q,jev,log);
 if(!probs)probs=deterministicCapabilities(q);
 if(!CAPABILITIES.every(([id])=>Number.isFinite(probs[id])&&probs[id]>=0&&probs[id]<=1))throw Error('Incomplete capability probabilities');
 if(techDiscovery&&ACTIVE_ARMS.includes('techniques')&&!techProbs)techProbs=offline?deterministicTechniques(q):await discoverTechniques(q,jev,log);
 const {pools,channels,fallback,allocation}=generatePools(idx,ex,q,excluded,probs,{baseSize,budget,offline,exDedup,coverage,coverageSize,techProbs});
 const union=selectUnion(pools,ACTIVE_ARMS,maxDocs).sort((a,b)=>cmp(a.id,b.id));
 let judged=new Map();
 if(!offline){
  if(blind){const aliases=new Map(union.map((r,i)=>[r.id,'doc_'+String(i).padStart(6,'0')])),reverse=new Map([...aliases].map(([a,b])=>[b,a]));const view={byId:new Map(union.map(r=>[aliases.get(r.id),idx.byId.get(r.id)]))};const rr=await rerank(view,q,union.map(r=>({...r,id:aliases.get(r.id)})),jev,log,batch,excerptMax,promptStyle,grade,choiceStyle);judged=new Map(rr.map(r=>[reverse.get(r.id),r.jev]));}
  else{const rr=await rerank(idx,q,union,jev,log,batch,excerptMax,promptStyle,grade,choiceStyle);judged=new Map(rr.map(r=>[r.id,r.jev]));}
 }
 // Two-pass coverage rescue: only when the first pass (lexical pool) has low
 // confidence, judge coverage extras in their own requests and merge them.
 // Extras are chunked by count and character budget so a long-doc batch stays
 // inside the scorer context limit; first-pass judgments are never re-rolled.
 let rescueRows=[];
 if(!offline&&coverage&&ACTIVE_ARMS.includes('lexical_rescue')){
  const maxJ=judged.size?Math.max(...judged.values()):0;
  if(maxJ<coverageThreshold){
   const inUnion=new Set(union.map(r=>r.id));
   const extra=coverageRank(coverage,q,excluded,coverageSize).filter(r=>!judged.has(r.id)&&!inUnion.has(r.id));
   if(extra.length){
    const chunks=chunkRescueRows(idx,extra,batch,rescueMaxChars);
    if(blind){const aliases=new Map(extra.map((r,i)=>[r.id,'doc_'+String(i).padStart(6,'0')])),reverse=new Map([...aliases].map(([a,b])=>[b,a]));const view={byId:new Map(extra.map(r=>[aliases.get(r.id),idx.byId.get(r.id)]))};for(const chunk of chunks){const rr=await rerank(view,q,chunk.map(r=>({...r,id:aliases.get(r.id)})),jev,log,chunk.length,excerptMax,promptStyle,grade,choiceStyle);for(const r of rr)judged.set(reverse.get(r.id),r.jev);}}
    else{for(const chunk of chunks){const rr=await rerank(idx,q,chunk,jev,log,chunk.length,excerptMax,promptStyle,grade,choiceStyle);for(const r of rr)judged.set(r.id,r.jev);}}
    rescueRows=extra;
   }
  }
 }
 // Gold is accessed only after candidate selection and judgments are complete.
 const gold=e.gold_ids;const arms={};for(const name of ACTIVE_ARMS){const rows=name==='lexical_rescue'&&rescueRows.length?[...pools[name],...rescueRows]:pools[name];const stats=candidateStats(rows,gold,pools.bm25_100);const ranked=offline?offlineRanking(name,pools,channels):onlineRanking(name,rows,judged);const finalRanked=diversify?diversifyRanking(ranked):ranked;arms[name]={...stats,fallback:fallback[name],candidateIds:ids(rows),metrics:metrics(finalRanked,gold),rankedIds:ids(finalRanked)};}
 return {id:String(e.id),query:q,gold,probs,arms,allocation,channels:Object.fromEntries(Object.entries(channels).map(([k,v])=>[k,ids(v)])),unique:uniqueContribution(channels,pools.bm25_100,gold),unionSize:union.length+rescueRows.length,judgments:Object.fromEntries(judged),posts:log.length,questions:log.reduce((n,r)=>n+r.count,0),tokens:{input:log.reduce((n,r)=>n+(r.usage?.input_tokens||0),0),output:log.reduce((n,r)=>n+(r.usage?.output_tokens||0),0)},ms:performance.now()-start,audit:log};
}
export function summarize(rows){const arms={};for(const a of ACTIVE_ARMS){const r=rows.map(x=>x.arms[a]);arms[a]={meanCandidates:mean(r.map(x=>x.size)),recall:mean(r.map(x=>x.recall)),oracle:mean(r.map(x=>x.oracle)),addedGold:r.reduce((n,x)=>n+x.addedGold,0),rescued:r.filter(x=>x.rescued).length,empty:r.filter(x=>!x.goldHits).length,fallback:r.reduce((n,x)=>n+x.fallback,0),ndcg10:r[0].metrics?mean(r.map(x=>x.metrics.ndcg10)):null,recall100:r[0].metrics?mean(r.map(x=>x.metrics.recall100)):null,mrr100:r[0].metrics?mean(r.map(x=>x.metrics.mrr100)):null};}return {queries:rows.length,arms,unique:{lexicalOnly:rows.reduce((n,r)=>n+r.unique.lexicalOnly.length,0),capabilityOnly:rows.reduce((n,r)=>n+r.unique.capabilityOnly.length,0),shared:rows.reduce((n,r)=>n+r.unique.shared.length,0),lexicalRescue:rows.filter(r=>r.unique.lexicalRescue).length,capabilityRescue:rows.filter(r=>r.unique.capabilityRescue).length},posts:rows.reduce((n,r)=>n+r.posts,0),questions:rows.reduce((n,r)=>n+r.questions,0),inputTokens:rows.reduce((n,r)=>n+(r.tokens?.input||0),0),outputTokens:rows.reduce((n,r)=>n+(r.tokens?.output||0),0),meanMs:mean(rows.map(r=>r.ms)),meanUnion:mean(rows.map(r=>r.unionSize))};}
async function read(file){const s=await fs.readFile(file,'utf8');return s.trimStart().startsWith('[')?JSON.parse(s):s.trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);}
async function atomic(file,obj){await fs.writeFile(file+'.tmp',JSON.stringify(obj,null,2));await fs.rename(file+'.tmp',file);}
async function main(){loadEnv();const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},out:{type:'string',default:'isolation'},offset:{type:'string',default:'0'},limit:{type:'string'},batch:{type:'string'},excerpt:{type:'string'},arms:{type:'string'},profile:{type:'string',default:'published'},grade:{type:'string',default:'noul'},'max-docs':{type:'string',default:'200'},'choice-style':{type:'string',default:'ids'},'coverage-size':{type:'string',default:'100'},'coverage-threshold':{type:'string',default:'0.5'},'prompt-style':{type:'string'},'doc-prefixes':{type:'string'},replay:{type:'string',multiple:true},offline:{type:'boolean'},resume:{type:'boolean'},blind:{type:'boolean'},diversify:{type:'boolean'},audit:{type:'boolean'}},strict:true});
 if(!TASKS.includes(v.task))throw Error('Invalid task');const profile=v.profile||'published',prof=PROFILES[profile];if(!prof)throw Error('Invalid profile');if(!['noul','score','choice'].includes(v.grade))throw Error('Invalid grade');if(!['ids','articles'].includes(v['choice-style']))throw Error('Invalid choice-style');if(v['prompt-style']!==undefined&&!['original','short','method'].includes(v['prompt-style']))throw Error('Invalid prompt-style');const offset=Number(v.offset),limit=v.limit===undefined?Infinity:Number(v.limit),batch=Number(v.batch??prof.batch),excerpt=Number(v.excerpt??prof.excerpt),prompt=v['prompt-style']||prof.prompt,grade=v.grade,maxDocs=Number(v['max-docs']),choiceStyle=v['choice-style'],coverageSize=Number(v['coverage-size']),coverageThreshold=Number(v['coverage-threshold']);if(!Number.isInteger(offset)||offset<0||!(limit===Infinity||Number.isInteger(limit)&&limit>0)||!Number.isInteger(batch)||batch<1||batch>16||!Number.isInteger(excerpt)||excerpt<0||excerpt>100000||(excerpt>0&&excerpt<100)||!Number.isInteger(maxDocs)||maxDocs<1||maxDocs>400||!Number.isInteger(coverageSize)||coverageSize<0||coverageSize>300||!Number.isFinite(coverageThreshold)||coverageThreshold<0||coverageThreshold>2)throw Error('Invalid numeric options');setActiveArms(v.arms?v.arms.split(','):prof.arms);
 const docPrefixes=v['doc-prefixes']===undefined?null:v['doc-prefixes'].split(',').filter(Boolean);if(docPrefixes&&!docPrefixes.length)throw Error('Invalid doc-prefixes');const allDocs=await read(path.join(v.cache,v.task+'-documents.jsonl')),docs=docPrefixes?filterDocsByPrefix(allDocs,docPrefixes):allDocs,examples=await read(path.join(v.cache,v.task+'-examples.jsonl')),selected=examples.slice(offset,offset+limit);if(!selected.length)throw Error('No queries');const replay=new Map();for(const file of v.replay||[]){const report=JSON.parse(await fs.readFile(file,'utf8'));if(report.task!==v.task||report.documents!==docs.length)throw Error('Replay task/corpus size mismatch');for(const r of report.results){if(replay.has(String(r.id)))throw Error('Duplicate replay query '+r.id);replay.set(String(r.id),r);}}
 const config={task:v.task,corpusHash:digest(docs),queryHash:digest(selected),replayHash:digest([...replay].map(([id,r])=>[id,r.discovery])),batch,excerpt,profile,prompt,grade,maxDocs,choiceStyle,arms:getActiveArms(),offline:!!v.offline,blind:!!v.blind,model:modelSettings().model,base:modelSettings().base,audit:!!v.audit,...(v.diversify?{diversify:true}:{}),...((a=>a.includes('lexical_coverage')?{coverageSize}:a.includes('lexical_rescue')?{coverageSize,coverageThreshold}:{})(getActiveArms())),...(docPrefixes?{docPrefixes}:{}),version:'0.4.1'};
 for(const e of selected){const r=replay.get(String(e.id));if(r&&(r.query!==e.query||JSON.stringify(r.gold)!==JSON.stringify(e.gold_ids)))throw Error('Replay query mismatch '+e.id);}
 await fs.mkdir(v.out,{recursive:true});const file=path.join(v.out,v.task+'-isolation-report.json'),summaryFile=path.join(v.out,v.task+'-isolation-summary.json');let rows=[];if(v.resume){const saved=JSON.parse(await fs.readFile(file,'utf8'));if(digest(saved.config)!==digest(config))throw Error('Resume configuration mismatch');rows=saved.results;if(rows.length>selected.length||rows.some((r,i)=>r.id!==String(selected[i].id)))throw Error('Resume query mismatch');}else{try{await fs.access(file);throw Error('Output exists; use --resume or a new --out');}catch(e){if(e.code!=='ENOENT')throw e;}}
 const idx=indexDocs(docs),enhanced=indexDocs(v.blind?docs.map(d=>({...d,content:codeTokens(d.content).join(' ')})):enhancedDocs(docs)),enhancedDedup=indexDocs(v.blind?docs.map(d=>({...d,content:codeTokensDedup(d.content).join(' ')})):enhancedDocsDedup(docs));const cov=getActiveArms().some(a=>a==='lexical_coverage'||a==='lexical_rescue')?buildCoverageIndex(docs):null;
 const jev=makeJev({audit:v.audit});console.log('Indexed',docs.length,'documents; resuming',rows.length,'of',selected.length);
 for(const e of selected.slice(rows.length)){try{const r=await runQuery(idx,enhanced,e,jev,{probs:replay.get(String(e.id))?.discovery,batch,offline:!!v.offline,blind:!!v.blind,exDedup:enhancedDedup,excerptMax:excerpt,promptStyle:prompt,grade,maxDocs,choiceStyle,diversify:!!v.diversify,coverage:cov,coverageSize,coverageThreshold,techDiscovery:true});rows.push(r);await atomic(file,{config,results:rows});await atomic(summaryFile,{config,...summarize(rows)});console.log(JSON.stringify({id:r.id,posts:r.posts,union:r.unionSize,tokens:r.tokens.input+r.tokens.output,arms:Object.fromEntries(ACTIVE_ARMS.map(a=>[a,{recall:r.arms[a].recall,oracle:r.arms[a].oracle,ndcg10:r.arms[a].metrics?.ndcg10,fallback:r.arms[a].fallback}]))}));}catch(e2){throw Error('Query '+e.id+': '+e2.message);}}
 await atomic(summaryFile,{config,...summarize(rows)});console.log(summarize(rows));}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e.message);process.exitCode=1;});
