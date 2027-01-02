import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';

const stem = id => String(id).replace(/_\d+\.txt$/i, '').replace(/\.txt$/i, '');
const sha = value => createHash('sha256').update(value).digest('hex');
function firstParagraph(content) {
  const cleaned = String(content).replace(/\r\n?/g, '\n').trim();
  const blocks = cleaned.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  // Some BRIGHT exports are single-newline-delimited rather than blank-line-delimited.
  // Never treat an entire multi-line article as its first paragraph.
  const candidates = blocks.flatMap(block => block.split(/\n(?=\S)/).map(p => p.trim()).filter(Boolean));
  const prose = candidates.find(p => p.length >= 60 && !/^(?:#|\[|\{|<|title:|id:|url:|source:|category:|tags:)/i.test(p));
  return prose || candidates.find(p => p.length >= 30) || candidates[0] || '';
}
const readJsonl = async file => (await fs.readFile(file, 'utf8')).split(/\r?\n/).filter(Boolean).map(JSON.parse);
const discount = rank => 1 / Math.log2(rank + 2);
function ndcgAt10(ranked, gold) {
  const relevant = gold.size;
  if (!relevant) return null;
  const dcg = ranked.slice(0, 10).reduce((sum, row, i) => sum + (gold.has(stem(row.id)) ? discount(i) : 0), 0);
  const ideal = Array.from({length: Math.min(10, relevant)}, (_, i) => discount(i)).reduce((a,b) => a+b, 0);
  return dcg / ideal;
}
async function atomic(file, value) {
  await fs.mkdir(path.dirname(path.resolve(file)), {recursive: true});
  const temp = file + '.tmp-' + process.pid;
  await fs.writeFile(temp, JSON.stringify(value, null, 2) + '\n');
  await fs.rename(temp, file);
}
function probability(answer) {
  const p = answer?.noul ?? answer?.probabilities?.true ?? answer?.probabilities?.True;
  if (!Number.isFinite(p) || p < 0 || p > 1) throw Error('Missing valid noul probability: ' + JSON.stringify(answer));
  return p;
}
async function main() {
  const {values:v} = parseArgs({options:{
    task:{type:'string',default:'economics'}, data:{type:'string',default:'data'},
    queries:{type:'string',default:'0-19'}, model:{type:'string',default:'nemotron-3.5-decision'},
    endpoint:{type:'string',default:'http://127.0.0.1:11434/v1/systemone'},
    out:{type:'string',default:'nemotron-full-context.json'}, 'timeout-ms':{type:'string',default:'300000'}
  }});
  const indices = v.queries.split(',').flatMap(part => {
    const m = /^(\d+)-(\d+)$/.exec(part.trim());
    if (!m) return [Number(part)];
    if (Number(m[2]) < Number(m[1])) throw Error('Invalid query range');
    return Array.from({length:Number(m[2])-Number(m[1])+1}, (_,i)=>Number(m[1])+i);
  });
  if (indices.some(i => !Number.isInteger(i) || i < 0)) throw Error('Invalid query indices');
  const [docs, examples] = await Promise.all([
    readJsonl(path.join(v.data,'long',v.task+'-long_documents.jsonl')),
    readJsonl(path.join(v.data,v.task+'-examples.jsonl'))
  ]);
  if (docs.some(d => typeof d.content !== 'string' || !d.id)) throw Error('Malformed document');
  const unique = new Set(docs.map(d=>d.id));
  if (unique.size !== docs.length) throw Error('Duplicate document IDs');
  const cacheDir = path.join(v.data,'first-paragraph-cache',sha(v.endpoint+'|'+v.model+'|first-paragraph-v1').slice(0,16));
  const progress = v.out.replace(/\.json$/i,'')+'.progress.json';
  const rows = [];
  const started = Date.now();
  let requests = 0, hits = 0;
  const save = async active => {
    const complete = rows.filter(r=>r.complete && r.ndcg10 !== null);
    await atomic(progress,{
      task:v.task,model:v.model,endpoint:v.endpoint,mode:'first substantive paragraph per document',
      updatedAt:new Date().toISOString(),elapsedSeconds:Math.round((Date.now()-started)/1000),
      requests,cacheHits:hits,completedQueries:complete.length,
      meanNdcg10:complete.length?complete.reduce((a,r)=>a+r.ndcg10,0)/complete.length:null,
      metric:'binary gold_ids nDCG@10 diagnostic, not official BRIGHT leaderboard evaluation',
      rows,active
    });
  };
  for (const qi of indices) {
    const ex = examples[qi];
    if (!ex || typeof ex.query !== 'string' || !Array.isArray(ex.gold_ids)) throw Error('Query missing query/gold_ids at index '+qi);
    const gold = new Set(ex.gold_ids.map(stem));
    const corpus = new Set(docs.map(d=>stem(d.id)));
    const goldInCorpus = [...gold].filter(id=>corpus.has(id)).length;
    if (!goldInCorpus) throw Error('No gold IDs match corpus for query '+qi+'; verify dataset mapping before scoring');
    const scored = [];
    console.log('[First paragraph] Query '+qi+' | '+docs.length+' documents');
    for (const doc of docs) {
      const payload = {
        model:v.model,
        state:{query:ex.query,document_id:doc.id,document:firstParagraph(doc.content)},
        questions:{relevance:{
          type:'noul',
          instructions:"Does this article's opening paragraph indicate that the article is relevant to the query? Judge relevance to the query, not surface keyword overlap.",
          criteria:{true:'The article appears relevant to the query.',false:'The article appears irrelevant to the query.'}
        }}
      };
      const raw = JSON.stringify(payload);
      const paragraphChars = payload.state.document.length;
      const file = path.join(cacheDir,sha(raw)+'.json');
      let result;
      try {result=JSON.parse(await fs.readFile(file,'utf8'));hits++;}
      catch(e) {
        if(e.code!=='ENOENT') throw e;
        const response = await fetch(v.endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:raw,signal:AbortSignal.timeout(Number(v['timeout-ms']))});
        const body=await response.text();
        if(!response.ok) {
          await save({queryIndex:qi,processed:scored.length,total:docs.length,error:'HTTP '+response.status,documentId:doc.id,paragraphChars});
          throw Error('Model rejected first paragraph of '+doc.id+' ('+paragraphChars+' characters) HTTP '+response.status+': '+body.slice(0,1200)+'; inspect Ollama server logs');
        }
        result=JSON.parse(body);
        probability(result.answers?.relevance);
        await atomic(file,result);
        requests++;
      }
      scored.push({id:doc.id,score:probability(result.answers?.relevance)});
      const ranked = [...scored].sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
      await save({queryIndex:qi,processed:scored.length,total:docs.length,complete:false,top10:ranked.slice(0,10),ranked});
      if(scored.length%10===0||scored.length===docs.length)
        console.log('[First paragraph] '+qi+' '+scored.length+'/'+docs.length+' | GPU '+requests+' | cache '+hits);
    }
    const ranked = scored.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
    const row={queryIndex:qi,query:ex.query,complete:true,documents:docs.length,goldInCorpus,
      ndcg10:ndcgAt10(ranked,gold),
      recallAt20:ranked.slice(0,20).filter(x=>gold.has(stem(x.id))).length/goldInCorpus,
      ranked:ranked.map((x,i)=>({...x,rank:i+1,gold:gold.has(stem(x.id))}))};
    rows.push(row);
    await save(null);
    await atomic(v.out,{task:v.task,model:v.model,queries:indices,rows,requests,cacheHits:hits,
      meanNdcg10:rows.reduce((a,r)=>a+r.ndcg10,0)/rows.length,
      note:'First substantive paragraph per document; no lexical filtering. Binary gold_ids metric is diagnostic, not official BRIGHT leaderboard evaluation.'});
    console.log('[First paragraph] query '+qi+' nDCG@10 '+row.ndcg10.toFixed(5)+' | recall@20 '+row.recallAt20.toFixed(5));
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
