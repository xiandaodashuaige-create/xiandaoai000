import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPosterPrompt, generatePosterBackground, isImageSafetyRejection } from '../api/_poster-copy.mjs';

// Shape of the real production rejection for a neck-and-shoulder care poster.
const REJECTED = 'openai_image_400_{"error":{"message":"Your request was rejected by the safety system. safety_violations=[sexual].","type":"AI_APICallError"}}';
const promptFor = (scene) => buildPosterPrompt({ purpose: '肩颈舒缓护理', title: '肩颈舒缓 松一松', scene });

test('a safety rejection retries once with a people-free scene', async () => {
  const prompts = [];
  let notices = 0;
  const result = await generatePosterBackground({
    promptFor,
    onFallback: async () => { notices += 1; },
    generate: async (prompt) => {
      prompts.push(prompt);
      if (prompts.length === 1) throw new Error(REJECTED);
      return { data: 'image' };
    },
  });
  assert.equal(result.data, 'image');
  assert.equal(result.scene, 'still_life');
  assert.equal(prompts.length, 2);
  assert.equal(notices, 1);
  assert.match(prompts[0], /fully covered/);
  assert.match(prompts[1], /No people and no body parts/);
  assert.doesNotMatch(prompts[1], /relaxed adult client/);
  assert.match(prompts[1], /肩颈舒缓护理/);
});

test('a second rejection fails; it never loops', async () => {
  let calls = 0;
  await assert.rejects(generatePosterBackground({ promptFor, generate: async () => { calls += 1; throw new Error(REJECTED); } }), /safety system/);
  assert.equal(calls, 2);
});

test('other failures are not retried', async () => {
  for (const message of ['openai_image_429_rate', 'openai_image_500_x', 'openai_image_400_{"error":{"message":"invalid size"}}', 'openai_image_not_configured']) {
    let calls = 0;
    await assert.rejects(generatePosterBackground({ promptFor, generate: async () => { calls += 1; throw new Error(message); } }));
    assert.equal(calls, 1, message);
    assert.equal(isImageSafetyRejection(message), false, message);
  }
});

test('a normal picture is generated once', async () => {
  let calls = 0;
  const result = await generatePosterBackground({ promptFor, generate: async () => { calls += 1; return { data: 'ok' }; } });
  assert.equal(calls, 1);
  assert.equal(result.scene, 'service');
});
