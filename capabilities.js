// Fixed, query-independent capability vocabulary. No benchmark labels or gold IDs.
import {rank,queryTerms,tokens} from './bright-v01.js';
import {discoveryTerms} from './bright.js';
const cmp=(a,b)=>a<b?-1:a>b?1:0;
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
export function codeTokensDedup(s){return [...new Set(codeTokens(s))];}
export function enhancedDocsDedup(docs){return docs.map(d=>({...d,content:codeTokensDedup(d.content+' '+String(d.id).replace(/[_/.-]/g,' ')).join(' ')}));}
export function deterministicCapabilities(q){const qt=new Set(tokens(q)),probs={};for(const [id,terms] of CAPABILITIES){const hits=[...new Set(tokens(terms))].filter(t=>qt.has(t)).length;probs[id]=hits?Math.min(1,.6+.2*(hits-1)):0;}return probs;}
export async function discoverCapabilities(q,jev,log){const questions=Object.fromEntries(CAPABILITIES.map(([id,terms])=>[id,{type:'noul',instructions:`Would knowledge of ${terms} materially help solve the query? Judge required or useful solution capabilities, not shared vocabulary. Evaluate independently.`}]));return jev({query:q},questions,log);}
export function capabilityRank(idx,probs,excluded=[],limit=100){const selected=CAPABILITIES.filter(([id])=>Number.isFinite(probs[id])).sort((a,b)=>probs[b[0]]-probs[a[0]]||cmp(a[0],b[0])).slice(0,8).filter(([id])=>probs[id]>=.55);const scores=new Map();for(const [id,terms] of selected){const rows=rank(idx,queryTerms(terms),excluded,limit);rows.forEach((r,i)=>scores.set(r.id,(scores.get(r.id)||0)+probs[id]/(20+i+1)));}return [...scores].sort((a,b)=>b[1]-a[1]||cmp(a[0],b[0])).slice(0,limit).map(([id,score])=>({id,score}));}
// Facet-style expansion: keep the original query attached to each useful
// capability instead of searching a capability vocabulary in isolation.
// This preserves query intent while giving each retrieval facet its own lane.
export function facetRank(idx,q,probs,excluded=[],limit=100){const selected=CAPABILITIES.filter(([id])=>Number.isFinite(probs[id])).sort((a,b)=>probs[b[0]]-probs[a[0]]||cmp(a[0],b[0])).slice(0,8).filter(([id])=>probs[id]>=.55);const base=queryTerms(q),scores=new Map();for(const [id,terms] of selected){const facet=new Map(base);for(const t of tokens(terms))facet.set(t,(facet.get(t)||0)+probs[id]);const rows=rank(idx,facet,excluded,limit);rows.forEach((r,i)=>scores.set(r.id,(scores.get(r.id)||0)+probs[id]/(20+i+1)));}return [...scores].sort((a,b)=>b[1]-a[1]||cmp(a[0],b[0])).slice(0,limit).map(([id,score])=>({id,score}));}
export function deterministicFacetRank(idx,q,excluded=[],limit=100){const base=rank(idx,queryTerms(q),excluded,Math.min(100,limit)),terms=discoveryTerms(idx,q,base).slice(0,12),scores=new Map();for(const term of terms){const facet=queryTerms(q);facet.set(term,(facet.get(term)||0)+1);for(const r of rank(idx,facet,excluded,limit))scores.set(r.id,(scores.get(r.id)||0)+r.score);}return [...scores].sort((a,b)=>b[1]-a[1]||cmp(a[0],b[0])).slice(0,limit).map(([id,score])=>({id,score}));}
export function tunedFacetRank(idx,q,excluded=[],limit=100){const base=rank(idx,queryTerms(q),excluded,Math.min(100,limit)),terms=discoveryTerms(idx,q,base,{minTermLength:5,minDf:3,maxDfRatio:.15,maxTerms:8}),scores=new Map();for(const term of terms){const facet=queryTerms(q);facet.set(term,(facet.get(term)||0)+1);for(const r of rank(idx,facet,excluded,limit))scores.set(r.id,(scores.get(r.id)||0)+r.score);}return [...scores].sort((a,b)=>b[1]-a[1]||cmp(a[0],b[0])).slice(0,limit).map(([id,score])=>({id,score}));}
export function filteredFacetRank(idx,q,excluded=[],limit=100){const base=rank(idx,queryTerms(q),excluded,Math.min(100,limit)),terms=discoveryTerms(idx,q,base).filter(term=>term.length>=5&&(idx.postings.get(term)?.length||0)>=3).slice(0,6),scores=new Map();for(const term of terms){const facet=queryTerms(q);facet.set(term,(facet.get(term)||0)+1);for(const r of rank(idx,facet,excluded,limit))scores.set(r.id,(scores.get(r.id)||0)+r.score);}return [...scores].sort((a,b)=>b[1]-a[1]||cmp(a[0],b[0])).slice(0,limit).map(([id,score])=>({id,score}));}
export function protectedMerge(base,channels,extra=100){const out=[...base],seen=new Set(base.map(r=>r.id));let added=0;for(let i=0;added<extra&&i<Math.max(0,...channels.map(c=>c.length));i++){for(const c of channels){const r=c[i];if(r&&!seen.has(r.id)&&added<extra){seen.add(r.id);out.push(r);added++;}}}return out;}
// Generic competition-mathematics technique vocabulary (fixed, query-independent;
// built from standard olympiad/AMC technique names, not from benchmark labels).
export const TECHNIQUES = [
 ['mass_points','Mass Points','mass point masses at vertices lever cevian ratio'],
 ['power_of_a_point','Power of a Point','power of a point radical axis secant tangent chord'],
 ['shoelace','Shoelace formula','shoelace formula polygon area coordinates'],
 ['vieta','Vieta formulas','vieta sum and product of roots polynomial coefficients'],
 ['newtons_sums','Newton sums','newton sums power sums of roots symmetric polynomial'],
 ['pie','Inclusion-Exclusion Principle','inclusion exclusion counting union of sets'],
 ['flt','Fermat Little Theorem','fermat little theorem modular exponent prime'],
 ['euclid','Euclidean algorithm','euclidean algorithm greatest common divisor gcd'],
 ['fibonacci','Fibonacci sequence','fibonacci sequence recurrence'],
 ['geometric_series','Geometric series','geometric series common ratio sum'],
 ['binomial_theorem','Binomial Theorem','binomial theorem coefficients expansion'],
 ['logarithms','Properties of logarithms','logarithm log change of base'],
 ['factorial','Factorial and permutations','factorial permutations arrangements'],
 ['balls_urns','Balls and urns','balls and urns distributions counting'],
 ['geometric_probability','Geometric probability','geometric probability area length ratio'],
 ['ptolemy','Ptolemy theorem','ptolemy cyclic quadrilateral diagonals'],
 ['triangle_inequality','Triangle inequality','triangle inequality side lengths'],
 ['picks_theorem','Pick theorem','pick theorem lattice points polygon area'],
 ['coin_problem','Chicken McNugget and Frobenius coin problem','coin denominations frobenius greatest nonrepresentable'],
 ['sfft','Simon favorite factoring trick','simon favorite factoring trick factoring two variables'],
 ['recursive_series','Recursive sequences','recursive sequence recurrence relation'],
 ['central_tendency','Mean median average','central tendency mean median average'],
 ['complex_numbers','Complex numbers','complex numbers roots of unity modulus argument'],
 ['trigonometry','Trigonometry','trigonometry sine cosine tangent angle formula'],
 ['amgm','AM-GM inequality','am gm inequality arithmetic and geometric mean'],
 ['cauchy_schwarz','Cauchy-Schwarz','cauchy schwarz inequality'],
 ['stars_and_bars','Stars and bars','stars and bars compositions counting'],
 ['burnside','Burnside lemma','burnside symmetry orbits counting'],
 ['crt','Chinese Remainder Theorem','chinese remainder theorem moduli'],
 ['modular_arithmetic','Modular arithmetic','modular arithmetic congruence residue'],
 ['divisors','Divisor counting and prime factorization','divisors prime factorization'],
 ['similar_triangles','Similar triangles','similar triangles ratio proportion'],
 ['coordinate_geometry','Coordinate geometry','coordinate geometry lines slopes distance'],
 ['circle_geometry','Inscribed angles and circles','circle inscribed angle chord arc'],
 ['telescoping','Telescoping sum','telescoping sum difference'],
 ['arithmetic_sequence','Arithmetic sequence','arithmetic progression common difference sum'],
 ['conditional_probability','Conditional probability','conditional probability bayes complement'],
 ['expected_value','Expected value','expected value expectation linearity'],
 ['invariants','Invariant and coloring','invariant parity coloring'],
 ['extremal','Construction and extremal example','extremal construction bound example'],
 ['polynomial_remainder','Polynomial division and remainder','polynomial division remainder factor theorem'],
 ['functional_equation','Functional equation','functional equation'],
 ['generating_functions','Generating functions','generating function coefficient'],
 ['graph_counting','Graph and path counting','graph paths walks counting'],
 ['reflection_symmetry','Reflection and symmetry','reflection symmetry folding'],
 ['volume_solids','Volume and surface area','volume surface area solid'],
 ['units_digits','Units digit and last digits','units digit last digit cycle'],
 ['rate_work','Rate and work problems','rate work time proportion'],
 ['circle_equations','Equations of circles and tangents','circle line tangent equation'],
 ['string_counting','Counting sequences and strings','counting sequences strings arrangements'],
 ['inequality_optimization','Inequality optimization','inequality maximum minimum optimize'],
 ['counting_probability','Probability by counting outcomes','probability favorable outcomes counting'],
 ['divisibility_parity','Divisibility and parity','divisibility parity even odd factors']
];
export function deterministicTechniques(q){const qt=new Set(tokens(q)),probs={};for(const [id,name,kw] of TECHNIQUES){const hits=[...new Set(tokens(name+' '+kw))].filter(t=>qt.has(t)).length;probs[id]=hits?Math.min(1,.6+.2*(hits-1)):0;}return probs;}
export async function discoverTechniques(q,jev,log){const questions=Object.fromEntries(TECHNIQUES.map(([id,name,kw],i)=>['t'+i,{type:'noul',instructions:`Would solving the query problem require the mathematical technique ${JSON.stringify(name)} (${kw})? Judge the mathematical method needed, not shared vocabulary. Evaluate independently.`}]));const scores=await jev({query:q},questions,log);const probs={};let ok=0;for(let i=0;i<TECHNIQUES.length;i++){const p=scores&&scores['t'+i];if(Number.isFinite(p)){probs[TECHNIQUES[i][0]]=p;ok++;}else probs[TECHNIQUES[i][0]]=0;}return ok?probs:deterministicTechniques(q);}
export function techniqueRank(idx,q,probs,excluded=[],limit=100,threshold=.25){const selected=TECHNIQUES.filter(([id])=>Number.isFinite(probs[id])).sort((a,b)=>probs[b[0]]-probs[a[0]]||cmp(a[0],b[0])).slice(0,6).filter(([id])=>probs[id]>=threshold);const scores=new Map();for(const [id,name,kw] of selected){const w=probs[id],terms=new Map([...new Set(tokens(name+' '+kw))].map(t=>[t,w]));const rows=rank(idx,terms,excluded,limit);rows.forEach((r,i)=>scores.set(r.id,(scores.get(r.id)||0)+w/(20+i+1)));}return [...scores].sort((a,b)=>b[1]-a[1]||cmp(a[0],b[0])).slice(0,limit).map(([id,score])=>({id,score}));}

