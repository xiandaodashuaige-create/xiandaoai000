// Flow version of the full-video engine (#3933, #4775): same plan, checks and
// edit as the Gemini route, but every clip is shot by Google Flow on the
// owner's own computer. The existing studio4 stays untouched as the fallback.
//   node worker/flow/studio5.mjs <job.json> <output folder>
// job.json: { "brief": string, "market": "MY", "customer": string }
// FLOW_RUNNER_DIR points at the local flow-runner folder.
import { spawn } from 'node:child_process';
import { access, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beatTimes, makePlan, plain } from '../../api/_viral-plan.mjs';
import { composeAd, run as ffmpeg } from '../../api/_viral-compose.mjs';

const GOOD_ENOUGH = 0.85;
const LITE = '【模型要求】这次请务必使用 Veo 3.1 Lite（最省点数的 Lite 模型）来生成，不要用 Fast 或 Quality。';
const CLEAN = '画面上不要任何字幕、标题字、贴纸和平台图标，招牌和屏幕留空；真实手持拍摄质感，自然光，人物自然。';
const ASK = '请直接生成 1 段 8 秒、9:16 竖屏视频，不要提问。';

const readJson = async (file, fallback) => { try { return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')); } catch { return fallback; } };
const exists = (file) => access(file).then(() => true, () => false);

function command(program, args, { input, cwd, timeoutMs = 900_000, shell = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd, shell, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

export const presenterText = (plan, segment) => [LITE,
  `${ASK}主播：${plan.presenter}，衣领夹着小麦克风。地点：${segment.setting}。状态：${segment.mood}。正面对着镜头，一开始就说话，语速快、有激情，像带货主播。`,
  `口播（自然的普通话，一口气说完，逐字）：「${segment.line}」`, CLEAN, '不要背景音乐。'].join('\n');
export const sceneText = (plan, scene) => [LITE, `${ASK}只要画面和现场环境声，不要任何人说话、不要旁白、不要音乐。`, `场景：${scene}。画面里的人都是：${plan.people}。`, CLEAN].join('\n');
export const coverText = (plan) => [LITE, `${ASK}人物：${plan.presenter}。半身居中，背景是完全均匀的纯绿色幕布。全程保持一个夸张的惊喜表情：张嘴、睁大眼、一只手指向上方。不说话。`, CLEAN, '不要音乐。'].join('\n');

/** Spoken stretches of a clip, from the silences ffmpeg reports. */
export function speechFrom(log, seconds) {
  const quiet = [];
  for (const [, kind, value] of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    if (kind === 'start') quiet.push([Math.max(0, Number(value)), seconds]);
    else if (quiet.length) quiet.at(-1)[1] = Number(value);
  }
  const speech = [];
  let from = 0;
  for (const [start, end] of [...quiet, [seconds, seconds]]) {
    if (start - from > 0.12) speech.push({ start: from, end: start });
    from = Math.max(from, end);
  }
  return speech;
}

/** Gives each spoken stretch its words: by clause when they match, else by length. */
export function phrasesFor(line, speech) {
  const clauses = String(line).split(/[，。！？、；,.!?;]/u).map(plain).filter(Boolean);
  if (clauses.length === speech.length) return speech.map((part, index) => ({ ...part, text: clauses[index] }));
  const text = plain(line);
  const total = speech.reduce((sum, part) => sum + part.end - part.start, 0);
  let spoken = 0;
  let used = 0;
  return speech.map((part, index) => {
    spoken += part.end - part.start;
    const until = index === speech.length - 1 ? text.length : Math.round((spoken / total) * text.length);
    const phrase = { ...part, text: text.slice(used, until) };
    used = until;
    return phrase;
  }).filter((part) => part.text);
}

/** Everything that touches the local machine; tests replace it. */
export function localTools(runner, { customer, market }) {
  const python = path.join(runner, 'asr-venv', 'Scripts', 'python.exe');
  const stateFile = path.join(runner, 'state', 'customers', `${customer}-studio5.json`);
  return {
    async ask({ prompt }) {
      const { code, stdout, stderr } = await command('claude', ['-p', '--output-format', 'text'], { input: prompt, timeoutMs: 300_000, shell: process.platform === 'win32' });
      const json = stdout.match(/\{[\s\S]*\}/);
      if (code !== 0 || !json) throw new Error(`flow_plan_writer_failed:${stderr.slice(-200)}`);
      return JSON.parse(json[0]);
    },
    async shoot(prompt, folder) {
      const config = await readJson(path.join(runner, 'config.json'), {});
      const state = await readJson(stateFile, {});
      const email = config.flowEmail || process.env.FLOW_ACCOUNT;
      if (!email) throw new Error('flow_account_not_configured');
      const file = path.join(folder, 'prompt.txt');
      await writeFile(file, prompt);
      await command(process.execPath, [path.join(runner, 'flow-runner.mjs'), 'run', '--prompt-file', file, '--expect-email', email, '--out', folder,
        '--timeout-min', '12', '--max-points', '7', ...(state.projectUrl ? ['--project', state.projectUrl] : [])], { cwd: runner });
      const last = (await readdir(folder)).filter((name) => name.endsWith('-result.json')).sort().pop();
      const result = last ? await readJson(path.join(folder, last), {}) : {};
      if (result.projectUrl && !state.projectUrl) await writeFile(stateFile, JSON.stringify({ projectUrl: result.projectUrl }));
      return result;
    },
    /** Pinyin match of one line, 0 to 1; null when the checker is missing. */
    async score(clip, line, folder) {
      if (!(await exists(python))) return null;
      const script = path.join(folder, 'line.json');
      const report = path.join(folder, 'voice.json');
      await writeFile(script, JSON.stringify([line]));
      await command(python, [path.join(runner, 'qa_voice.py'), clip, script, report]);
      return (await readJson(report, null))?.perLine?.[0] ?? null;
    },
    async voice(text, output) {
      const config = await readJson(path.join(runner, 'config.json'), {});
      const sample = config.voiceRef || process.env.FLOW_VOICE_SAMPLE;
      if (!sample) throw new Error('flow_voice_sample_not_configured');
      const { code, stderr } = await command(process.execPath, [path.join(runner, 'tts-clone.mjs'), 'zh', sample, output], { input: text, timeoutMs: 400_000 });
      if (code !== 0 || !(await exists(output))) throw new Error(`flow_voiceover_failed:${stderr.slice(-200)}`);
    },
    async music() {
      const folder = path.join(runner, 'assets', 'bgm');
      const tracks = await readdir(folder).catch(() => []);
      const track = tracks.find((name) => name === `${market}-upbeat.m4a`) ?? tracks.find((name) => name.endsWith('-upbeat.m4a'));
      if (!track) throw new Error('flow_music_missing');
      return path.join(folder, track);
    },
  };
}

export async function flowVideo(job, output, tools, { log = console.log } = {}) {
  await mkdir(output, { recursive: true });
  const at = (...parts) => path.join(output, ...parts);
  const manifest = { mode: 'v5', startedAt: new Date().toISOString(), steps: [], notes: [] };
  const finish = async (more) => {
    Object.assign(manifest, more, { finishedAt: new Date().toISOString() });
    manifest.totalPoints = manifest.steps.reduce((sum, step) => sum + step.points, 0);
    manifest.usage = { flowPoints: manifest.totalPoints, aliyunSeconds: 0 };
    await writeFile(at('manifest.json'), JSON.stringify(manifest, null, 2));
    return manifest;
  };

  // A clip already paid for is used again when the same job is restarted.
  const clip = async (name, prompt) => {
    log(`开始 ${name}`);
    const folder = at(name);
    await mkdir(folder, { recursive: true });
    const done = await readJson(path.join(folder, 'clip.json'), null);
    if (done?.prompt === prompt && await exists(done.file)) { manifest.steps.push({ name, reused: true, points: done.points }); return done.file; }
    let code;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const result = await tools.shoot(prompt, folder);
      code = result.status === 'DONE' && result.file ? null : result.error?.code ?? 'NO_RESULT';
      // Flow returns the points of a failed generation.
      const points = code === 'GEN_FAILED' ? 0 : (result.approvals ?? []).reduce((sum, item) => sum + (item.points ?? 0), 0);
      manifest.steps.push({ name, attempt, status: code ?? 'DONE', points });
      if (!code) { await writeFile(path.join(folder, 'clip.json'), JSON.stringify({ prompt, file: result.file, points })); return result.file; }
      // Anything else may have been charged already: stop instead of paying twice.
      if (!['GEN_FAILED', 'NOT_STARTED'].includes(code)) break;
    }
    throw new Error(`flow_clip_failed:${name}:${code}`);
  };

  const heard = async (file, line) => {
    const report = await ffmpeg(['-i', file, '-af', 'highpass=f=120,silencedetect=noise=-32dB:d=0.18', '-vn', '-f', 'null', '-'], output);
    const time = report.match(/Duration: (\d+):(\d+):([\d.]+)/);
    const speech = speechFrom(report, time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : 8);
    if (!speech.length) throw new Error('flow_no_speech');
    return line === null ? speech : phrasesFor(line, speech);
  };

  try {
    let plan = await readJson(at('plan.json'), null);
    if (!plan) {
      log('开始 写分镜');
      plan = await makePlan({ brief: job.brief, reference: job.reference ?? null }, { ask: tools.ask });
      await writeFile(at('plan.json'), JSON.stringify(plan, null, 2));
    }
    // Free local steps first, so a fault there never wastes Flow points.
    const music = await tools.music();
    const ctaFile = at('cta.wav');
    if (!(await exists(ctaFile))) await tools.voice(plan.cta.spoken, ctaFile);
    const cta = { file: ctaFile, seconds: (await heard(ctaFile, null)).at(-1).end };

    const takes = [];
    for (const [index, segment] of plan.segments.entries()) {
      const name = `A${index + 1}`;
      const prompt = presenterText(plan, segment);
      let file = await clip(name, prompt);
      let score = await tools.score(file, segment.line, at(name));
      if (score !== null && score < GOOD_ENOUGH) {
        const first = { file, score };
        await rename(at(name, 'clip.json'), at(name, 'clip-first.json'));
        try {
          file = await clip(name, prompt);
          score = await tools.score(file, segment.line, at(name));
        } catch (error) { manifest.notes.push(`${name} 重拍失败：${error.message}`); score = -1; }
        if (score < first.score) ({ file, score } = first);
        if (score < GOOD_ENOUGH) manifest.qaNote = `第 ${index + 1} 句口播有个别字可能不够清楚，画面上的字幕是准确的。`;
      }
      takes.push({ file, score, beats: beatTimes(segment.beats, await heard(file, segment.line)) });
    }
    const broll = {};
    for (const [index, [id, scene]] of Object.entries(plan.broll).entries()) {
      // A missing scene is covered by the presenter instead of failing the job.
      try { broll[id] = await clip(`B${index + 1}`, sceneText(plan, scene)); } catch (error) { manifest.notes.push(error.message); }
    }
    let coverFile = takes[0].file;
    try { coverFile = await clip('C1', coverText(plan)); } catch (error) { manifest.notes.push(error.message); }

    log('开始 剪辑');
    const ad = await composeAd({ plan, takes, broll, coverFile, cta, music, workdir: output });
    return await finish({ status: 'DONE', deliverable: ad.file, cover: ad.coverFile, seconds: ad.seconds, cuts: ad.cuts, voiceScores: takes.map((take) => take.score) });
  } catch (error) {
    return finish({ status: 'FAILED', error: String(error.message).slice(0, 600) });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const job = await readJson(process.argv[2], null);
  const runner = process.env.FLOW_RUNNER_DIR;
  if (!job?.brief || !process.argv[3] || !runner) { console.error('用法：FLOW_RUNNER_DIR=<flow-runner 文件夹> node studio5.mjs <job.json> <输出文件夹>'); process.exit(2); }
  // Other languages keep using studio4 until this engine has been checked in them.
  if ((job.market ?? 'MY') !== 'MY') { console.error('studio5 只支持普通话（MY）'); process.exit(2); }
  const customer = String(job.customer ?? 'default').replace(/[^\w-]/g, '_');
  const manifest = await flowVideo(job, path.resolve(process.argv[3]), localTools(runner, { customer, market: 'MY' }));
  console.log('v5 工单结束：', manifest.status, manifest.deliverable ?? manifest.error, '总点数', manifest.totalPoints);
  process.exitCode = manifest.status === 'DONE' ? 0 : 1;
}
