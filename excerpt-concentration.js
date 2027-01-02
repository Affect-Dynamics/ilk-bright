import fs from 'node:fs/promises';
import {parseArgs} from 'node:util';
const read=async p=>(await fs.readFile(p,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
const tokens=s=>(String(s).toLowerCase().match(/[a-z0-9]+/g)||[]);
function rank(query,docs){
 const q=[...new Set(tokens(query))],n=docs.length;
 const rows=docs.map(d=>({id:d.id,parent:stem(d.id),tf:new Map(),length:0}));
 const df=new Map(),lens=[];
 for(let i=0;i<docs.length;i++){
  const ts=tokens(docs[i].content),r=rows[i];r.length=ts.length;lens.push(ts.length);
  for(const t of ts)r.tf.set(t,(r.tf.get(t)||0)+1);
  for(const t of q)if(r.tf.has(t))df.set(t,(df.get(t)||0)+1);
 }
 const avg=lens.reduce((a,b)=>a+b,0)/Math.max(1,n),k1=1.2,b=0.75;
 for(const r of rows){r.score=0;for(const t of q){
  const f=r.tf.get(t)||0;if(!f)continue;
  const idf=Math.log(1+(n-(df.get(t)||0)+0.5)/((df.get(t)||0)+0.5));
  r.score+=idf*f*(k1+1)/(f+k1*(1-b+b*r.length/Math.max(1,avg)));
 }}
 return rows.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
}
function aggregate(ranked,x,metric){
 const parents=new Map();
 for(let i=0;i<Math.min(x,ranked.length);i++){
  const e=ranked[i],p=parents.get(e.parent)||{id:e.parent,count:0,bestRank:i+1,rrf:0};
  p.count++;p.bestRank=Math.min(p.bestRank,i+1);p.rrf+=1/(i+1);parents.set(e.parent,p);
 }
 return [...parents.values()].sort((a,b)=>metric==='count'?b.count-a.count||a.bestRank-b.bestRank:metric==='best'?a.bestRank-b.bestRank:b.rrf-a.rrf||a.bestRank-b.bestRank);
}
const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},data:{type:'string',default:'data'},queries:{type:'string',default:'0-19'},'top-excerpts':{type:'string',default:'20,50,100,200'},'top-parents':{type:'string',default:'20'},out:{type:'string',default:'excerpt-concentration.json'}}});
const [docs,examples,parents]=await Promise.all([read(v.data+'/'+v.task+'-documents.jsonl'),read(v.data+'/'+v.task+'-examples.jsonl'),read(v.data+'/long/'+v.task+'-long_documents.jsonl')]);
const known=new Set(parents.map(d=>stem(d.id)));
const queryIndices=v.queries.split(',').flatMap(s=>{const m=/^(\d+)-(\d+)$/.exec(s.trim());return m?Array.from({length:+m[2]- +m[1]+1},(_,i)=>+m[1]+i):[+s]});
const xs=v['top-excerpts'].split(',').map(Number),topParents=Number(v['top-parents']);
const results=[];
for(const qi of queryIndices){
 const ex=examples[qi];if(!ex)throw Error('Unknown query '+qi);
 const gold=new Set((ex.gold_ids||[]).map(stem)), ranked=rank(ex.query,docs);
 const runs=[];
 for(const x of xs)for(const metric of ['count','best','rrf']){
  const ordered=aggregate(ranked,x,metric);
  const goldRank=ordered.findIndex(p=>gold.has(p.id));
  runs.push({topExcerpts:x,metric,goldRank:goldRank<0?null:goldRank+1,goldRecallAtParents:ordered.slice(0,topParents).some(p=>gold.has(p.id)),topParents:ordered.slice(0,topParents)});
 }
 results.push({queryIndex:qi,goldInParentCorpus:[...gold].filter(g=>known.has(g)).length,runs});
 console.log(JSON.stringify({queryIndex:qi,recall:runs.filter(r=>r.goldRecallAtParents).map(r=>r.metric+'@'+r.topExcerpts)}));
}
const summary=xs.flatMap(x=>['count','best','rrf'].map(metric=>({topExcerpts:x,metric,recallAtParents:results.filter(r=>r.runs.find(z=>z.topExcerpts===x&&z.metric===metric)?.goldRecallAtParents).length,queries:results.length})));
await fs.writeFile(v.out,JSON.stringify({task:v.task,ranking:'BM25 lexical excerpt baseline (not Drex)',topParents,summary,results},null,2)+'\n');
console.log(JSON.stringify(summary,null,2));
