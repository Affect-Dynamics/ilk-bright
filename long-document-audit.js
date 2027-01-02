import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
const read=async f=>(await fs.readFile(f,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
function structure(s){
 const lines=s.split(/\r?\n/),nonempty=lines.filter(x=>x.trim());
 const markdown=lines.filter(x=>/^\s{0,3}#{1,6}\s+/.test(x));
 const numbered=lines.filter(x=>/^\s*(?:\d+(?:\.\d+)*[.)]|[A-Z][.)])\s+/.test(x));
 const tables=lines.filter(x=>/\|.*\|/.test(x)||/\t[^\t]+\t/.test(x));
 const html=(s.match(/<\/?(?:h[1-6]|table|tr|td|th|p|ul|ol|li|section|article)\b/gi)||[]).length;
 const pageBreaks=(s.match(/\f/g)||[]).length;
 const headingCandidates=lines.filter(x=>{const t=x.trim();return t.length>3&&t.length<110&&/^[A-Z][^.!?]*$/.test(t)&&!t.includes('  ')&&nonempty.length>2;});
 return {characters:s.length,lines:lines.length,nonemptyLines:nonempty.length,markdownHeadings:markdown.length,numberedLines:numbered.length,tableLikeLines:tables.length,htmlStructureTags:html,pageBreaks,headingCandidates:headingCandidates.slice(0,8).map(x=>x.trim()),preview:s.slice(0,650)};
}
export async function run({task='economics',cache='data',limit=15,out='long-document-audit.json'}={}){
 const [articles,fragments]=await Promise.all([read(path.join(cache,'long',task+'-long_documents.jsonl')),read(path.join(cache,task+'-documents.jsonl'))]);
 const byParent=new Map();for(const f of fragments){const key=stem(f.id);if(!byParent.has(key))byParent.set(key,[]);byParent.get(key).push(f);}
 const rows=articles.map(a=>{const f=byParent.get(stem(a.id))||[],exact=f.filter(x=>a.content.includes(x.content)).length;return {id:a.id,fragments:f.length,exactMatches:exact,exactMatchRate:f.length?exact/f.length:null,...structure(a.content)};});
 const summary={task,longDocuments:articles.length,fragments:fragments.length,linkedFragments:rows.reduce((n,r)=>n+r.fragments,0),exactMatches:rows.reduce((n,r)=>n+r.exactMatches,0),withMarkdownHeadings:rows.filter(r=>r.markdownHeadings>0).length,withNumberedLines:rows.filter(r=>r.numberedLines>0).length,withTableLikeLines:rows.filter(r=>r.tableLikeLines>0).length,withHtmlTags:rows.filter(r=>r.htmlStructureTags>0).length,withPageBreaks:rows.filter(r=>r.pageBreaks>0).length,examples:rows.slice(0,limit),note:'Heuristics detect surviving formatting signals, not semantic quality. Exact substring matching can fail on normalized whitespace.'};
 await fs.mkdir(path.dirname(out),{recursive:true});await fs.writeFile(out,JSON.stringify(summary,null,2)+'\n');
 console.log(JSON.stringify(summary,null,2));return summary;
}
async function main(){const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},limit:{type:'string',default:'15'},out:{type:'string',default:'long-document-audit.json'}}});await run({task:v.task,cache:v.cache,limit:Number(v.limit),out:v.out});}
if(process.argv[1]&&import.meta.url===new URL('file://'+path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
