// @tags assistant regression
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { serverRequire } = require('../../helpers/paths.cjs');
serverRequire('ts-node/register/transpile-only');
process.env.AI_API_KEY = 'test-key';
process.env.AI_BASE_URL = 'https://model-test.invalid/compatible-mode/v1';
delete process.env.AI_MODEL;
delete process.env.DEEPSEEK_MODEL;
const { validatedImage, recognizeImage } = require('../../../server/src/modules/assistant/ocr');
const { MODEL } = require('../../../server/src/modules/assistant/model');

test('OCR uses the same flagship model and provider as chat', async t => {
  assert.equal(MODEL, 'qwen4-max');
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'https://model-test.invalid/compatible-mode/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    const body = JSON.parse(options.body);
    assert.equal(body.model, MODEL);
    assert.equal(body.enable_thinking, false);
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '6729' } }] });
  });
  assert.equal(await recognizeImage('test'), '6729');
});

test('OCR only accepts bounded JPEG base64 input, without URLs or data prefixes', () => {
  const bytes = Buffer.concat([Buffer.from([255, 216, 255]), Buffer.alloc(40), Buffer.from([255, 217])]);
  const image = bytes.toString('base64');
  assert.equal(validatedImage(image), image);
  for (const bad of [undefined, null, {}, 42, 'https://example.com', 'data:image/jpeg;base64,' + image,
    image + ' ', image.slice(0, -4), 'a'.repeat(1600004), Buffer.alloc(90).toString('base64')])
    assert.equal(validatedImage(bad), undefined);
});
