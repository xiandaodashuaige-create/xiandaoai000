// TEMPORARY, preview only, never merge. Video lab for #4775 / #4063:
// break down one reference with two models, then shoot the shots listed in
// _lab-plan.json. Inputs are fixed files in this branch; callers pass no prompt.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import plan from './_lab-plan.json' with { type: 'json' };

export const config = { maxDuration: 300 };
const run = promisify(execFile);
const API = 'https://generativelanguage.googleapis.com/v1beta';
const GATEWAY = 'https://ai-gateway.vercel.sh/v1';
let oidc; // short-lived token Vercel attaches to each request
const memo = (globalThis.__lab ??= {});

async function jsonOf(res) {
  const json = await res.json().catch(() => ({}));
  if (res.ok) return json;
  const error = new Error(String(json.error?.message ?? res.status).slice(0, 400));
  error.status = res.status;
  throw error;
}
const google = (p, body) => fetch(`${API}${p}`, {
  method: body ? 'POST' : 'GET',
  headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
  body: body && JSON.stringify(body), signal: AbortSignal.timeout(280_000),
}).then(jsonOf);
const gateway = (p, body) => fetch(`${GATEWAY}${p}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.AI_GATEWAY_API_KEY || oidc}`, ...(process.env.AI_GATEWAY_API_KEY ? {} : { 'ai-gateway-auth-method': 'oidc' }) },
  body: JSON.stringify(body), signal: AbortSignal.timeout(280_000),
}).then(jsonOf);

async function stored(key) {
  const file = plan.files[key];
  if (!file) throw new Error('unknown_file');
  const token = process.env.SUPABASE_PUBLISHABLE_KEY;
  const res = await fetch(`${process.env.SUPABASE_URL}/storage/v1/object/${file.bucket}/${file.path.split('/').map(encodeURIComponent).join('/')}`, { headers: { apikey: token, authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`download_${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const geminiText = (r) => r.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
async function breakdown(who, key) {
  const video = await stored(key);
  const started = Date.now();
  const done = (text, usage) => ({ who, key, seconds: Math.round((Date.now() - started) / 1000), usage, text });
  if (who === 'gemini') {
    const r = await google(`/models/${plan.models.gemini}:generateContent`, {
      contents: [{ parts: [{ inlineData: { mimeType: 'video/mp4', data: video.toString('base64') }, videoMetadata: { fps: 4 } }, { text: plan.breakdownPrompt }] }],
      generationConfig: { responseMimeType: 'application/json' },
    });
    return done(geminiText(r), r.usageMetadata);
  }
  // GPT cannot watch a video: give it 2 frames a second plus its own transcript.
  const dir = await mkdtemp(path.join(tmpdir(), 'lab-'));
  await writeFile(`${dir}/in.mp4`, video);
  await run(ffmpegPath, ['-v', 'error', '-i', `${dir}/in.mp4`, '-vf', 'fps=2,scale=320:-2', '-q:v', '5', `${dir}/f%03d.jpg`]);
  const frames = (await readdir(dir)).filter((f) => f.endsWith('.jpg')).sort();
  const content = [{ type: 'text', text: `${plan.breakdownPrompt}\n\nYou get still frames at 2 per second, each labelled with its time. No audio is available to you: leave voiceover fields empty when no subtitle shows them.` }];
  for (const [i, f] of frames.entries()) {
    content.push({ type: 'text', text: `t=${(i / 2 + 0.25).toFixed(2)}s` });
    content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${(await readFile(`${dir}/${f}`)).toString('base64')}` } });
  }
  const r = await gateway('/chat/completions', { model: plan.models.gpt, messages: [{ role: 'user', content }], response_format: { type: 'json_object' } });
  return done(r.choices?.[0]?.message?.content, r.usage);
}

async function shoot(id) {
  const shot = plan.shots[id];
  const started = Date.now();
  const input = [];
  if (shot.from) {
    // Same presenter in every shot: a still committed with this branch.
    input.push({ type: 'image', mime_type: 'image/jpeg', data: plan.images[shot.from] });
  }
  input.push({ type: 'text', text: `${shot.prompt} ${plan.style}` });
  const made = await google('/interactions', {
    model: plan.models.video, input,
    response_format: { type: 'video', aspect_ratio: '9:16', resolution: '720p', ...(shot.seconds ? { duration: `${shot.seconds}s` } : {}) },
  });
  const video = (made.steps ?? []).flatMap((s) => s.content ?? []).find((c) => c.type === 'video');
  return { id, iid: made.id, seconds: Math.round((Date.now() - started) / 1000), status: made.status, usage: made.usage?.output_tokens_by_modality, data: video?.data };
}

// Paid shots stay retrievable from Google by id, so a recycled instance
// never means paying for the same shot twice.
async function again(iid) {
  if (!/^[\w-]{10,400}$/.test(iid ?? '')) throw new Error('bad_id');
  const made = await google(`/interactions/${iid}`);
  const video = (made.steps ?? []).flatMap((s) => s.content ?? []).find((c) => c.type === 'video');
  return { status: made.status, hasVideo: Boolean(video), keys: Object.keys(video ?? {}), data: video?.data };
}

async function listen(iid) {
  const shot = await (memo[`get:${iid}:null`] ??= again(iid));
  if (!shot?.data) throw new Error('shot_not_in_memory');
  const r = await google(`/models/${plan.models.gemini}:generateContent`, {
    contents: [{ parts: [{ inlineData: { mimeType: 'video/mp4', data: shot.data } }, { text: plan.listenPrompt }] }],
    generationConfig: { responseMimeType: 'application/json' },
  });
  return { text: geminiText(r) };
}

async function music() {
  const r = await google(`/models/${plan.models.music}:generateContent`, {
    contents: [{ parts: [{ text: plan.musicPrompt }] }], generationConfig: { responseModalities: ['AUDIO', 'TEXT'] },
  });
  const part = r.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
  return { mime: part?.inlineData.mimeType, usage: r.usageMetadata, data: part?.inlineData.data };
}

async function tts() {
  const r = await google(`/models/${plan.models.tts}:generateContent`, {
    contents: [{ parts: [{ text: plan.tts }] }],
    generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } },
  });
  const part = r.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
  return { mime: part?.inlineData.mimeType, data: part?.inlineData.data };
}

async function pinyin(id) {
  const media = id === 'tts' ? await (memo['tts:null:null'] ??= tts()) : await (memo[`get:${id}:null`] ??= again(id));
  const r = await google(`/models/${plan.models.gemini}:generateContent`, {
    contents: [{ parts: [{ inlineData: { mimeType: media.mime ?? 'video/mp4', data: media.data } }, { text: plan.pinyinPrompt }] }],
    generationConfig: { responseMimeType: 'application/json' },
  });
  return { text: geminiText(r) };
}

const OPS = {
  pinyin: (u) => pinyin(u.get('id')),
  tts,
  models: async () => ({ names: (await google('/models?pageSize=1000')).models.map((m) => m.name.slice(7)).filter((n) => /omni|lyria|tts|veo|3\.8|gemini-4/.test(n)) }),
  file: async (u) => ({ data: (await stored(u.get('id'))).toString('base64') }),
  breakdown: (u) => breakdown(u.get('who') === 'gpt' ? 'gpt' : 'gemini', u.get('id') || 'ref'),
  shot: (u) => { if (!Object.hasOwn(plan.shots, u.get('id') ?? '')) throw new Error('unknown_shot'); return shoot(u.get('id')); },
  get: (u) => again(u.get('id')),
  listen: (u) => listen(u.get('id')),
  music,
};

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const u = new URL(req.url, 'http://local').searchParams;
  const op = u.get('op') ?? '';
  oidc = req.headers['x-vercel-oidc-token'];
  if (process.env.VERCEL_ENV !== 'preview' || !Object.hasOwn(OPS, op)) return res.status(404).json({ ok: false });
  const key = op === 'shot' ? `shot:${u.get('id')}` : `${op}:${u.get('id')}:${u.get('who')}`;
  const part = u.get('part');
  if (part !== null && !memo[key] && op !== 'file' && op !== 'get') return res.status(409).json({ reason: 'NOT_IN_MEMORY' });
  try {
    memo[key] ??= OPS[op](u);
    const { data, ...info } = await memo[key];
    if (part !== null) return res.status(200).send((data ?? '').slice(Number(part) * 3_000_000, (Number(part) + 1) * 3_000_000));
    return res.status(200).json({ ...info, base64Length: data?.length });
  } catch (error) {
    delete memo[key]; // a failed request made no video, so a retry is a new attempt
    return res.status(200).json({ failed: true, status: error.status, message: error.message });
  }
}
