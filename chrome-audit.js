import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';

const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
const normalize=s=>String(s).normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
const CHROME=[
  ['navigation',/^(?:move to sidebar\s+hide|jump to content|skip to (?:main )?content|main menu|navigation menu|toggle navigation|table of contents|back to top)$/i],
  ['sharing',/^(?:share|share this|share on (?:facebook|twitter|x|linkedin)|copy link|print|email this)$/i],
  ['forms',/^(?:please provide a valid email address|subscribe|sign up|log in|forgot password|enter your email|submit|privacy preferences|accept all cookies)$/i],
  ['editing',/^(?:\[\s*edit\s*\]|edit section|edit source|view history)$/i]
];
const heading=/^ {0,3}#{1,6}[ \t]+\S/m;
const link=/\[[^\]]+\]\([^)]+\)/g;
const words=s=>s.match(/[\p{L}\p{N}]+/gu)||[];
export function auditChrome(docs,longDocs,{sample=12}={}){
  const parents=new Map(longDocs.map(d=>[stem(d.id),d]));
  const groups=new Map(),frequency=new Map(),parentFrequency=new Map();
  for(const d of docs){
    const id=String(d.id),key=stem(id),norm=normalize(d.content);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(d);
    frequency.set(norm,(frequency.get(norm)||0)+1);
    if(!parentFrequency.has(norm))parentFrequency.set(norm,new Set());
    parentFrequency.get(norm).add(key);
  }
  const stats={documents:docs.length,parentMatched:0,uniqueExact:0,repeatedExact:0,normalizedOnly:0,unmatched:0,likelyChrome:0,possibleChrome:0,contentOrUnknown:0,headingProtected:0};
  const reasonCounts={},examples={likelyChrome:[],possibleChrome:[],contentOrUnknown:[]},records=[];
  for(const d of docs){
    const id=String(d.id),parent=parents.get(stem(id)),raw=String(d.content),norm=normalize(raw);
    const hits=[],wc=words(raw).length,links=[...raw.matchAll(link)].length;
    if(parent){
      stats.parentMatched++;
      const first=parent.content.indexOf(raw);
      if(first>=0){
        if(parent.content.indexOf(raw,first+1)>=0)stats.repeatedExact++;
        else stats.uniqueExact++;
      }else if(normalize(parent.content).includes(norm)&&norm)stats.normalizedOnly++;
      else stats.unmatched++;
    }else stats.unmatched++;
    for(const [reason,pattern] of CHROME)if(pattern.test(raw.trim()))hits.push(reason);
    const cross=parentFrequency.get(norm).size,dup=frequency.get(norm);
    if(cross>=3&&wc<=20)hits.push('cross-source-repetition');
    if(links>=3&&wc>0&&links/wc>=0.12)hits.push('link-dense');
    if(dup>=3&&wc<=6)hits.push('short-repetition');
    const protectedHeading=heading.test(raw.trim())&&wc<=30;
    if(protectedHeading)stats.headingProtected++;
    let category='contentOrUnknown';
    if(!protectedHeading&&(hits.some(h=>['navigation','sharing','forms','editing'].includes(h))||(hits.includes('cross-source-repetition')&&wc<=12)))category='likelyChrome';
    else if(!protectedHeading&&hits.length)category='possibleChrome';
    stats[category]++;
    for(const reason of hits)reasonCounts[reason]=(reasonCounts[reason]||0)+1;
    const record={id,parentId:parent?.id||null,category,reasons:hits,chars:raw.length,words:wc,duplicates:dup,sourceCount:cross,excerpt:raw.slice(0,220)};
    records.push(record);
    if(examples[category].length<sample)examples[category].push(record);
  }
  return {stats,reasonCounts,examples,records};
}
async function read(file){return (await fs.readFile(file,'utf8')).split(/\r?\n/).filter(Boolean).map(JSON.parse);}
async function main(){
  const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},out:{type:'string',default:'chrome-audit.json'},sample:{type:'string',default:'12'}}});
  const sample=Number(v.sample);if(!Number.isInteger(sample)||sample<1||sample>100)throw Error('Invalid sample');
  const [docs,long]=await Promise.all([read(path.join(v.cache,v.task+'-documents.jsonl')),read(path.join(v.cache,'long',v.task+'-long_documents.jsonl'))]);
  const report=auditChrome(docs,long,{sample});
  await fs.writeFile(v.out,JSON.stringify({task:v.task,methodology:'Heuristic content/chrome classification without gold labels; no fragments deleted or ranking changed',...report},null,2)+'\n');
  console.log(JSON.stringify({stats:report.stats,reasons:report.reasonCounts,examples:report.examples},null,2));
  console.log('Wrote',v.out);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
