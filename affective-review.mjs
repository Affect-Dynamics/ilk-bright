import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';

function loadEnv(file) {
  return fs.readFile(file, 'utf8').then(text => {
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || process.env[m[1]] !== undefined) continue;
      let value = m[2];
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      process.env[m[1]] = value;
    }
  }).catch(e => { if (e.code !== 'ENOENT') throw e; });
}
const readRows = async file => (await fs.readFile(file, 'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const clean = x => String(x ?? '').trim();
function validate(x, id) {
  if (!x || typeof x.actual_question !== 'string' || !x.actual_question.trim() || !Array.isArray(x.facets) || x.facets.length < 2 || x.facets.length > 8 || x.facets.some(f => typeof f !== 'string' || !f.trim())) throw Error(`Invalid review schema for query ${id}`);
  return {actual_question: clean(x.actual_question), evidence_types: Array.isArray(x.evidence_types) ? x.evidence_types.map(clean).filter(Boolean).slice(0, 8) : [], facets: x.facets.map(clean)};
}
async function main() {
  const {values:v} = parseArgs({options:{task:{type:'string',multiple:true},cache:{type:'string',default:'data'},out:{type:'string',default:'affective-facets.json'},env:{type:'string',default:'.env'},limit:{type:'string'},temperature:{type:'string'}}});
  await loadEnv(path.resolve(v.env));
  const key=process.env.AFFECTIVE_API_KEY, base=(process.env.AFFECTIVE_BASE_URL||'').replace(/\/$/,''), model=process.env.AFFECTIVE_MODEL;
  if (!key || !base || !model || key==='replace-me' || base.includes('your-openai-compatible-endpoint') || model==='your-model-name') throw Error('Set AFFECTIVE_BASE_URL, AFFECTIVE_MODEL, and AFFECTIVE_API_KEY in .env');
  const tasks=v.task?.length?v.task:['biology','earth_science','economics','pony','psychology','robotics','stackoverflow','sustainable_living','aops','leetcode','theoremqa_theorems','theoremqa_questions'];
  const limit=v.limit===undefined?Infinity:Number(v.limit); if (!(limit===Infinity || Number.isInteger(limit)&&limit>0)) throw Error('Invalid --limit');
  const temperature=Number(v.temperature??process.env.AFFECTIVE_TEMPERATURE??0); if (!Number.isFinite(temperature)) throw Error('Invalid temperature');
  const output=path.resolve(v.out); let artifact={schema:'affective-review/v1',model,temperature,generated_at:new Date().toISOString(),reviews:{}};
  try { const prior=JSON.parse(await fs.readFile(output,'utf8')); if(prior.schema==='affective-review/v1'&&prior.model===model&&prior.temperature===temperature)artifact=prior; } catch(e) { if(e.code!=='ENOENT'&&!(e instanceof SyntaxError))throw e; }
  for(const task of tasks){
    const file=path.resolve(v.cache,`${task}-examples.jsonl`),examples=(await readRows(file)).slice(0,limit);
    for(const e of examples){const id=`${task}:${e.id}`; if(artifact.reviews[id])continue;
      const response=await fetch(`${base}/chat/completions`,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({model,temperature,max_tokens:Number(process.env.AFFECTIVE_MAX_TOKENS||1200),response_format:{type:'json_object'},messages:[{role:'system',content:'Apply the Affective Method to clarify the information need for retrieval. Do not answer the query and do not invent facts. Return JSON with actual_question (one concise sentence), evidence_types (2-5 short evidence categories), and facets (2-8 concise, distinct search intents phrased with useful retrieval terms). Preserve the original domain-specific meaning.'},{role:'user',content:JSON.stringify({query_id:String(e.id),query:e.query})}]})});
      const body=await response.json(); if(!response.ok)throw Error(`Model HTTP ${response.status}: ${JSON.stringify(body).slice(0,500)}`);
      const content=body.choices?.[0]?.message?.content??''; let parsed;
      try { parsed=JSON.parse(content); } catch {
        const start=content.indexOf('{'), end=content.lastIndexOf('}');
        if(start>=0&&end>start)try{parsed=JSON.parse(content.slice(start,end+1));}catch{}
        if(!parsed)throw Error(`Model returned invalid JSON for ${id}: ${String(content).slice(0,300)}`);
      }
      artifact.reviews[id]={task,query_id:String(e.id),query:e.query,...validate(parsed,id)};
      await fs.mkdir(path.dirname(output),{recursive:true}); await fs.writeFile(output+'.tmp',JSON.stringify(artifact,null,2)+'\n'); await fs.rename(output+'.tmp',output);
      console.log(`Reviewed ${id}`);
    }
  }
  console.log(`Wrote ${Object.keys(artifact.reviews).length} reviews to ${output}`);
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e.message);process.exitCode=1;});
