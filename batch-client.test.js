import test from 'node:test';
import assert from 'node:assert/strict';
import {BatchClient,chunkTasks} from './batch-client.mjs';
test('chunkTasks respects maxTasks and maxBytes',()=>{
 const many=Array.from({length:2500},(_,i)=>({custom_id:'t'+i}));
 assert.deepEqual(chunkTasks(many).map(c=>c.length),[1000,1000,500]);
 const big=Array.from({length:10},(_,i)=>({custom_id:'b'+i,pad:'x'.repeat(100)}));
 const chunks=chunkTasks(big,{maxBytes:350});
 assert.ok(chunks.length>=3);assert.equal(chunks.flat().length,10);assert.ok(chunks.every(c=>Buffer.byteLength(JSON.stringify(c))<=350+120));
});
test('BatchClient reports a clear error when the batch endpoint 404s',async()=>{
 const fetchImpl=async()=>new Response('Not Found',{status:404});
 const client=new BatchClient({key:'nkey',base:'https://console.nace.ai',model:'drex-latest',fetchImpl});
 await assert.rejects(()=>client.submit([{custom_id:'t',state:'s',questions:{}}]),/Batch endpoint not found/);
});
test('BatchClient submits, polls, paginates results and maps custom_id',async()=>{
 let submits=0,resultCalls=0;const seen=[];
 const fetchImpl=async(url,opts={})=>{
  seen.push({url,opts});
  if(url==='https://console.nace.ai/v1/batches'&&opts.method==='POST'){const b=JSON.parse(opts.body);assert.equal(b.model,'drex-latest');assert.equal(opts.headers.Authorization,'Bearer nkey');submits++;return new Response(JSON.stringify({id:'b1'}),{status:202});}
  if(url==='https://console.nace.ai/v1/batches/b1'){return new Response(JSON.stringify({id:'b1',status:'ended'}));}
  if(url.startsWith('https://console.nace.ai/v1/batches/b1/results')){resultCalls++;if(url.includes('cursor=cur2'))return new Response(JSON.stringify({items:[{custom_id:'t3',status:'succeeded',answers:{}},{custom_id:'t4',status:'succeeded',answers:{}}],next_cursor:null}));return new Response(JSON.stringify({items:[{custom_id:'t0',status:'succeeded',answers:{}},{custom_id:'t1',status:'succeeded',answers:{}},{custom_id:'t2',status:'succeeded',answers:{}}],next_cursor:'cur2'}));}
  throw Error('unexpected '+url);
 };
 const tasks=Array.from({length:5},(_,i)=>({custom_id:'t'+i,state:'s',questions:{}}));
 const client=new BatchClient({key:'nkey',base:'https://console.nace.ai/v1'.replace('/v1',''),model:'drex-latest',fetchImpl,wait:async()=>{}});
 const out=await client.run(tasks,{intervalMs:0});
 assert.equal(submits,1);assert.equal(resultCalls,2);
 assert.equal(out.byId.size,5);assert.deepEqual([...out.byId.keys()].sort(),['t0','t1','t2','t3','t4']);
 assert.equal(out.byId.get('t4').status,'succeeded');
});
