import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] || 'round-two-nojev');
const arms = ['bm25_100', 'bm25_200', 'lexical', 'facets', 'tuned_facets'];
const files = fs.readdirSync(root).map(task => path.join(root, task, `${task}-isolation-summary.json`)).filter(fs.existsSync);
const rows = files.map(file => JSON.parse(fs.readFileSync(file, 'utf8')));
if (!rows.length) throw Error(`No isolation summaries found in ${root}`);
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const report = {
  mode: 'offline',
  datasets: rows.length,
  queries: rows.reduce((sum, row) => sum + row.queries, 0),
  macro: Object.fromEntries(arms.map(arm => [arm, Object.fromEntries(
    ['ndcg10', 'recall100', 'mrr100'].map(metric => [metric, mean(rows.map(row => row.arms[arm][metric]))])
  )])),
  datasetsByArm: Object.fromEntries(rows.map(row => [row.config.task, Object.fromEntries(
    arms.map(arm => [arm, row.arms[arm].ndcg10])
  )]))
};
const output = path.join(root, 'offline-summary.json');
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
