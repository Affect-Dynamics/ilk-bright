import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
const read=async f=>(await fs.readFile(f,'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const stem=id=>String(id).replace(/_\d+\.txt$/i,'').replace(/\.txt$/i,'');
async function call(payload,cache,cap){const key=createHash('sha256').update(JSON.stringify(payload)).digest('hex'),file=path.join(cache,'drex-full-document-cache',key+'.json');try{return {response:JSON.parse(await fs.readFile(file,'utf8')),requests:0,cacheHit:true};}catch(e){if(e.code!=='ENOENT')throw e;}if(!cap)return {pending:true,requests:0};if(!process.env.DEEPINFRA_TOKEN)throw Error('Missing DEEPINFRA_TOKEN');const res=await fetch('https://api.deepinfra.com/v1/systemone',{method:'POST',headers:{Authorization:'Bearer '+process.env.DEEPINFRA_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(120000)});const raw=await res.text();if(!res.ok)throw Error('Drex HTTP '+res.status+': '+raw.slice(0,900));const response=JSON.parse(raw);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(response,null,2)+'\n');return {response,requests:1,cacheHit:false};}
export async function run({task='economics',cache='data',queries=[1,2,3],documentsPerQuery=5,requestCap=3,oracle=true,out='drex-full-document.json'}={}){
 const [articles,examples,docs]=await Promise.all([read(path.join(cache,'long',task+'-long_documents.jsonl')),read(path.join(cache,task+'-examples.jsonl')),read(path.join(cache,task+'-documents.jsonl'))]);
 const parents=new Map(articles.map(a=>[stem(a.id),a])),byId=new Map(docs.map(d=>[String(d.id),d])),rows=[];let requests=0;
 for(const qi of queries){const e=examples[qi];if(!e)throw Error('Unknown query '+qi);
 const goldParents=[...new Set(e.gold_ids.map(stem))],selected=oracle?[...goldParents.map(k=>parents.get(k)).filter(Boolean),...articles.filter(a=>!goldParents.includes(stem(a.id)))].slice(0,documentsPerQuery):articles.slice(0,documentsPerQuery);
 if(!selected.length){rows.push({queryIndex:qi,complete:false,error:'No documents selected'});continue;}
 const criteria=Object.fromEntries(selected.map((article,i)=>['d'+i,'Document '+article.id+'\n\n'+article.content]));
 const payload={model:'nace-ai/drex-v2.0',state:{query:e.query,instructions:'Compare these complete original documents as evidence sources. No excerpts, truncation, or chunking. Prefer substantive evidence over superficial topic similarity.'},questions:{best:{type:'choice',instructions:'Which document contains the strongest evidence to resolve the query?',criteria}}};
 const r=await call(payload,cache,requests<requestCap);requests+=r.requests;
 const row={queryIndex:qi,complete:!r.pending,cacheHit:r.cacheHit??false,requestBytes:Buffer.byteLength(JSON.stringify(payload)),documents:selected.map((article,i)=>({reference:'d'+i,id:article.id,characters:article.content.length,goldParent:goldParents.includes(stem(article.id))}))};
 if(!r.pending){const answer=r.response.answers?.best;if(!answer?.probabilities)throw Error('Missing choice probabilities');row.choice=answer.choice;row.ranked=selected.map((article,i)=>({id:article.id,reference:'d'+i,probability:answer.probabilities['d'+i],goldParent:goldParents.includes(stem(article.id))})).sort((x,y)=>y.probability-x.probability);if(row.ranked.some(x=>typeof x.probability!=='number'))throw Error('Invalid probabilities');row.goldParentRank=row.ranked.findIndex(x=>x.goldParent)+1;}
 rows.push(row);console.log(JSON.stringify({queryIndex:qi,documents:selected.length,requestBytes:row.requestBytes,goldParentRank:row.goldParentRank??null,requests}));
 }

 const report={task,queries,oracle,documentsPerQuery,requestCap,requests,rows,note:'One choice request per query with intact documents. Oracle mode includes a known relevant parent; not official BRIGHT evaluation.'};
 await fs.writeFile(out,JSON.stringify(report,null,2)+'\n');return report;
}
async function main(){const {values:v}=parseArgs({options:{task:{type:'string',default:'economics'},cache:{type:'string',default:'data'},queries:{type:'string',default:'1,2,3'},documents:{type:'string',default:'5'},'request-cap':{type:'string',default:'3'},oracle:{type:'boolean',default:true},out:{type:'string',default:'drex-full-document.json'}}});await run({task:v.task,cache:v.cache,queries:v.queries.split(',').map(Number),documentsPerQuery:Number(v.documents),requestCap:Number(v['request-cap']),oracle:v.oracle,out:v.out});}
if(process.argv[1]&&import.meta.url===new URL('file://'+path.resolve(process.argv[1])).href)main().catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
