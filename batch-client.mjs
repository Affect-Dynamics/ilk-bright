import {setTimeout as sleep} from 'node:timers/promises';
export const DEFAULT_BATCH_BASE='https://console.nace.ai';
export const DEFAULT_BATCH_MODEL='drex-latest';
export function chunkTasks(tasks,{maxTasks=1000,maxBytes=3.5*1024*1024}={}){
 const chunks=[];let cur=[],bytes=0;
 for(const t of tasks){const b=Buffer.byteLength(JSON.stringify(t),'utf8');if(cur.length&&(cur.length>=maxTasks||bytes+b>maxBytes)){chunks.push(cur);cur=[];bytes=0;}cur.push(t);bytes+=b;}
 if(cur.length)chunks.push(cur);return chunks;
}
export function batchSettings(o={}){const e=process.env;return {key:o.key??e.NACE_API_KEY??e.MODEL_API_KEY,base:String(o.base??e.BATCH_BASE??e.NACE_BASE??DEFAULT_BATCH_BASE).replace(/\/$/,''),model:o.model??e.BATCH_MODEL??DEFAULT_BATCH_MODEL};}
export class BatchClient{
 constructor({key,base,model,fetchImpl=fetch,wait=sleep}={}){const s=batchSettings({key,base,model});this.key=s.key;this.base=s.base;this.model=s.model;this.fetchImpl=fetchImpl;this.wait=wait;}
 headers(extra={}){return {Authorization:`Bearer ${this.key}`,'Content-Type':'application/json',...extra};}
 async submit(tasks,{metadata=null,idempotencyKey=null}={}){
  if(!this.key)throw Error('Set NACE_API_KEY for batch mode');
  const chunks=chunkTasks(tasks),batches=[];
  for(let i=0;i<chunks.length;i++){
   const body={model:this.model,tasks:chunks[i]};if(metadata)body.metadata=metadata;
   const headers=this.headers(idempotencyKey?{'Idempotency-Key':chunks.length>1?`${idempotencyKey}-${i}`:idempotencyKey}:{});
   const res=await this.fetchImpl(`${this.base}/v1/batches`,{method:'POST',headers,body:JSON.stringify(body)});
   const raw=await res.text();if(!res.ok){if(res.status===404)throw Error(`Batch endpoint not found at ${this.base}/v1/batches (404). Batches may not be enabled on this host/account; use on-demand scoring (isolate.js with MODEL_BASE) or set BATCH_BASE to the batch host.`);throw Error(`Batch submit HTTP ${res.status}: ${raw.slice(0,300)}`);}
   const j=JSON.parse(raw);if(!j.id)throw Error('Batch submit returned no id');batches.push({id:j.id,tasks:chunks[i],response:j});
  }
  return batches;
 }
 async status(id){const res=await this.fetchImpl(`${this.base}/v1/batches/${id}`,{headers:this.headers()});const raw=await res.text();if(!res.ok)throw Error(`Batch status HTTP ${res.status}: ${raw.slice(0,300)}`);return JSON.parse(raw);}
 async waitFor(id,{intervalMs=60000,timeoutMs=24*3600*1000,onStatus=null}={}){
  const end=Date.now()+timeoutMs;
  for(;;){const s=await this.status(id);if(onStatus)onStatus(s);if(s.status==='ended')return s;if(Date.now()>end)throw Error(`Batch ${id} timed out (status ${s.status})`);await this.wait(intervalMs);}
 }
 async results(id){
  const items=[];let cursor=null;
  for(;;){const res=await this.fetchImpl(`${this.base}/v1/batches/${id}/results?limit=1000${cursor?'&cursor='+encodeURIComponent(cursor):''}`,{headers:this.headers()});const raw=await res.text();if(!res.ok)throw Error(`Batch results HTTP ${res.status}: ${raw.slice(0,300)}`);const j=JSON.parse(raw);items.push(...(j.items||[]));if(!j.next_cursor)break;cursor=j.next_cursor;}
  return items;
 }
 async collect(batches,opts={}){const byId=new Map();for(const b of batches){await this.waitFor(b.id,opts);for(const it of await this.results(b.id))byId.set(it.custom_id,it);}return {items:[...byId.values()],byId};}
 async run(tasks,opts={}){const batches=await this.submit(tasks,opts);const collected=await this.collect(batches,opts);return {...collected,batches};}
}
