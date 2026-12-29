import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ffmpegPath from 'ffmpeg-static';
import { spawnSync } from 'node:child_process';
import { buildTimeline } from '../api/_viral-compose.mjs';
import {
  applyWordReplacement,
  flowVideo,
  normalizeVoiceText,
  switchSegmentToNonPresenterVisuals,
  verifyVoiceLine,
} from '../worker/flow/studio5.mjs';
import { brandOf, orderToJob } from '../worker/flow/flow-worker.mjs';
import { customerKey, memoryOf } from '../worker/flow/customer.mjs';

const P = { kind: 'presenter' };
const make = (args) => {
  const done = spawnSync(ffmpegPath, ['-y', '-v', 'error', ...args]);
  assert.equal(done.status, 0, String(done.stderr));
};

function makePlan({
  brandName = '鹿联',
  offerType = 'software',
  lines = [
    '老板们看过来，鹿联AI员工，帮你把店里广告都做好。',
    '做素材花时间，投广告要学，老板一个人真忙不过来。',
    '鹿联AI员工帮你做素材，写文案，还配好投放人群。',
    '要客人，一句话就够了，剩下的事交给鹿联来做就行。',
  ],
  ctaSpoken = '如果你也想要客人，WhatsApp发666给我。',
  broll = { b1: 'mirror', b2: 'tweezers', b3: 'blink' },
  presenterOnly = false,
} = {}) {
  const makeSeg = (line, index) => {
    const parts = line.split(/[，。]/u).filter(Boolean);
    return {
      setting: 'office',
      mood: 'confident',
      line,
      beats: parts.map((text, order) => ({
        text,
        big: order === parts.length - 1 && text.length >= 4 ? [text.slice(0, 2), text.slice(2)] : null,
        visual: presenterOnly
          ? P
          : order === 1 && broll[`b${index + 1}`]
            ? { kind: 'broll', id: `b${index + 1}` }
            : P,
      })),
    };
  };
  return {
    offerType,
    brand: brandName ? { name: brandName, say: 'lu lian' } : undefined,
    people: 'Malaysian Chinese women',
    presenter: '28-year-old Malaysian Chinese woman',
    topLine: ['鹿联AI', '广告员工'],
    cover: { line1: '老板省心', line2: '少走弯路', sub: 'AI广告员工', badge: '鹿联' },
    segments: lines.map((line, index) => makeSeg(line, index)),
    broll,
    cta: { spoken: ctaSpoken, line1: '想要更多客人', line2: '马上联系我们', button: 'WhatsApp发666', sub: '先问清楚' },
  };
}

async function setupFixture({ planObj = makePlan(), overrides = {} } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'issue-5651-'));
  const talk = path.join(root, 'talk.mp4');
  const voice = path.join(root, 'voice.wav');
  const silent = path.join(root, 'silent.wav');
  make([
    '-f', 'lavfi', '-i', 'color=c=0x808080:s=180x320:r=30:d=4',
    '-f', 'lavfi', '-i', "sine=f=440:d=4,volume='if(between(t,1.2,1.6)+between(t,2.3,2.7)+gt(t,3.6),0,1)':eval=frame",
    '-shortest', talk,
  ]);
  make(['-f', 'lavfi', '-i', "sine=f=440:d=2,volume='if(between(t,0.8,1.1),0,1)':eval=frame", voice]);
  make(['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono:d=1', silent]);

  const shots = [];
  const voiceCalls = [];
  const scoreCalls = [];
  const copyShot = async () => {
    const id = shots.length;
    const file = path.join(root, `shot-${id}.mp4`);
    await writeFile(file, Buffer.concat([await readFile(talk), Buffer.from(`\0\0\0\x0cfree${String(id).padStart(4, '0')}`, 'latin1')]));
    return file;
  };
  const tools = {
    ask: async ({ prompt }) => (prompt.includes('INVENTED FACTS') ? { unsupported: [] } : structuredClone(planObj)),
    shoot: async (prompt, _folder, options) => {
      shots.push({ prompt, ...options });
      return { status: 'DONE', file: await copyShot(), chatUrl: 'chat', approvals: [{ points: 5 }] };
    },
    score: async (_clip, line, folder) => {
      scoreCalls.push({ line, folder });
      return { score: 0.96, heard: line };
    },
    voice: async (text, output, opts) => {
      voiceCalls.push({ text, output, opts });
      await writeFile(output, await readFile(voice));
      return 'clone';
    },
    music: async () => voice,
    ...overrides,
  };
  return { root, output: path.join(root, 'out'), tools, shots, voiceCalls, scoreCalls, talk, voice, silent, planObj };
}

const quiet = { log: () => {} };

test('AC5: normalizeVoiceText and verifyVoiceLine accept spaced AI/WhatsApp and brand name without false retake', async () => {
  assert.equal(normalizeVoiceText('老人们看过来 a i 员工联系 Whats App 发 666'), '老人们看过来ai员工联系whatsapp发666');
  const verdict = await verifyVoiceLine('clip.mp4', '老板们看过来，WhatsApp联系鹿联AI员工', {
    brand: '鹿联',
    scoreFn: async () => ({ score: 0.91, heard: '老板们看过来 whats app 联系鹿聯 a i 员工' }),
  });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.brandCheck, 'PASSED');
  assert.deepEqual(verdict.missingTerms, []);
});

test('AC8b: score >= 0.85 but "AI员工" misheard as "AI人工" fails verification', async () => {
  const verdict = await verifyVoiceLine('clip.mp4', '鹿联AI员工帮我做了一套广告，太省事了，给你们看一下。', {
    brand: '鹿联',
    scoreFn: async () => ({ score: 0.91, heard: '鹿联 a i 人工帮我做了一套广告太省事了给你们看一下' }),
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'TERM_MISMATCH');
  assert.ok(verdict.missingTerms.includes('AI员工'));
});

test('AC12: missing, empty heard, or numeric-only voice result fails closed as unverified', async () => {
  const missingHeard = await verifyVoiceLine('clip.mp4', '测试台词', {
    brand: '鹿联',
    scoreFn: async () => ({ score: 0.95 }),
  });
  assert.equal(missingHeard.ok, false);
  assert.equal(missingHeard.unverified, true);
  assert.equal(missingHeard.reason, 'NO_HEARD');

  const emptyHeard = await verifyVoiceLine('clip.mp4', '测试台词', {
    brand: '鹿联',
    scoreFn: async () => ({ score: 0.95, heard: '   ' }),
  });
  assert.equal(emptyHeard.ok, false);
  assert.equal(emptyHeard.unverified, true);
  assert.equal(emptyHeard.reason, 'NO_HEARD');

  const numericOnly = await verifyVoiceLine('clip.mp4', '鹿联AI员工，点击下方WhatsApp请发666', {
    brand: '鹿联',
    scoreFn: async () => 0.96,
  });
  assert.equal(numericOnly.ok, false);
  assert.equal(numericOnly.unverified, true);
  assert.equal(numericOnly.reason, 'NO_HEARD');
  assert.equal(numericOnly.heard, '');
});

test('AC9b: CTA digit code uses digit boundaries so expected 666 rejects 6666 and 六六六六', async () => {
  const extraDigit = await verifyVoiceLine('clip.mp4', '点击下方WhatsApp请发666', {
    brand: '鹿联',
    scoreFn: async () => ({ score: 0.96, heard: '点击下方 whatsapp 请发 6666' }),
  });
  assert.equal(extraDigit.ok, false);
  assert.equal(extraDigit.reason, 'TERM_MISMATCH');
  assert.ok(extraDigit.missingTerms.includes('666'));

  const misreadPhone = await verifyVoiceLine('clip.mp4', 'WhatsApp联系 012-345 6789 预约美睫', {
    brand: '鹿联',
    scoreFn: async () => ({ score: 0.96, heard: 'whatsapp 联系 012 345 6788 预约美睫' }),
  });
  assert.equal(misreadPhone.ok, false);
  assert.equal(misreadPhone.reason, 'TERM_MISMATCH');
  assert.ok(misreadPhone.missingTerms.includes('0123456789'));

  const exactPhone = await verifyVoiceLine('clip.mp4', 'WhatsApp联系 012-345 6789 预约美睫', {
    brand: '鹿联',
    scoreFn: async () => ({ score: 0.96, heard: 'whatsapp 联系 012-345 6789 预约美睫' }),
  });
  assert.equal(exactPhone.ok, true);
  assert.deepEqual(exactPhone.missingTerms, []);

  const extraZhDigit = await verifyVoiceLine('clip.mp4', '点击下方WhatsApp请发666', {
    brand: '鹿联',
    scoreFn: async () => ({ score: 0.96, heard: '点击下方 whatsapp 请发 六六六六' }),
  });
  assert.equal(extraZhDigit.ok, false);
  assert.equal(extraZhDigit.reason, 'TERM_MISMATCH');
  assert.ok(extraZhDigit.missingTerms.includes('666'));

  const exactDigit = await verifyVoiceLine('clip.mp4', '点击下方WhatsApp请发666', {
    brand: '鹿联',
    scoreFn: async () => ({ score: 0.96, heard: '点击下方 whatsapp 请发 666' }),
  });
  assert.equal(exactDigit.ok, true);
  assert.deepEqual(exactDigit.missingTerms, []);
});

test('AC1: first take 0.09, retake 0.96 with brand & terms hit uses retake with no qaNote warning', { timeout: 240_000 }, async () => {
  let a4Calls = 0;
  const fx = await setupFixture({
    overrides: {
      score: async (_clip, line, folder) => {
        if (folder.endsWith('A4')) {
          a4Calls += 1;
          if (a4Calls === 1) return { score: 0.09, heard: '少一点手忙脚热你可以安心服务好眼前的客人心里也踏实' };
          return { score: 0.96, heard: line };
        }
        return { score: 0.96, heard: line };
      },
    },
  });
  const manifest = await flowVideo({ brief: '产品：AI广告员工，WhatsApp发666', presenterTier: 'lite' }, fx.output, fx.tools, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.equal(a4Calls, 2);
  assert.equal(manifest.voiceScores[3], 0.96);
  assert.equal(manifest.qaNote, undefined);
});

test('AC2: 3 takes below 0.85 falls back to verified tools.voice, switches visuals off presenter, and discloses', { timeout: 240_000 }, async () => {
  let a2ClipCalls = 0;
  const fx = await setupFixture({
    overrides: {
      score: async (_clip, line, folder) => {
        if (folder.endsWith('A2')) {
          a2ClipCalls += 1;
          return { score: 0.42, heard: '完全念偏的台词' };
        }
        return { score: 0.96, heard: line };
      },
    },
  });
  const manifest = await flowVideo({ brief: '产品：AI广告员工，WhatsApp发666', presenterTier: 'lite' }, fx.output, fx.tools, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.equal(a2ClipCalls, 3);
  assert.ok(fx.voiceCalls.some((call) => call.output.endsWith('A2-voice.wav')));
  assert.match(manifest.qaNote, /第 2 句已改用配音/);
  const savedPlan = JSON.parse(await readFile(path.join(fx.output, 'plan.json'), 'utf8'));
  assert.ok(savedPlan.segments[1].beats.every((beat) => beat.visual.kind !== 'presenter'));
});

test('AC3: 3 low takes + voiceover fails/rejected or no replacement visual marks order FAILED and never DONE', { timeout: 240_000 }, async () => {
  // Case 3a: voiceover itself fails verification
  const fxFailVoice = await setupFixture({
    overrides: {
      score: async (_clip, line, folder) => {
        if (folder.endsWith('A2') || folder.endsWith('A2-voice')) return { score: 0.3, heard: '还是念错了' };
        return { score: 0.96, heard: line };
      },
    },
  });
  const resVoice = await flowVideo({ brief: '产品：AI广告员工，WhatsApp发666', presenterTier: 'lite' }, fxFailVoice.output, fxFailVoice.tools, quiet);
  assert.equal(resVoice.status, 'FAILED');
  assert.equal(resVoice.deliverable, undefined);
  assert.match(resVoice.stage, /第 2 句口播没做好.*请修改台词后重做/);

  // Case 3b: no non-presenter visual available (service + broll filming failed + presenter-only beats)
  const noVisualPlan = makePlan({ offerType: 'service', presenterOnly: true });
  assert.equal(switchSegmentToNonPresenterVisuals(noVisualPlan.segments[0], noVisualPlan, {}), false);
  const fxNoVisual = await setupFixture({
    planObj: noVisualPlan,
    overrides: {
      shoot: async (prompt, folder, options) => {
        if (/只要画面和现场环境声/.test(prompt)) return { status: 'FAILED', error: { code: 'GEN_FAILED', message: 'broll failed' } };
        const id = Math.random().toString(36).slice(2, 8);
        const file = path.join(folder, `shot-${id}.mp4`);
        await mkdir(folder, { recursive: true });
        await writeFile(file, Buffer.concat([await readFile(fxFailVoice.talk), Buffer.from(`\0\0\0\x0cfree${id.padEnd(4, '0').slice(0, 4)}`, 'latin1')]));
        return { status: 'DONE', file, chatUrl: 'chat', approvals: [{ points: 5 }] };
      },
      score: async (_clip, line, folder) => {
        if (folder.endsWith('A2')) return { score: 0.2, heard: '念错' };
        return { score: 0.96, heard: line };
      },
    },
  });
  const resNoVisual = await flowVideo({ brief: '产品：美睫服务，WhatsApp发666', presenterTier: 'lite' }, fxNoVisual.output, fxNoVisual.tools, quiet);
  assert.equal(resNoVisual.status, 'FAILED');
  assert.equal(resNoVisual.deliverable, undefined);
  assert.match(resNoVisual.stage, /第 2 句口播没做好.*请修改台词后重做/);
});

test('AC4: when points reach maxPoints, stops retaking and falls back directly to verified voiceover', { timeout: 240_000 }, async () => {
  let a2ClipCalls = 0;
  // 4 presenter clips (20 pts) + 3 broll clips (15 pts) = 35 pts; maxPoints = 40 leaves 5 < POINTS.lite (7)
  const fx = await setupFixture({
    overrides: {
      score: async (_clip, line, folder) => {
        if (folder.endsWith('A2')) {
          a2ClipCalls += 1;
          return { score: 0.35, heard: '念错了' };
        }
        return { score: 0.96, heard: line };
      },
    },
  });
  const manifest = await flowVideo({ brief: '产品：AI广告员工，WhatsApp发666', presenterTier: 'lite', maxPoints: 40 }, fx.output, fx.tools, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.equal(a2ClipCalls, 1, 'must not retake when maxPoints reached');
  assert.ok(fx.voiceCalls.some((call) => call.output.endsWith('A2-voice.wav')));
  assert.match(manifest.qaNote, /第 2 句已改用配音/);
});

test('AC6: revision order re-verifies reused clips against current line instead of blindly trusting old voiceScores', { timeout: 240_000 }, async () => {
  const fx = await setupFixture();
  const prevDir = path.join(fx.root, 'prev');
  await mkdir(path.join(prevDir, 'A1'), { recursive: true });
  const oldPlan = structuredClone(fx.planObj);
  await writeFile(path.join(prevDir, 'plan.json'), JSON.stringify(oldPlan, null, 2));
  await writeFile(path.join(prevDir, 'manifest.json'), JSON.stringify({ status: 'DONE', customer: 'c1', voiceScores: [0.99, 0.99, 0.99, 0.99] }));
  const reusedFile = path.join(prevDir, 'A1', 'old.mp4');
  await writeFile(reusedFile, await readFile(fx.talk));
  // Match exact lite presenterText prompt so kept.has(...) hits
  const { presenterText } = await import('../worker/flow/studio5.mjs');
  await writeFile(path.join(prevDir, 'A1', 'clip.json'), JSON.stringify({
    prompt: presenterText(oldPlan, oldPlan.segments[0], true),
    file: reusedFile,
    points: 5,
    hash: 'old-a1-hash',
  }));

  let a1Checks = 0;
  const manifest = await flowVideo(
    { brief: '产品：AI广告员工，WhatsApp发666', customer: 'c1', presenterTier: 'lite', previous: prevDir, plan: oldPlan },
    fx.output,
    {
      ...fx.tools,
      score: async (_clip, line, folder) => {
        if (folder.endsWith('A1')) {
          a1Checks += 1;
          if (a1Checks === 1) return { score: 0.4, heard: '旧片段其实念错了' };
          return { score: 0.95, heard: line };
        }
        return { score: 0.95, heard: line };
      },
    },
    quiet,
  );
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.equal(a1Checks, 2, 'reused clip must be re-verified and retaken when it fails');
  assert.equal(manifest.voiceScores[0], 0.95);
});

test('AC7: missing/errored/timed-out checker fails closed with FAILED and 未完成口播核验', { timeout: 240_000 }, async () => {
  const fxNull = await setupFixture({
    overrides: { score: async () => null },
  });
  const resNull = await flowVideo({ brief: '产品：AI广告员工，WhatsApp发666', presenterTier: 'lite' }, fxNull.output, fxNull.tools, quiet);
  assert.equal(resNull.status, 'FAILED');
  assert.equal(resNull.deliverable, undefined);
  assert.match(resNull.stage, /未完成口播核验/);

  const fxThrow = await setupFixture({
    overrides: {
      score: async (_clip, line, folder) => {
        if (folder.endsWith('A1')) throw new Error('ETIMEDOUT');
        return { score: 0.96, heard: line };
      },
    },
  });
  const resThrow = await flowVideo({ brief: '产品：AI广告员工，WhatsApp发666', presenterTier: 'lite' }, fxThrow.output, fxThrow.tools, quiet);
  assert.equal(resThrow.status, 'FAILED');
  assert.equal(resThrow.deliverable, undefined);
  assert.match(resThrow.stage, /未完成口播核验/);
});

test('AC8a & AC10: orderToJob entry with string brief (no job.brand) uses plan.brand.name; 2x brand heard only 1x fails and discloses 品牌名没念清', { timeout: 240_000 }, async () => {
  const memRoot = await mkdtemp(path.join(os.tmpdir(), 'mem-5651-'));
  const customer = customerKey('tenant-1', 'project-1');
  const memory = memoryOf(memRoot, customer);
  const order = {
    id: '10000000-0000-4000-8000-000000000000',
    brief: '产品/服务：广告投放AI员工，帮老板省心做广告，WhatsApp发666',
    external_tenant_id: 'tenant-1',
    external_project_id: 'project-1',
  };
  assert.equal(brandOf(order), '');
  const realJob = await orderToJob(order, memory, customer);
  assert.equal(typeof realJob.brief, 'string');
  assert.equal(realJob.brand, undefined);

  const twoBrandPlan = makePlan({
    brandName: '鹿联',
    lines: [
      '鹿联AI员工帮你做广告，剩下的事，交给鹿联来做就行。',
      '做素材花时间，投广告要学，老板一个人真忙不过来。',
      '一步出图写文案，不用自己熬夜，老板现在轻松很多。',
      '要客人，一句话就够了，你安心把店里的生意都做好。',
    ],
  });
  const fx = await setupFixture({
    planObj: twoBrandPlan,
    overrides: {
      score: async (_clip, line, folder) => {
        if (folder.endsWith('A1')) {
          // Score >= 0.85, but 鹿联 appears twice in line and only once in heard!
          return { score: 0.91, heard: '鹿联 a i 员工帮你做广告剩下的交给柏联来做' };
        }
        return { score: 0.96, heard: line };
      },
    },
  });
  const manifest = await flowVideo(realJob, fx.output, fx.tools, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.ok(fx.voiceCalls.some((call) => call.output.endsWith('A1-voice.wav')));
  assert.match(manifest.qaNote, /品牌名没念清/);
  assert.doesNotMatch(manifest.qaNote, /个别字可能不够清楚/);
});

test('AC9: CTA spoken is verified and included in captions; missing 666 retries once and fails order if still missing', { timeout: 240_000 }, async () => {
  // 9a: buildTimeline includes cta.spoken in captions
  const p = makePlan();
  const dummyTakes = p.segments.map((seg) => ({
    beats: seg.beats.map((b, i) => ({ ...b, start: i * 1, end: (i + 1) * 1 })),
  }));
  const timeline = buildTimeline(p, dummyTakes, 2);
  assert.ok(timeline.captions.some((c) => c.text === p.cta.spoken && c.isCta === true));

  // 9b: CTA missing "666" retries once and fails order if retry also misses "666"
  let ctaScoreCount = 0;
  const fxFail = await setupFixture({
    overrides: {
      score: async (_clip, line, folder) => {
        if (folder.endsWith('cta') || folder.endsWith('cta-retry')) {
          ctaScoreCount += 1;
          return { score: 0.91, heard: '如果你也想要客人 whats app 发给我' };
        }
        return { score: 0.96, heard: line };
      },
    },
  });
  const manifestFail = await flowVideo({ brief: '产品：AI广告员工，WhatsApp发666', presenterTier: 'lite' }, fxFail.output, fxFail.tools, quiet);
  assert.equal(manifestFail.status, 'FAILED');
  assert.equal(manifestFail.deliverable, undefined);
  assert.equal(ctaScoreCount, 2, 'CTA must be verified initially and retried once');
  assert.match(manifestFail.stage, /结尾行动句口播没做好/);
});

test('AC11: easy-word replacement (人群 -> 客人) syncs plan.json, segments[i].line, overlay.ass captions, and qaNote', { timeout: 240_000 }, async () => {
  const seg = makePlan().segments[2];
  assert.ok(seg.line.includes('投放人群'));
  const sub = applyWordReplacement(seg);
  assert.deepEqual(sub, { from: '投放人群', to: '投放客人' });
  assert.ok(seg.line.includes('投放客人') && !seg.line.includes('投放人群'));
  assert.ok(seg.beats.some((b) => b.text.includes('投放客人')));
  assert.ok(seg.beats.every((b) => !b.text.includes('投放人群')));

  let a3Calls = 0;
  const fx = await setupFixture({
    overrides: {
      score: async (_clip, line, folder) => {
        if (folder.endsWith('A3')) {
          a3Calls += 1;
          if (a3Calls === 1) return { score: 0.45, heard: '配好投放人裙' };
          return { score: 0.96, heard: line };
        }
        return { score: 0.96, heard: line };
      },
    },
  });
  const manifest = await flowVideo({ brief: '产品：AI广告员工，WhatsApp发666', presenterTier: 'lite' }, fx.output, fx.tools, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  const savedPlan = JSON.parse(await readFile(path.join(fx.output, 'plan.json'), 'utf8'));
  const ass = await readFile(path.join(fx.output, 'overlay.ass'), 'utf8');
  assert.ok(savedPlan.segments[2].line.includes('投放客人'));
  assert.ok(!savedPlan.segments[2].line.includes('投放人群'));
  assert.ok(ass.includes('投放客人'));
  assert.ok(!ass.includes('投放人群'));
  assert.match(manifest.qaNote, /「投放人群」改为「投放客人」.*字幕已同步/);
});

test('AC13: word replacement + retake still < 0.85 falls back to voiceover using final line across all 5 places; failed voiceover -> FAILED', { timeout: 240_000 }, async () => {
  // 13a: voiceover passes with final line (投放客人)
  const fxPass = await setupFixture({
    overrides: {
      score: async (_clip, line, folder) => {
        if (folder.endsWith('A3')) return { score: 0.4, heard: '念错了' };
        if (folder.endsWith('A3-voice')) {
          assert.ok(line.includes('投放客人') && !line.includes('投放人群'), 'verifyVoiceLine must verify final line');
          return { score: 0.97, heard: line };
        }
        return { score: 0.96, heard: line };
      },
    },
  });
  const manifest = await flowVideo({ brief: '产品：AI广告员工，WhatsApp发666', presenterTier: 'lite' }, fxPass.output, fxPass.tools, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  const a3Voice = fxPass.voiceCalls.find((c) => c.output.endsWith('A3-voice.wav'));
  assert.ok(a3Voice, 'tools.voice must be called for A3');
  assert.ok(a3Voice.text.includes('投放客人') && !a3Voice.text.includes('投放人群'), 'tools.voice must speak final line');
  const savedPlan = JSON.parse(await readFile(path.join(fxPass.output, 'plan.json'), 'utf8'));
  const ass = await readFile(path.join(fxPass.output, 'overlay.ass'), 'utf8');
  assert.ok(savedPlan.segments[2].line.includes('投放客人') && !savedPlan.segments[2].line.includes('投放人群'));
  assert.ok(ass.includes('投放客人') && !ass.includes('投放人群'));
  assert.match(manifest.qaNote, /第 3 句.*已改用配音.*「投放人群」改为「投放客人」.*字幕已同步/);

  // 13b: voiceover on final line still fails -> FAILED, never DONE
  const fxFail = await setupFixture({
    overrides: {
      score: async (_clip, line, folder) => {
        if (folder.endsWith('A3') || folder.endsWith('A3-voice')) return { score: 0.35, heard: '还是错' };
        return { score: 0.96, heard: line };
      },
    },
  });
  const failed = await flowVideo({ brief: '产品：AI广告员工，WhatsApp发666', presenterTier: 'lite' }, fxFail.output, fxFail.tools, quiet);
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.deliverable, undefined);
  assert.match(failed.stage, /第 3 句口播没做好.*请修改台词后重做/);
});
