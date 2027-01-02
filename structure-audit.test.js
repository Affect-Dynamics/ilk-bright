import test from 'node:test';
import assert from 'node:assert/strict';
import {auditDocument, summarizeDocuments} from './structure-audit.js';

test('recognizes common Markdown and HTML structure', () => {
  const flags = auditDocument('# Heading\n**important** [reference](https://example.org)\n- item\n\n```js\nconst x=1\n```\n<h2>Other</h2>');
  for (const key of ['markdownHeading', 'markdownBold', 'markdownLink', 'markdownList', 'fencedCode', 'htmlHeading'])
    assert.equal(flags[key], true, key);
});

test('plain text is not treated as structured', () => {
  assert.equal(Object.values(auditDocument('ordinary paragraph without markup')).some(Boolean), false);
});

test('reports prevalence by document, not occurrence', () => {
  const result = summarizeDocuments([
    {id: 'a', content: '# One\n## Two'},
    {id: 'b', content: 'plain text'},
    {id: 'c', content: '**bold**'}
  ]);
  assert.equal(result.documents, 3);
  assert.equal(result.anyStructure, 2);
  assert.equal(result.signals.markdownHeading.documents, 1);
  assert.equal(result.signals.markdownHeading.fraction, 1 / 3);
  assert.deepEqual(result.signals.markdownHeading.sampleIds, ['a']);
});
