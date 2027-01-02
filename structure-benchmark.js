import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {TASKS,indexDocs,rank,queryTerms,metrics,tokens} from './bright.js';

const FIELDS = {
  heading: [ /^ {0,3}#{1,6}\s+(.+)$/gm, /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi ],
  bold: [ /\*\*([^*\n]+)\*\*/g, /__([^_\n]+)__/g, /<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi ],
  link: [ /\[([^\]\n]+)\]\([^\n)]+\)/g, /<a\b[^>]*>([\s\S]*?)<\/a>/gi ]
};
export function fields(text) {
  const out={heading:[],bold:[],link:[]};
  for(const [key,patterns] of Object.entries(FIELDS)) for(const pattern of patterns)
    for(const match of text.matchAll(pattern)) out[key].push(...tokens(match[1].replace(/<[^>]+>/g,' ')));
  return out;
}
export function structureIndex(docs) {
  const base=indexDocs(docs),fieldPostings={};
  for(const name of Object.keys(FIELDS)) fieldPostings[name]=new Map();
  for(const doc of docs) {
    const id=String(doc.id), parsed=fields(doc.content);
    for(const [name,terms] of Object.entries(parsed)) {
      const freq=new Map();
      for(const t of terms) freq.set(t,(freq.get(t)||0)+1);
      for(const [t,count] of freq) {
        if(!fieldPostings[name].has(t))fieldPostings[name].set(t,[]);
        fieldPostings[name].get(t).push([id,count]);
      }
    }
  }
  return {base,fieldPostings};
}
export function structureRank(idx,terms,excluded=[],limit=100,weights={heading:2,bold:1,link:0.5}) {
  const {base,fieldPostings}=idx,skip=new Set(excluded.map(String)),scores=new Map();
  // Original BM25 scores are retained as the control signal.
  for(const r of rank(base,terms,excluded,base.N))scores.set(r.id,r.score);
  for(const [field,weight] of Object.entries(weights)) {
    if(!weight)continue;
    if(!fieldPostings[field])throw Error('Unknown field '+field);
    for(const [term,queryWeight] of terms) {
      const postings=fieldPostings[field].get(term);
      if(!postings)continue;
      const idf=Math.log(1+(base.N-postings.length+.5)/(postings.length+.5));
      for(const [id,count] of postings) if(!skip.has(id))
        scores.set(id,(scores.get(id)||0)+weight*queryWeight*idf*(count*2.2/(count+1.2)));
    }
  }
  return [...scores].sort((a,b)=>b[1]-a[1]||(a[0]<b[0]?-1:a[0]>b[0]?1:0))
    .slice(0,limit).map(([id,score])=>({id,score}));
}
async function load(file) {
  const text=await fs.readFile(file,'utf8');
  return text.split(/\r?\n/).filter(Boolean).map(JSON.parse);
}
const mean=(rows,key)=>rows.reduce((sum,r)=>sum+r[key],0)/(rows.length||1);
export async function evaluate(docs,examples,weights) {
  const idx=structureIndex(docs),rows=[];
  for(const e of examples) {
    const terms=queryTerms(e.query),excluded=e.excluded_ids||[];
    const control=rank(idx.base,terms,excluded,100);
    const challenger=structureRank(idx,terms,excluded,100,weights);
    rows.push({id:String(e.id),baseline:metrics(control,e.gold_ids),structure:metrics(challenger,e.gold_ids)});
  }
  return {queries:rows.length,documents:docs.length,weights,
    baseline:Object.fromEntries(['ndcg10','recall100','mrr100'].map(k=>[k,mean(rows.map(r=>r.baseline),k)])),
    structure:Object.fromEntries(['ndcg10','recall100','mrr100'].map(k=>[k,mean(rows.map(r=>r.structure),k)])),
    rows};
}
async function main() {
  const {values:v}=parseArgs({options:{cache:{type:'string',default:'data'},out:{type:'string',default:'structure-benchmark.json'},tasks:{type:'string'},limit:{type:'string'},heading:{type:'string',default:'2'},bold:{type:'string',default:'1'},link:{type:'string',default:'0.5'}}});
  const tasks=v.tasks?v.tasks.split(','):TASKS;
  if(!tasks.length||tasks.some(t=>!TASKS.includes(t)))throw Error('Invalid task list');
  const weights=Object.fromEntries(['heading','bold','link'].map(k=>[k,Number(v[k])]));
  if(Object.values(weights).some(w=>!Number.isFinite(w)||w<0))throw Error('Weights must be finite and nonnegative');
  const limit=v.limit===undefined?Infinity:Number(v.limit);
  if(limit!==Infinity&&(!Number.isInteger(limit)||limit<1))throw Error('Invalid limit');
  const report={schemaVersion:1,methodology:'Offline BM25 vs additive structure-field boosts; same queries, exclusions and gold labels; no inference.',weights,datasets:{}};
  for(const task of tasks) {
    const docs=await load(path.join(v.cache,task+'-documents.jsonl'));
    const examples=(await load(path.join(v.cache,task+'-examples.jsonl'))).slice(0,limit);
    const result=await evaluate(docs,examples,weights);
    report.datasets[task]={queries:result.queries,documents:result.documents,baseline:result.baseline,structure:result.structure};
    await fs.writeFile(v.out,JSON.stringify(report,null,2)+'\n');
    console.log(task,JSON.stringify(report.datasets[task]));
  }
  console.log('Wrote',v.out);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)
  main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
