import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
const read=async f=>(await fs.readFile(f,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
async function call(payload,cache,cap){const key=createHash('sha256').update(JSON.stringify(payload)).digest('hex'),file=path.join(cache,'drex-full-document-cache',key+'.json');try{return {response:JSON.parse(await fs.readFile(file,'utf8')),requests:0,cacheHit:true};}catch(e){if(e.code!=='ENOENT')throw e;}if(!cap)return {pending:true,requests:0};if(!process.env.DEEPINFRA_TOKEN)throw Error('Missing DEEPINFRA_TOKEN');const res=await fetch('https://api.deepinfra.com/v1/systemone',{method:'POST',headers:{Authorization:'Bearer '+process.env.DEEPINFRA_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(120000)});const raw=await res.text();if(!res.ok)throw Error('Drex HTTP '+res.status+': '+raw.slice(0,900));const response=JSON.parse(raw);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(response,null,2)+'\n');return {response,requests:1,cacheHit:false};}
export async function run({task='economics',cache='data',queries=[1,2,3],documentsPerQuery=1,maxContextChars=180000,requestCap=3,oracle=true,out='drex-full-document.json'}={}){
 const [articles,examples,docs]=await Promise.all([read(path.join(cache,'long',task+'-long_documents.jsonl')),read(path.join(cache,task+'-examples.jsonl')),read(path.join(cache,task+'-documents.jsonl'))]);
 const parents=new Map(articles.map(a=>[stem(a.id),a])),byId=new Map(docs.map(d=>[String(d.id),d])),rows=[];let requests=0;
 for(const qi of queries){const e=examples[qi];if(!e)throw Error('Unknown query '+qi);
 const goldParents=[...new Set(e.gold_ids.map(stem))],selected=oracle?goldParents.map(k=>parents.get(k)).filter(Boolean).slice(0,documentsPerQuery):articles.slice(0,documentsPerQuery);
 for(const article of selected){const parentKey=stem(article.id),gold=e.gold_ids.filter(id=>stem(id)===parentKey),characters=article.content.length;
 if(characters>maxContextChars){rows.push({queryIndex:qi,parentKey,characters,skipped:'Full document exceeds maxContextChars; not truncated'});continue;}
 const payload={model:'nace-ai/drex-v2.0',state:{query:e.query,document:{id:article.id,content:article.content},instructions:'Assess the entire supplied original document as one intact source. Preserve its internal structure and relationships. Do not rely on word overlap alone.'},questions:{relevance:{type:'choice',instructions:'Does this full document contain evidence or reasoning that would help resolve the query?',criteria:{yes:'Yes, substantive evidence or reasoning exists in this document.',no:'No, it does not contain substantive evidence or reasoning.'}}}};
 const r=await call(payload,cache,requests<requestCap);requests+=r.requests;
 if(r.pending){rows.push({queryIndex:qi,parentKey,characters,pending:true});continue;}
 const a=r.response.answers?.relevance;if(!a?.probabilities)throw Error('Missing Drex choice probabilities');
 rows.push({queryIndex:qi,parentKey,characters,cacheHit:r.cacheHit,goldPassagesInDocument:gold.length,choice:a.choice,probabilities:a.probabilities,warning:'Whole-document relevance only. No evidence span extraction or BRIGHT passage ranking yet.'});
 console.log(JSON.stringify({queryIndex:qi,parentKey,characters,choice:a.choice,probabilities:a.probabilities,requests}));
 }}
 const report={task,queries,oracle,documentsPerQuery,maxContextChars,requestCap,requests,rows,note:'Complete source documents, no chunks or BM25. Oracle mode selects known relevant parents for diagnostic only; not official BRIGHT evaluation.'};
 await fs.writeFile(out,JSON.stringify(report,null,2)+'\n');return report;
}
async function main(){const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},queries:{type:'string',default:'1,2,3'},documents:{type:'string',default:'1'},'max-context-chars':{type:'string',default:'180000'},'request-cap':{type:'string',default:'3'},oracle:{type:'boolean',default:true},out:{type:'string',default:'drex-full-document.json'}}});await run({task:v.task,cache:v.cache,queries:v.queries.split(',').map(Number),documentsPerQuery:Number(v.documents),maxContextChars:Number(v['max-context-chars']),requestCap:Number(v['request-cap']),oracle:v.oracle,out:v.out});}
if(process.argv[1]&&import.meta.url===new URL('file://'+path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
