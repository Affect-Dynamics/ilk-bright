import fs from 'node:fs';

const file = 'drex-rejection.js';
let src = fs.readFileSync(file, 'utf8');

const replace = (oldText, newText) => {
  if (!src.includes(oldText)) {
    throw new Error('Patch target not found: ' + oldText.slice(0, 80));
  }
  src = src.replace(oldText, newText);
};

replace(
  '  const scored=[];let pending=false;',
  `  const scored=[];let pending=false;
  const started=performance.now();
  console.log('[Drex] Query '+qi+' | '+docs.length+' docs | '+Math.ceil(items.length/shortBatch)+' batches');`
);

replace(
  '   const r=await request(shortPayload(ex.query,batch),data,calls<requestCap);calls+=r.calls;',
  `   const tick=performance.now();
   const r=await request(shortPayload(ex.query,batch),data,calls<requestCap);calls+=r.calls;`
);

replace(
  "   batch.forEach((item,i)=>scored.push({...item,score:yesScore(r.data.answers?.['q'+i])}));",
  `   batch.forEach((item,i)=>scored.push({...item,score:yesScore(r.data.answers?.['q'+i])}));
   const done=Math.min(start+batch.length,items.length);
   const elapsed=(performance.now()-started)/1000;
   const duration=(performance.now()-tick)/1000;
   const rate=done/Math.max(elapsed,0.001);
   const eta=(items.length-done)/Math.max(rate,0.001);
   console.log('[Drex] '+done+'/'+items.length+
     ' | '+(100*done/items.length).toFixed(1)+'%'+
     ' | calls '+calls+'/'+requestCap+
     ' | '+(r.cached?'CACHE':'GPU')+
     ' | '+duration.toFixed(1)+'s'+
     ' | '+rate.toFixed(2)+' docs/s'+
     ' | ETA '+(eta/60).toFixed(1)+'m');`
);

fs.writeFileSync(file, src);
console.log('Progress logging installed.');
