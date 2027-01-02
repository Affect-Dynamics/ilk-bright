import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
const read=async f=>(await fs.readFile(f,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
function sections(text,maxChars=3500){
 const lines=text.split('\n'),out=[];let offset=0,start=0,heading='Document opening',buf='';
 const flush=()=>{if(buf.trim())out.push({heading,start,end:start+buf.length,text:buf});buf='';};
 for(const line of lines){
  const h=line.match(/^\s{0,3}#{1,6}\s+(.{3,130})\s*$/);
  if(h&&buf.trim()){flush();start=offset;heading=h[1].trim();}
  if(!buf)start=offset;
  buf+=line+'\n';offset+=line.length+1;
  if(buf.length>=maxChars){flush();heading+=' (continued)';}
 }
 flush();
 return out.filter(s=>s.text.trim().length>30).map((s,i)=>({...s,index:i}));
}
function goldPositions(text,fragments){return fragments.map(f=>({id:f.id,at:text.indexOf(f.content),length:f.content.length})).filter(f=>f.at>=0);}
async function choose({query,parts,model,key,cache,requestAllowed}){
 const criteria=Object.fromEntries(parts.map((p,i)=>['s'+i,'Section s'+i+': '+p.heading+'\n'+p.text.slice(0,2400)]));
 const payload={model,state:{query,task:'Select the section most likely to contain direct evidence needed to resolve the question. Ignore website navigation and unrelated text.'},questions:{best:{type:'choice',instructions:'Choose the strongest evidence-bearing section. Evaluate content, not superficial word overlap.',criteria}}};
 const hash=createHash('sha256').update(JSON.stringify(payload)).digest('hex'),file=path.join(cache,'drex-long-nav-cache',hash+'.json');
 let response,requests=0,cacheHit=false;
 try{response=JSON.parse(await fs.readFile(file,'utf8'));cacheHit=true;}catch(e){if(e.code!=='ENOENT')throw e;if(!requestAllowed)return {pending:true,requests:0};if(!key)throw Error('Set DEEPINFRA_TOKEN');const res=await fetch('https://api.deepinfra.com/v1/systemone',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(120000)});const raw=await res.text();if(!res.ok)throw Error('Drex HTTP '+res.status+': '+raw.slice(0,500));response=JSON.parse(raw);requests=1;await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(response));}
 const probs=response.answers?.best?.probabilities;if(!probs)throw Error('Missing choice probabilities');
 const ranked=parts.map((p,i)=>({...p,probability:probs['s'+i]}));
 if(ranked.some(p=>typeof p.probability!=='number'||!Number.isFinite(p.probability)))throw Error('Invalid probabilities');
 ranked.sort((a,b)=>b.probability-a.probability||a.index-b.index);
 return {ranked,requests,cacheHit};
}
export async function run({task='economics',cache='data',queries=[1,2,3],sectionChars=3500,groupSize=12,advance=2,requestCap=12,out='drex-long-nav.json'}={}){
 const [docs,articles,examples]=await Promise.all([read(path.join(cache,task+'-documents.jsonl')),read(path.join(cache,'long',task+'-long_documents.jsonl')),read(path.join(cache,task+'-examples.jsonl'))]);
 const parents=new Map(articles.map(a=>[stem(a.id),a])),byId=new Map(docs.map(d=>[d.id,d])),rows=[];let requests=0;
 for(const qi of queries){
  const e=examples[qi];if(!e)throw Error('Unknown query '+qi);
  // Oracle parent is used ONLY to isolate long-document navigation. Gold labels never enter the Drex request.
  const gold=e.gold_ids.map(id=>byId.get(id)).filter(Boolean),parentKeys=[...new Set(gold.map(g=>stem(g.id)))];
  for(const parentKey of parentKeys){
   const parent=parents.get(parentKey);if(!parent){rows.push({queryIndex:qi,parentKey,error:'Parent missing'});continue;}
   const sectionsAll=sections(parent.content,sectionChars),positions=goldPositions(parent.content,gold.filter(g=>stem(g.id)===parentKey));
   const groups=[],finalists=[];let pending=false;
   for(let i=0;i<sectionsAll.length;i+=groupSize){
    const part=sectionsAll.slice(i,i+groupSize);
    if(part.length===1){finalists.push(part[0]);continue;}
    const r=await choose({query:e.query,parts:part,model:'nace-ai/drex-v2.0',key:process.env.DEEPINFRA_TOKEN,cache,requestAllowed:requests<requestCap});requests+=r.requests;
    if(r.pending){pending=true;break;}
    finalists.push(...r.ranked.slice(0,advance));groups.push({start:i,end:i+part.length,cacheHit:r.cacheHit,selected:r.ranked.slice(0,advance).map(s=>s.index)});
   }
   let final=null;
   if(!pending&&finalists.length>1){
    if(finalists.length>52)throw Error('Too many finalists; reduce advance');
    const r=await choose({query:e.query,parts:finalists,model:'nace-ai/drex-v2.0',key:process.env.DEEPINFRA_TOKEN,cache,requestAllowed:requests<requestCap});requests+=r.requests;
    if(r.pending)pending=true;else final=r.ranked.map(s=>({index:s.index,heading:s.heading,probability:s.probability}));
   }else if(!pending&&finalists.length===1)final=[{index:finalists[0].index,heading:finalists[0].heading,probability:1}];
   const goldSections=positions.map(g=>({id:g.id,sections:sectionsAll.filter(s=>s.start<g.at+g.length&&s.end>g.at).map(s=>s.index)}));
   const finalGoldRank=final?goldSections.map(g=>({id:g.id,rank:final.findIndex(s=>g.sections.includes(s.index))+1})):null;
   rows.push({queryIndex:qi,parentKey,complete:!pending,documentCharacters:parent.content.length,sectionCount:sectionsAll.length,goldSections,groups,finalists:finalists.length,final,finalGoldRank,warning:'Oracle parent diagnostic. No corpus-wide retrieval or official BRIGHT nDCG.'});
   console.log(JSON.stringify({queryIndex:qi,parentKey,complete:!pending,sectionCount:sectionsAll.length,finalGoldRank,requests}));
   if(pending)break;
  }
  if(requests>=requestCap)break;
 }
 const report={task,queries,sectionChars,groupSize,advance,requestCap,requests,rows};
 await fs.writeFile(out,JSON.stringify(report,null,2)+'\n');return report;
}
async function main(){const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},queries:{type:'string',default:'1,2,3'},'section-chars':{type:'string',default:'3500'},'group-size':{type:'string',default:'12'},advance:{type:'string',default:'2'},'request-cap':{type:'string',default:'12'},out:{type:'string',default:'drex-long-nav.json'}}});await run({task:v.task,cache:v.cache,queries:v.queries.split(',').map(Number),sectionChars:Number(v['section-chars']),groupSize:Number(v['group-size']),advance:Number(v.advance),requestCap:Number(v['request-cap']),out:v.out});}
if(process.argv[1]&&import.meta.url===new URL('file://'+path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
