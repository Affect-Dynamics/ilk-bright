// Fixed, query-independent capability vocabulary. No benchmark labels or gold IDs.
import {rank,queryTerms,tokens} from './bright-v01.js';
import {discoveryTerms} from './bright.js';
export const CAPABILITIES = [
 ['arithmetic','arithmetic addition subtraction multiplication division numeric operators'],
 ['remainder','remainder modulo modulus divisibility'],
 ['comparison','comparison equality inequality relational operators greater less'],
 ['branching','conditional branching if elseif else match'],
 ['iteration','iteration loop while for repeat range iterator'],
 ['functions','function method declaration parameters return'],
 ['numeric_types','integer unsigned signed floating point numeric types'],
 ['boolean','boolean logical operators true false and or not'],
 ['arrays','array sequence vector indexing elements'],
 ['strings','string characters substring concatenation length'],
 ['conversion','conversion cast parse numeric string character'],
 ['formatting','format formatting output padding delimiters'],
 ['sorting','sorting ordering ascending descending comparator'],
 ['aggregation','sum aggregate fold reduce accumulator'],
 ['search','search lookup membership find contains'],
 ['collections','collection list set map dictionary hash'],
 ['mutation','assignment mutable variable update state'],
 ['recursion','recursion recursive base case'],
 ['errors','error exception partial function failure handling'],
 ['objects','class object struct constructor field'],
 ['types','type generic constraint interface trait'],
 ['concurrency','concurrency actor message asynchronous behavior'],
 ['memory','memory reference capability ownership allocation'],
 ['io','input output file stream read write'],
 ['dates','date calendar year month time duration'],
 ['bitwise','bitwise shift mask binary operators'],
 ['mathematics','mathematical theorem proof lemma equation'],
 ['statistics','statistics probability distribution estimation inference'],
 ['causal','causal mechanism cause effect explanation'],
 ['comparison_evidence','comparison contrast differences similarities evidence'],
 ['definition','definition terminology concept classification'],
 ['procedure','procedure method steps instructions implementation'],
 ['empirical','experiment measurement observation empirical results'],
 ['constraints','constraints limitations assumptions boundary conditions'],
 ['relationships','relationship association dependency interaction'],
 ['optimization','optimization efficiency complexity performance'],
 ['examples','example worked solution demonstration'],
 ['physical','physical mechanism force energy material'],
 ['biological','biology organism gene cell physiology'],
 ['economic','economics market incentives price cost'],
 ['psychological','psychology cognition behavior perception'],
 ['environment','environment ecology climate sustainability'],
 ['robotics','robotics control sensor motion actuator'],
 ['security','security authorization authentication permission'],
 ['network','network protocol connection communication'],
 ['data','data representation encoding serialization'],
 ['geometry','geometry spatial distance angle coordinate'],
 ['algebra','algebra equation variable polynomial'],
 ['discrete','discrete combinatorics graph counting'],
 ['calculus','calculus derivative integral limit']
];
export function codeTokens(s){const raw=String(s).replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/([A-Z])([A-Z][a-z])/g,'$1 $2').replace(/_/g,' ');return [...tokens(s),...tokens(raw)];}
export function enhancedDocs(docs){return docs.map(d=>({...d,content:codeTokens(d.content+' '+String(d.id).replace(/[_/.-]/g,' ')).join(' ')}));}
export async function discoverCapabilities(q,jev,log){const questions=Object.fromEntries(CAPABILITIES.map(([id,terms])=>[id,{type:'noul',instructions:`Would knowledge of ${terms} materially help solve the query? Judge required or useful solution capabilities, not shared vocabulary. Evaluate independently.`}]));return jev({query:q},questions,log);}
export function capabilityRank(idx,probs,excluded=[],limit=100){const selected=CAPABILITIES.filter(([id])=>Number.isFinite(probs[id])).sort((a,b)=>probs[b[0]]-probs[a[0]]).slice(0,8).filter(([id])=>probs[id]>=.55);const scores=new Map();for(const [id,terms] of selected){const rows=rank(idx,queryTerms(terms),excluded,limit);rows.forEach((r,i)=>scores.set(r.id,(scores.get(r.id)||0)+probs[id]/(20+i+1)));}return [...scores].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,limit).map(([id,score])=>({id,score}));}
// Facet-style expansion: keep the original query attached to each useful
// capability instead of searching a capability vocabulary in isolation.
// This preserves query intent while giving each retrieval facet its own lane.
export function facetRank(idx,q,probs,excluded=[],limit=100){const selected=CAPABILITIES.filter(([id])=>Number.isFinite(probs[id])).sort((a,b)=>probs[b[0]]-probs[a[0]]).slice(0,8).filter(([id])=>probs[id]>=.55);const base=queryTerms(q),scores=new Map();for(const [id,terms] of selected){const facet=new Map(base);for(const t of tokens(terms))facet.set(t,(facet.get(t)||0)+probs[id]);const rows=rank(idx,facet,excluded,limit);rows.forEach((r,i)=>scores.set(r.id,(scores.get(r.id)||0)+probs[id]/(20+i+1)));}return [...scores].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,limit).map(([id,score])=>({id,score}));}
export function deterministicFacetRank(idx,q,excluded=[],limit=100){const base=rank(idx,queryTerms(q),excluded,Math.min(100,limit)),terms=discoveryTerms(idx,q,base).slice(0,12),scores=new Map();for(const term of terms){const facet=queryTerms(q);facet.set(term,(facet.get(term)||0)+1);for(const r of rank(idx,facet,excluded,limit))scores.set(r.id,(scores.get(r.id)||0)+r.score);}return [...scores].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,limit).map(([id,score])=>({id,score}));}
export function tunedFacetRank(idx,q,excluded=[],limit=100){const base=rank(idx,queryTerms(q),excluded,Math.min(100,limit)),terms=discoveryTerms(idx,q,base,{minTermLength:5,minDf:3,maxDfRatio:.15,maxTerms:8}),scores=new Map();for(const term of terms){const facet=queryTerms(q);facet.set(term,(facet.get(term)||0)+1);for(const r of rank(idx,facet,excluded,limit))scores.set(r.id,(scores.get(r.id)||0)+r.score);}return [...scores].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,limit).map(([id,score])=>({id,score}));}
export function filteredFacetRank(idx,q,excluded=[],limit=100){const base=rank(idx,queryTerms(q),excluded,Math.min(100,limit)),terms=discoveryTerms(idx,q,base).filter(term=>term.length>=5&&(idx.postings.get(term)?.length||0)>=3).slice(0,6),scores=new Map();for(const term of terms){const facet=queryTerms(q);facet.set(term,(facet.get(term)||0)+1);for(const r of rank(idx,facet,excluded,limit))scores.set(r.id,(scores.get(r.id)||0)+r.score);}return [...scores].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,limit).map(([id,score])=>({id,score}));}
export function protectedMerge(base,channels,extra=100){const out=[...base],seen=new Set(base.map(r=>r.id));let added=0;for(let i=0;added<extra&&i<Math.max(0,...channels.map(c=>c.length));i++){for(const c of channels){const r=c[i];if(r&&!seen.has(r.id)&&added<extra){seen.add(r.id);out.push(r);added++;}}}return out;}
