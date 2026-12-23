// TEMPORARY, preview only, never merge: runs the real engine on one fixed brief.
import { renderFullVideo } from './_viral-video.mjs';
import { inspectRender } from './_cloud-video.mjs';
export const config = { maxDuration: 800 };
const JOBS = {
  lash: '【本次制作需求】\n【视频需求单】\n产品/服务：美睫（睫毛嫁接）\n门店：轻羽美睫\n需求背景：想让附近上班的女生来做美睫\n目标市场：马来西亚\n目标人群：附近上班的女生，25 到 35 岁\n语言：普通话\n主打：自然不压眼，上班也合适\n不能出现：不要放价格；不要承诺效果\n结尾行动：WhatsApp 预约',
};
const memo = (globalThis.__full ??= {});
export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const u = new URL(req.url, 'http://local').searchParams;
  const id = u.get('id') ?? '';
  if (process.env.VERCEL_ENV !== 'preview' || !Object.hasOwn(JOBS, id)) return res.status(404).json({ ok: false });
  if (u.get('op') === 'probe') {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY }, body: JSON.stringify({ model: 'gemini-omni-1.2-flash', input: 'A cup of tea on a table.', response_format: { type: 'video', aspect_ratio: '9:16', resolution: '720p', duration: '3s' } }) });
    const j = await r.json().catch(() => ({}));
    return res.status(200).json({ status: r.status, error: j.error ?? null });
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
