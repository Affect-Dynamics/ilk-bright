import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {TASKS} from './bright.js';

export const SIGNALS = {
  markdownHeading: /^ {0,3}#{1,6}\s+\S/m,
  setextHeading: /^\S[^\n]*\n(?:={3,}|-{3,})\s*$/m,
  htmlHeading: /<h[1-6](?:\s[^>]*)?>/i,
  markdownBold: /\*\*[^*\n]+\*\*|__[^_\n]+__/,
  htmlEmphasis: /<(?:strong|b|em|i)(?:\s[^>]*)?>/i,
  markdownLink: /\[[^\]\n]+\]\((?:[^()\n]|\([^()\n]*\))+\)/,
  htmlLink: /<a\s[^>]*href\s*=/i,
  markdownList: /^\s{0,3}(?:[-+*]|\d+[.)])\s+\S/m,
  htmlList: /<(?:ul|ol|li)(?:\s[^>]*)?>/i,
  fencedCode: /^\s*`{3,}|^\s*~{3,}/m,
  htmlCode: /<(?:pre|code)(?:\s[^>]*)?>/i,
  markdownTable: /^\s*\|?.+\|.+\n\s*\|?\s*:?-{3,}:?\s*\|/m,
  htmlTable: /<table(?:\s[^>]*)?>/i,
  blockquote: /^\s{0,3}>\s+\S/m,
  latexMath: /\\\(|\\\[|\$\$|\\begin\{(?:equation|align|gather)\}/
};

export function auditDocument(content) {
  if (typeof content !== 'string') throw Error('Document content must be a string');
  return Object.fromEntries(Object.entries(SIGNALS).map(([name, pattern]) => [name, pattern.test(content)]));
}

export function summarizeDocuments(docs, {samplesPerSignal = 3} = {}) {
  const counts = Object.fromEntries(Object.keys(SIGNALS).map(k => [k, 0]));
  const examples = Object.fromEntries(Object.keys(SIGNALS).map(k => [k, []]));
  let any = 0, chars = 0, empty = 0;
  for (const doc of docs) {
    if (doc?.id == null || typeof doc.content !== 'string') throw Error('Invalid document row');
    const flags = auditDocument(doc.content);
    chars += doc.content.length;
    if (!doc.content.trim()) empty++;
    if (Object.values(flags).some(Boolean)) any++;
    for (const [key, found] of Object.entries(flags)) {
      if (!found) continue;
      counts[key]++;
      if (examples[key].length < samplesPerSignal) examples[key].push(String(doc.id));
    }
  }
  const total = docs.length;
  return {documents: total, meanChars: total ? chars / total : 0, empty, anyStructure: any,
    signals: Object.fromEntries(Object.keys(SIGNALS).map(k => [k, {
      documents: counts[k], fraction: total ? counts[k] / total : 0, sampleIds: examples[k]
    }]))};
}

async function* jsonl(file) {
  const {createReadStream} = await import('node:fs');
  let pending = '';
  let lineNumber = 0;
  // Split on LF only. Node readline also splits on Unicode U+2028/U+2029,
  // which can legitimately occur inside JSON string values.
  for await (const chunk of createReadStream(file, {encoding: 'utf8'})) {
    pending += chunk;
    let newline;
    while ((newline = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      lineNumber++;
      if (!line.trim()) continue;
      try { yield JSON.parse(line); }
      catch (error) { throw Error(`${file}:${lineNumber}: ${error.message} (line length ${line.length})`); }
    }
  }
  if (pending.trim()) {
    lineNumber++;
    try { yield JSON.parse(pending); }
    catch (error) { throw Error(`${file}:${lineNumber}: ${error.message} (line length ${pending.length})`); }
  }
}

async function auditFile(file) {
  const counts = Object.fromEntries(Object.keys(SIGNALS).map(k => [k, 0]));
  const examples = Object.fromEntries(Object.keys(SIGNALS).map(k => [k, []]));
  let total = 0, chars = 0, empty = 0, any = 0;
  for await (const doc of jsonl(file)) {
    if (doc?.id == null || typeof doc.content !== 'string') throw Error('Invalid document row in ' + file);
    total++; chars += doc.content.length;
    if (!doc.content.trim()) empty++;
    const flags = auditDocument(doc.content);
    if (Object.values(flags).some(Boolean)) any++;
    for (const [key, found] of Object.entries(flags)) if (found) {
      counts[key]++;
      if (examples[key].length < 3) examples[key].push(String(doc.id));
    }
  }
  return {documents: total, meanChars: total ? chars / total : 0, empty, anyStructure: any,
    signals: Object.fromEntries(Object.keys(SIGNALS).map(k => [k, {
      documents: counts[k], fraction: total ? counts[k] / total : 0, sampleIds: examples[k]
    }]))};
}

async function main() {
  const {values} = parseArgs({options: {
    cache: {type: 'string', default: 'data'},
    out: {type: 'string', default: 'structure-audit.json'},
    tasks: {type: 'string'}
  }});
  const tasks = values.tasks ? values.tasks.split(',') : TASKS;
  if (!tasks.length || new Set(tasks).size !== tasks.length || tasks.some(t => !TASKS.includes(t))) throw Error('Invalid tasks');
  const report = {schemaVersion: 1, methodology: 'Regex-based prevalence audit; signals may include false positives; no relevance labels or model calls.', datasets: {}};
  try { const previous = JSON.parse(await fs.readFile(values.out, 'utf8')); if (previous.schemaVersion === 1 && previous.datasets) report.datasets = previous.datasets; } catch {}
  for (const task of tasks) {
    if (report.datasets[task]) { console.log(task, 'already audited; skipping'); continue; }
    const file = path.join(values.cache, task + '-documents.jsonl');
    try { await fs.access(file); } catch { throw Error('Missing ' + file + '. Run: node bulk.js --task ' + task + ' --cache ' + values.cache); }
    report.datasets[task] = await auditFile(file);
    await fs.writeFile(values.out, JSON.stringify(report, null, 2) + '\n');
    console.log(task, report.datasets[task].documents, 'documents;', report.datasets[task].anyStructure, 'with detected structure');
  }
  console.log('Wrote', values.out);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main().catch(e => {console.error(e.message); process.exitCode = 1;});
