import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {indexDocs,rank,queryTerms,metrics} from './bright.js';

const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
const clean=s=>String(s).normalize('NFKC').replace(/\s+/g,' ').trim();
const sectionPattern=/^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/gm;
export function headings(text){
  return [...text.matchAll(sectionPattern)].map(m=>({offset:m.index,level:m[1].length,label:m[2].replace(/\s*\[\s*\[\s*edit\s*\]?\s*\]?\s*$/i,'').trim()})).filter(h=>h.label.length>2&&h.label.length<180);
}
export function reconstruct(short,long,{neighborChars=240}={}){
  const parents=new Map(long.map(d=>[stem(d.id),d]));
  const grouped=new Map(),matches=new Map();
  const deferred=[];
  const stats={documents:short.length,exact:0,normalized:0,unmatched:0,repeated:0,withHeading:0,withNeighbor:0};
  for(const d of short){
    const p=parents.get(stem(d.id));if(!p){stats.unmatched++;continue;}
    let at=p.content.indexOf(d.content),method='exact';
    if(at>=0){
      if(p.content.indexOf(d.content,at+1)>=0){stats.repeated++;deferred.push({d,p});continue;}
      stats.exact++;
    }else{
      method='normalized';
      const normalized=clean(d.content),source=clean(p.content);
      if(!normalized||source.indexOf(normalized)<0||source.indexOf(normalized)!==source.lastIndexOf(normalized)){stats.unmatched++;continue;}
      // Normalized alignment establishes parent membership, not reliable offsets.
      stats.normalized++;
      continue;
    }
    const item={id:String(d.id),start:at,end:at+d.content.length,content:d.content,method};
    if(!grouped.has(p.id))grouped.set(p.id,[]);
    grouped.get(p.id).push(item);matches.set(item.id,{item,parent:p});
  }

  // Repeated text is positioned only when source sequence and known anchors
  // leave exactly one occurrence. Ambiguous fragments remain untouched.
  const suffix=id=>{const m=String(id).match(/_(\\d+)\\.txt$/i);return m?Number(m[1]):null;};
  for(const {d,p} of deferred){
    const seq=suffix(d.id),items=grouped.get(p.id)||[];
    if(seq===null){stats.unmatched++;continue;}
    const before=items.filter(x=>suffix(x.id)!==null&&suffix(x.id)<seq).sort((a,b)=>suffix(b.id)-suffix(a.id))[0];
    const after=items.filter(x=>suffix(x.id)!==null&&suffix(x.id)>seq).sort((a,b)=>suffix(a.id)-suffix(b.id))[0];
    if(!before&&!after){stats.unmatched++;continue;}
    const options=[];let pos=-1;
    while((pos=p.content.indexOf(d.content,pos+1))>=0)
      if((!before||pos>=before.start)&&(!after||pos<=after.start))options.push(pos);
    if(options.length!==1){stats.unmatched++;continue;}
    const item={id:String(d.id),start:options[0],end:options[0]+d.content.length,content:d.content,method:'sequence-anchored'};
    items.push(item);grouped.set(p.id,items);stats.exact++;
  }
  const section=new Map(),context=new Map(),audit=[];
  for(const [parentId,items] of grouped){
    items.sort((a,b)=>a.start-b.start||a.id.localeCompare(b.id));
    const p=parents.get(stem(parentId)),hs=headings(p.content);
    for(let i=0;i<items.length;i++){
      const d=items[i];
      const before=hs.filter(h=>h.offset<=d.start);
      const trail=[];for(const h of before){while(trail.length&&trail.at(-1).level>=h.level)trail.pop();trail.push(h);}
      const labels=trail.map(h=>h.label).filter(label=>!d.content.includes(label));
      const heading=labels.join(' > ');
      if(heading){section.set(d.id,heading);stats.withHeading++;}
      const neighbors=[items[i-1],items[i+1]].filter(Boolean).filter(n=>Math.abs(n.start-d.start)<25000);
      const neighborText=neighbors.map(n=>n.content.slice(0,neighborChars)).join(' ');
      if(neighborText){context.set(d.id,neighborText);stats.withNeighbor++;}
      if(audit.length<15)audit.push({id:d.id,parentId,offset:d.start,heading,neighborIds:neighbors.map(n=>n.id)});
    }
  }
  return {section,context,stats,audit};
}
const mean=(rows,key)=>rows.reduce((n,r)=>n+r[key],0)/(rows.length||1);
export function evaluate(short,long,queries,{limit=Infinity,neighborChars=240}={}){
  const reconstruction=reconstruct(short,long,{neighborChars});
  const arms={
    baseline:short,
    section:short.map(d=>({...d,content:d.content+' '+(reconstruction.section.get(String(d.id))||'')})),
    context:short.map(d=>({...d,content:d.content+' '+(reconstruction.section.get(String(d.id))||'')+' '+(reconstruction.context.get(String(d.id))||'')}))
  };
  const indexes=Object.fromEntries(Object.entries(arms).map(([k,v])=>[k,indexDocs(v)]));
  const rows=[];
  for(const e of queries.slice(0,limit)){
    const result={id:String(e.id),metrics:{}};
    for(const [name,idx] of Object.entries(indexes))result.metrics[name]=metrics(rank(idx,queryTerms(e.query),e.excluded_ids||[],100),e.gold_ids);
    rows.push(result);
  }
  return {queries:rows.length,documents:short.length,alignment:reconstruction.stats,audit:reconstruction.audit,summary:Object.fromEntries(Object.keys(arms).map(name=>[name,Object.fromEntries(['ndcg10','recall100','mrr100'].map(key=>[key,mean(rows.map(r=>r.metrics[name]),key)]))])),rows};
}
async function load(file){return (await fs.readFile(file,'utf8')).split(/\r?\n/).filter(Boolean).map(JSON.parse);}
async function main(){
  const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},out:{type:'string',default:'reconstruction-benchmark.json'},limit:{type:'string'},'neighbor-chars':{type:'string',default:'240'}}});
  const limit=v.limit===undefined?Infinity:Number(v.limit),neighborChars=Number(v['neighbor-chars']);
  if(!(limit===Infinity||Number.isInteger(limit)&&limit>0)||!Number.isInteger(neighborChars)||neighborChars<0||neighborChars>2000)throw Error('Invalid numeric argument');
  const [short,long,queries]=await Promise.all([load(path.join(v.cache,v.task+'-documents.jsonl')),load(path.join(v.cache,'long',v.task+'-long_documents.jsonl')),load(path.join(v.cache,v.task+'-examples.jsonl'))]);
  const result=evaluate(short,long,queries,{limit,neighborChars});
  await fs.writeFile(v.out,JSON.stringify({task:v.task,methodology:'Offline BM25 on original fragments vs section inheritance vs section + neighboring fragments; same queries, gold labels, exclusions and candidate budget. No model calls. Unique exact offsets plus unambiguous sequence-anchored repeats; unresolved fragments retained.',...result},null,2)+'\n');
  console.log(JSON.stringify({queries:result.queries,alignment:result.alignment,summary:result.summary},null,2));console.log('Wrote',v.out);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
