import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {bulk} from './bulk.js';

const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
const normalize=s=>String(s).normalize('NFKC').replace(/\s+/g,' ').trim();
export function alignFragments(shortDocs,longDocs,{sample=15}={}){
  const parents=new Map();
  for(const d of longDocs){
    const key=stem(d.id);
    if(!parents.has(key))parents.set(key,[]);
    parents.get(key).push(d);
  }
  const stats={shortDocuments:shortDocs.length,longDocuments:longDocs.length,stemCandidates:0,exactMatches:0,normalizedMatches:0,ambiguousParents:0,unmatched:0};
  const examples=[];
  for(const d of shortDocs){
    const candidates=parents.get(stem(d.id))||[];
    if(candidates.length)stats.stemCandidates++;
    if(candidates.length>1)stats.ambiguousParents++;
    const matches=[];
    for(const p of candidates){
      const exact=p.content.indexOf(d.content);
      if(exact>=0){matches.push({parentId:String(p.id),offset:exact,method:'exact'});continue;}
      const part=normalize(d.content),whole=normalize(p.content);
      if(part&&whole.includes(part))matches.push({parentId:String(p.id),offset:null,method:'normalized'});
    }
    if(matches.some(m=>m.method==='exact'))stats.exactMatches++;
    else if(matches.length)stats.normalizedMatches++;
    else stats.unmatched++;
    if(examples.length<sample&&(matches.length||candidates.length))
      examples.push({id:String(d.id),stem:stem(d.id),candidateParents:candidates.map(p=>String(p.id)),matches,excerpt:d.content.slice(0,200)});
  }
  return {stats,examples};
}
async function readJsonl(file){
  const s=await fs.readFile(file,'utf8');
  return s.split(/\r?\n/).filter(Boolean).map(JSON.parse);
}
async function main(){
  const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},out:{type:'string',default:'source-alignment.json'},sample:{type:'string',default:'15'},revision:{type:'string',default:'main'}}});
  if(!/^[a-z_]+$/.test(v.task))throw Error('Invalid task');
  const sample=Number(v.sample);
  if(!Number.isInteger(sample)||sample<1||sample>100)throw Error('Invalid sample');
  // BRIGHT supplies long_documents for article datasets. This is source material,
  // not live Wikipedia content. Do not use gold IDs for alignment.
  const longDir=path.join(v.cache,'long');
  await bulk(v.task,longDir,{revision:v.revision,configs:['long_documents']});
  const short=await readJsonl(path.join(v.cache,v.task+'-documents.jsonl'));
  const long=await readJsonl(path.join(longDir,v.task+'-long_documents.jsonl'));
  const report={task:v.task,revision:v.revision,method:'Source ID stem + exact/whitespace-normalized text alignment; no gold labels or model calls',...alignFragments(short,long,{sample})};
  await fs.writeFile(v.out,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report.stats,null,2));
  console.log('Wrote',v.out);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
