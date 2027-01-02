import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';

const patterns=[
  {kind:'markdown-heading',re:/^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/,level:m=>m[1].length,label:m=>m[2]},
  {kind:'wiki-heading',re:/^ {0,3}(={2,6})[ \t]*(.+?)[ \t]*\1[ \t]*$/,level:m=>7-m[1].length,label:m=>m[2]},
  {kind:'numbered',re:/^([ \t]*)(\d+(?:\.\d+)*)([.)])[ \t]+(.+?)\s*$/,level:m=>m[2].split('.').length,label:m=>m[4]},
  {kind:'lettered',re:/^([ \t]*)([A-Z])([.)])[ \t]+(.+?)\s*$/,level:()=>2,label:m=>m[4]}
];
const bareReference=/(?<![\p{L}\p{N}_])(?:Wikipedia:[^\s,;()[\]]+|\/wiki\/[^\s,;()[\]]+)/gu;
function linesWithOffsets(text){
  const lines=[];let start=0;
  for(let i=0;i<=text.length;i++)if(i===text.length||text[i]==='\n'){
    const end=i;lines.push({start,end,text:text.slice(start,end).replace(/\r$/,'')});start=i+1;
  }
  return lines;
}
export function parseHumanStructure(text){
  if(typeof text!=='string')throw Error('Expected string');
  const lines=linesWithOffsets(text),candidates=[];
  for(let i=0;i<lines.length;i++){
    const line=lines[i],before=lines[i-1]?.text??'',after=lines[i+1]?.text??'';
    for(const p of patterns){
      const m=p.re.exec(line.text);if(!m)continue;
      const explicit=p.kind==='markdown-heading'||p.kind==='wiki-heading';
      const bounded=!before.trim()||!after.trim();
      const next=lines.slice(i+1,i+4).some(l=>l.text.trim());
      // Numeric and alphabetic markers are often ordinary prose or list items.
      // Require a blank boundary and following content; leave uncertain lines as text.
      if(!explicit&&(!bounded||!next))break;
      const label=p.label(m);
      if(!label.trim())break;
      candidates.push({kind:p.kind,level:p.level(m),label,start:line.start,end:line.end,line:i+1,confidence:explicit?'explicit':'layout-supported'});
      break;
    }
  }
  const nodes=[],stack=[];
  for(const h of candidates){
    while(stack.length&&stack[stack.length-1].level>=h.level)stack.pop();
    const parent=stack.at(-1)?.index??null,index=nodes.length;
    nodes.push({...h,index,parent,contentStart:h.end,contentEnd:text.length});
    if(parent!==null)nodes[parent].contentEnd=h.start;
    stack.push({index,level:h.level});
  }
  // Sections end at the next sibling or ancestor heading, not at their first child.
  for(let i=0;i<nodes.length;i++){
    let end=text.length;
    for(let j=i+1;j<nodes.length;j++)if(nodes[j].level<=nodes[i].level){end=nodes[j].start;break;}
    nodes[i].contentEnd=end;
  }
  const references=[...text.matchAll(bareReference)].map(m=>({kind:'reference',value:m[0],start:m.index,end:m.index+m[0].length}));
  const passages=[];
  const boundaries=[0,...nodes.map(n=>n.start),text.length].filter((v,i,a)=>i===0||v!==a[i-1]);
  for(let i=0;i<boundaries.length-1;i++){
    const start=boundaries[i],end=boundaries[i+1];
    if(!text.slice(start,end).trim())continue;
    const owner=nodes.filter(n=>n.start<=start&&n.contentEnd>=end).at(-1);
    const ancestors=[];let current=owner;
    while(current){ancestors.unshift(current.label);current=current.parent===null?null:nodes[current.parent];}
    passages.push({start,end,parent:owner?.index??null,context:ancestors,text:text.slice(start,end)});
  }
  return {length:text.length,nodes,references,passages};
}
async function main(){
  const {values:v}=parseArgs({options:{cache:{type:'string',default:'data'},task:{type:'string',default:'economics'},count:{type:'string',default:'8'},out:{type:'string',default:'structure-preview.json'},structured:{type:'boolean',default:true}}});
  if(!/^[a-z_]+$/.test(v.task))throw Error('Invalid task');
  const count=Number(v.count);if(!Number.isInteger(count)||count<1||count>100)throw Error('Invalid count');
  const file=path.join(v.cache,v.task+'-documents.jsonl');
  const stream=fs.createReadStream(file,{encoding:'utf8'});let pending='',line=0;
  const selected=[];
  const consume=s=>{
    line++;if(!s.trim())return;
    let doc;try{doc=JSON.parse(s)}catch(e){throw Error(file+':'+line+': '+e.message)}
    const parsed=parseHumanStructure(doc.content);
    if(!v.structured||parsed.nodes.length||parsed.references.length)
      selected.push({id:String(doc.id),source:doc.content,parsed});
  };
  outer:for await(const chunk of stream){
    pending+=chunk;let pos;
    while((pos=pending.indexOf('\n'))!==-1){
      const s=pending.slice(0,pos);pending=pending.slice(pos+1);consume(s);
      if(selected.length>=count)break outer;
    }
  }
  if(selected.length<count&&pending.trim())consume(pending);
  const report={task:v.task,method:'Conservative, lossless structure inspection; no retrieval or model calls',selected};
  await fs.promises.writeFile(v.out,JSON.stringify(report,null,2)+'\n');
  for(const d of selected)console.log(JSON.stringify({id:d.id,chars:d.source.length,headings:d.parsed.nodes.map(n=>({kind:n.kind,label:n.label,parent:n.parent,offset:n.start})),references:d.parsed.references.slice(0,5),passages:d.parsed.passages.length}));
  console.log('Wrote',v.out);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)
  main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
