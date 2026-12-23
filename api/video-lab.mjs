// TEMPORARY, preview only, never merge: runs the real engine on one fixed brief.
import { renderFullVideo } from './_viral-video.mjs';
import { makePlan } from './_viral-plan.mjs';
import { inspectRender } from './_cloud-video.mjs';
export const config = { maxDuration: 800 };
const JOBS = {
  facial: '【本次制作需求】\n【视频需求单】\n产品/服务：面部护理\n门店：安心美容\n目标市场：马来西亚\n目标人群：25 到 45 岁附近的上班族妈妈\n语言：普通话\n主打：安静私密，做完人很放松\n不能出现：不要放价格\n结尾行动：WhatsApp 预约',
  lulian: '【本次制作需求】\n【视频需求单】\n产品/服务：鹿联AI广告员工：帮马来西亚美容院老板写广告、投放、接WhatsApp咨询，老板专心做服务\n语言：普通话\n开头：挑战帮每个城市一位美容院老板：广告我来负责，你只管做好服务\n结尾行动：WhatsApp 咨询，免费广告体检\n不能出现：不要价格；不要出现预算、地区等投放设置',
  lash: '【本次制作需求】\n【视频需求单】\n产品/服务：美睫（睫毛嫁接）\n门店：轻羽美睫\n需求背景：想让附近上班的女生来做美睫\n目标市场：马来西亚\n目标人群：附近上班的女生，25 到 35 岁\n语言：普通话\n主打：自然不压眼，上班也合适\n不能出现：不要放价格；不要承诺效果\n结尾行动：WhatsApp 预约',
};
const memo = (globalThis.__full ??= {});
export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const u = new URL(req.url, 'http://local').searchParams;
  const id = u.get('id') ?? '';
  if (process.env.VERCEL_ENV !== 'preview' || !Object.hasOwn(JOBS, id)) return res.status(404).json({ ok: false });
  if (u.get('op') === 'plan') {
    const key = `plan${id}${u.get('k') ?? ''}`; const t = Date.now();
    memo[key] ??= makePlan({ brief: JOBS[id] }, { maxLineChars: 28 }).then((plan) => ({ seconds: (Date.now() - t) / 1000, plan }), (error) => ({ seconds: (Date.now() - t) / 1000, error: error.message }));
    return res.status(200).json(await Promise.race([memo[key], new Promise((r) => setTimeout(() => r({ pending: true }), 48_000))]));
  }
  if (u.get('op') === 'limits') {
    const headers = { 'x-goog-api-key': process.env.GEMINI_API_KEY, 'content-type': 'application/json' };
    const base = 'https://generativelanguage.googleapis.com/v1beta';
    const r = await fetch(`${base}/interactions`, { method: 'POST', headers, body: JSON.stringify({ model: 'gemini-omni-1.2-flash', input: 'A quiet office desk in daylight.', response_format: { type: 'video', aspect_ratio: '9:16', resolution: '720p', duration: '3s' } }) });
    const text = await r.text();
    const m = await (await fetch(`${base}/models?pageSize=1000`, { headers })).json();
    return res.status(200).json({ status: r.status, retryAfter: r.headers.get('retry-after'), error: r.ok ? `ok ${JSON.parse(text).id}` : text.slice(0, 4000), models: (m.models ?? []).filter((x) => /omni|veo|video/i.test(x.name + x.displayName)).map((x) => [x.name, x.supportedGenerationMethods]) });
  }
  if (u.get('op') === 'clip') {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/interactions/${encodeURIComponent(u.get('iid'))}`, { headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY } });
    const j = await r.json(); const v = (j.steps ?? []).flatMap((x) => x.content ?? []).find((x) => x.type === 'video');
    return res.status(200).send(v?.data ?? '');
  }
  if (u.get('op') !== 'start' && !memo[id]) return res.status(409).json({ reason: 'NOT_IN_MEMORY' });
  if (!memo[id]) {
    const started = Date.now();
    const state = (memo[id] = { stages: [] });
    state.run = renderFullVideo({ id: `lab-${id}`, brief: JOBS[id] }, [], async (percent, stage) => { state.stages.push(`${Math.round((Date.now() - started) / 1000)}s ${percent}% ${stage}`); console.log('lab', percent, stage); }, { inspect: inspectRender })
      .then((result) => { state.result = result; state.seconds = Math.round((Date.now() - started) / 1000); console.log('lab_done', JSON.stringify(result.mediaGeneration)); })
      .catch((error) => { state.error = String(error.message).slice(0, 600); state.seconds = Math.round((Date.now() - started) / 1000); console.log('lab_failed', state.error); });
  }
  const state = memo[id];
  if (u.get('op') === 'start' || u.get('op') === 'wait') await Promise.race([state.run, new Promise((r) => setTimeout(r, 50_000))]);
  const part = u.get('part');
  if (part !== null) {
    const data = (u.get('op') === 'cover' ? state.result?.cover : state.result?.data)?.toString('base64') ?? '';
    return res.status(200).send(data.slice(Number(part) * 3_000_000, (Number(part) + 1) * 3_000_000));
  }
  const { data, cover, ...info } = state.result ?? {};
  return res.status(200).json({ stages: state.stages, error: state.error, seconds: state.seconds, bytes: data?.length, ...info });
}
