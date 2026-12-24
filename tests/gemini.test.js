'use strict';

const assert = require('node:assert/strict');

process.env.GEMINI_API_KEY = 'test-key';
process.env.GEMINI_MODELS = 'first,second';
const { GEMINI_MODEL, GEMINI_MODELS, askGemini, classifyGeminiError } = require('../features/gemini');

const asked = [];
global.fetch = async url => {
  const model = url.match(/models\/([^:]+):/)[1];
  asked.push(model);
  return model === 'first'
    ? Response.json({ error: { message: 'Quota exceeded, retry in 30s', status: 'RESOURCE_EXHAUSTED' } }, { status: 429 })
    : Response.json({ candidates: [{ content: { parts: [{ text: ' Wheat   grows. ' + 'word '.repeat(300) }] } }] });
};

(async () => {
  assert.equal(GEMINI_MODEL, 'first');
  assert.deepEqual(GEMINI_MODELS.slice(0, 2), ['first', 'second']);
  const answer = await askGemini('How?', { models: ['first', 'second'] });
  assert.match(answer, /^Wheat grows\. word/);
  assert.match(answer, /\.\.\. \[truncated\]$/);
  assert.ok(answer.length <= 900, 'answers are cut to the default length');
  assert.deepEqual(asked.splice(0), ['first', 'second'], 'a model over its quota is not retried');

  await askGemini('Again?', { models: ['first', 'second'], maxResponseLength: 60 });
  assert.deepEqual(asked, ['second'], 'and it is skipped until its quota is back');

  await assert.rejects(() => askGemini('Third?', { models: ['first'] }), /temporarily rate-limited/);
  assert.equal(classifyGeminiError({ status: 429 }), 'QUOTA');
  assert.equal(classifyGeminiError({ name: 'AbortError' }), 'TIMEOUT');
  assert.equal(classifyGeminiError(new Error('fetch failed')), 'NETWORK');
  console.log('Gemini tests passed.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
