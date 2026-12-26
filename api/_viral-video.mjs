// Full short-video engine on the owner's Gemini key (#4775): plan, shoot,
// check every spoken take, then edit into one finished ad. Off by default.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { composeMusic, generateShot, geminiConfigured, listen, speak } from './_gemini-media.mjs';
import { beatTimes, brollPrompt, coverPrompt, makePlan, plain, presenterPrompt, secondsFor, speechProblem } from './_viral-plan.mjs';
import { composeAd, run } from './_viral-compose.mjs';

export const fullVideoEnabled = (env = process.env) => String(env.GEMINI_FULL_VIDEO_ENABLED || '').toLowerCase() === 'true' && geminiConfigured(env);
const MUSIC = '30 second instrumental background track for a fast short-video ad: energetic, confident, punchy drums, bright synth plucks, 128 BPM, strong hit in the first second, no vocals.';

const LASTING = new Set(['gemini_billing', 'gemini_daily_limit', 'gemini_key_rejected', 'gemini_not_configured']);
async function upTo(attempts, work) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await work(); } catch (error) { if (attempt >= attempts || LASTING.has(error.message)) throw error; }
  }
}

async function inBatches(items, size, work) {
  const queue = [...items];
  const results = [];
  let failed = null;
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length && !failed) {
      const item = queue.shift();
      try { results.push(await work(item)); } catch (error) { failed ??= error; }
    }
  }));
  if (failed) throw failed;
  return results;
}

/** Keeps the spend of one job bounded and written down, also when it fails. */
export function createLedger(env = process.env) {
  const limit = Number(env.GEMINI_VIDEO_MAX_SECONDS) || 75;
  const usdPerMillion = Number(env.GEMINI_VIDEO_USD_PER_MILLION_TOKENS) || null;
  const shots = [];
  let reserved = 0;
  return {
    shots,
    reserve(seconds) {
      if (reserved + seconds > limit) throw new Error('viral_shot_budget_reached');
      reserved += seconds;
    },
    release(seconds) { reserved -= seconds; },
    record(entry) { shots.push(entry); },
    summary() {
      const videoTokens = shots.reduce((sum, shot) => sum + (shot.videoTokens ?? 0), 0);
      const complete = shots.every((shot) => Number.isFinite(shot.videoTokens));
      return {
        shotSeconds: shots.reduce((sum, shot) => sum + shot.seconds, 0), videoTokens,
        // Without a configured rate or with missing usage the cost is unknown,
        // never zero, so billing can not mistake it for a free video.
        videoCostUsd: usdPerMillion && complete ? Number(((videoTokens * usdPerMillion) / 1e6).toFixed(4)) : null,
      };
    },
  };
}

export async function renderFullVideo(job, _inputs, onProgress = async () => {}, options = {}) {
  const env = options.mediaEnv || process.env;
  const api = { makePlan, generateShot, listen, speak, composeMusic, composeAd, still: null, ...options.api };
  const call = { env, fetcher: options.fetcher ?? fetch };
  const workdir = path.join('/tmp', `video-${job.id}`, 'viral');
  await rm(workdir, { recursive: true, force: true });
  await mkdir(workdir, { recursive: true });
  const pause = options.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const ledger = createLedger(env);
  const save = async (name, data) => { const file = path.join(workdir, name); await writeFile(file, data); return file; };

  const shoot = async (name, request) => {
    ledger.reserve(request.seconds);
    try {
      let shot;
      for (let wait = 0; !shot; wait += 1) {
        // A per-minute refusal costs nothing and clears by itself.
        try { shot = await api.generateShot(request, call); } catch (error) {
          if (error.message !== 'gemini_rate_limited' || wait >= 3) throw error;
          await pause(20_000 * (wait + 1));
        }
      }
      ledger.record({ name, seconds: request.seconds, videoTokens: shot.videoTokens, interactionId: shot.interactionId });
      return shot;
    } catch (error) {
      // An unknown result may have been charged, so its seconds stay reserved.
      if (error.message !== 'gemini_result_unknown') ledger.release(request.seconds);
      throw error;
    }
  };

  try {
    await onProgress(12, '正在写分镜和口播');
    const plan = await api.makePlan({ brief: job.brief, reference: options.reference ?? null }, call);
    // Sound first: it costs cents and fails more often than a shoot, so a
    // failure here must not waste paid footage.
    await onProgress(16, '正在配音和配乐');
    const [cta, musicFile] = await Promise.all([
      upTo(3, async () => {
        const voice = await api.speak({ text: plan.cta.spoken }, call);
        const heard = await api.listen({ media: voice }, call);
        const seconds = heard.phrases?.at(-1)?.end;
        if (!seconds || plain(heard.text).length > plain(plan.cta.spoken).length * 1.5) throw new Error('viral_voiceover_unusable');
        return { file: await save(/mpeg|mp3/.test(voice.type) ? 'cta.mp3' : 'cta.wav', voice.data), seconds };
      }),
      upTo(3, async () => save('music.mp3', (await api.composeMusic({ prompt: MUSIC }, call)).data)),
    ]);

    const takeOf = async (index, referenceImage) => {
      const segment = plan.segments[index];
      const request = { prompt: presenterPrompt(plan, segment, !referenceImage), seconds: secondsFor(segment.line), referenceImage };
      let problem = null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const shot = await shoot(`presenter-${index + 1}.${attempt}`, attempt === 1 ? request : { ...request, seconds: Math.min(10, request.seconds + 1) });
        const heard = await api.listen({ media: { data: shot.data, type: 'video/mp4' } }, call);
        problem = speechProblem(plan, segment, heard);
        if (!problem) return { data: shot.data, file: await save(`presenter-${index}.mp4`, shot.data), beats: beatTimes(segment.beats, heard.phrases) };
      }
      throw new Error(`viral_presenter_${problem}`);
    };

    await onProgress(20, '正在拍摄主播第一段');
    const first = await takeOf(0, null);
    const still = path.join(workdir, 'presenter.jpg');
    await (api.still ?? ((file, output) => run(['-ss', '0.6', '-i', file, '-frames:v', '1', '-vf', 'crop=iw*0.72:ih*0.52:iw*0.14:ih*0.06', '-q:v', '3', output], workdir)))(first.file, still);
    const referenceImage = await readFile(still);

    await onProgress(34, '正在同时拍摄其余镜头');
    const takes = [first];
    const broll = {};
    let cover;
    const tasks = [
      ...plan.segments.slice(1).map((_, index) => async () => { takes[index + 1] = await takeOf(index + 1, referenceImage); }),
      async () => { const shot = await shoot('cover', { prompt: coverPrompt(), seconds: 3, referenceImage }); cover = await save('cover.mp4', shot.data); },
      ...Object.entries(plan.broll).map(([id, scene], index) => async () => {
        try {
          const shot = await shoot(`broll-${index + 1}`, { prompt: brollPrompt(scene, plan.people), seconds: 3 });
          broll[id] = await save(`broll-${index}.mp4`, shot.data);
        } catch (error) {
          // A refused scene is replaced by the presenter; anything else is real.
          if (error.message !== 'gemini_content_blocked') throw error;
        }
      }),
    ];
    await inBatches(tasks, Number(env.GEMINI_VIDEO_CONCURRENCY) || 3, (task) => task());

    await onProgress(76, '正在剪辑、加字幕和封面');
    const ad = await api.composeAd({ plan, takes, broll, coverFile: cover, cta, music: musicFile, workdir });
    const quality = options.inspect ? await options.inspect(ad.file, ad.seconds) : null;
    return {
      data: ad.data, cover: ad.coverFile ? await readFile(ad.coverFile) : null, durationSeconds: ad.seconds, width: 1080, height: 1920,
      voiceSource: 'presenter', voiceError: null, quality, plan,
      mediaGeneration: { engine: 'gemini_full', cuts: ad.cuts, ...ledger.summary(), shots: ledger.shots },
    };
  } catch (error) {
    const { shotSeconds, videoTokens, videoCostUsd } = ledger.summary();
    // Staff need the spend of a failed job too; the customer is not charged for it.
    console.error('gemini_full_failed', { job_id: job.id, code: String(error.message).split(':')[0].slice(0, 80), shotSeconds, videoTokens, videoCostUsd,
      // Paid clips can still be fetched from Google by these ids.
      interactions: ledger.shots.map((shot) => shot.interactionId) });
    throw error;
  }
}
