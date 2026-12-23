// Shooting plan for one complete vertical ad: hook cover, presenter lines cut
// into beats, B-roll, product demo, and a spoken + visual call to action.
import { askJson } from './_gemini-media.mjs';

export const CHARS_PER_SECOND = 4.7; // measured on real clips; longer lines get cut off
export const MAX_LINE_CHARS = 36;
export const plain = (text) => String(text ?? '').replace(/[\s，。！？、；：,.!?;:'"“”‘’()（）·\-—…]/gu, '');
export const secondsFor = (line) => Math.min(10, Math.max(4, Math.ceil(plain(line).length / CHARS_PER_SECOND + 0.6)));

// The video model refuses a realistic face asking viewers to make contact, so
// that sentence always belongs to the voice-over and the end card.
const CONTACT = /whats\s*app|私信|发消息给|發消息給|联系我|聯繫我|加我|点(?:下方|下面|击)|點(?:下方|下面|擊)/iu;
const PROMISE = /保证|保證|百分百|100\s*%|稳赚|穩賺|必爆|全自动|全自動|一键|一鍵/u;
const digits = (text) => String(text ?? '').match(/\d+(?:\.\d+)?/gu) ?? [];
const VISUALS = new Set(['presenter', 'broll', 'card', 'chat']);

export function planProblems(plan, brief = '') {
  const problems = [];
  const segments = Array.isArray(plan?.segments) ? plan.segments : [];
  if (segments.length < 3 || segments.length > 4) problems.push('segments: need 3 or 4');
  const broll = plan?.broll && typeof plan.broll === 'object' ? plan.broll : {};
  const shots = Object.keys(broll).length;
  if (shots < 2 || shots > 5) problems.push('broll: need 2 to 5 clips');
  segments.forEach((segment, index) => {
    const at = `segments[${index}]`;
    const line = String(segment?.line ?? '');
    const beats = Array.isArray(segment?.beats) ? segment.beats : [];
    if (!plain(line) || plain(line).length > MAX_LINE_CHARS) problems.push(`${at}.line: 1 to ${MAX_LINE_CHARS} characters`);
    if (CONTACT.test(line)) problems.push(`${at}.line: contact requests belong in cta.spoken only`);
    if (!segment?.setting || !segment?.mood) problems.push(`${at}: setting and mood are required`);
    if (beats.map((beat) => plain(beat?.text)).join('') !== plain(line)) problems.push(`${at}.beats: texts joined must equal line`);
    for (const beat of beats) {
      const visual = beat?.visual ?? {};
      if (plain(beat?.text).length > 12) problems.push(`${at}: a beat is longer than 12 characters`);
      if (!VISUALS.has(visual.kind)) problems.push(`${at}: unknown visual`);
      if (visual.kind === 'broll' && !broll[visual.id]) problems.push(`${at}: broll ${visual.id} is not defined`);
      if (visual.kind === 'card' && (!visual.title || !visual.lines?.length)) problems.push(`${at}: card needs title and lines`);
      if (visual.kind === 'chat' && !visual.messages?.length) problems.push(`${at}: chat needs messages`);
    }
  });
  if (!plan?.presenter) problems.push('presenter: required');
  if (!plan?.cover?.line1 || !plan?.cover?.line2) problems.push('cover: line1 and line2 are required');
  if (!plan?.cta?.spoken || !plan?.cta?.button) problems.push('cta: spoken and button are required');
  if (plain(plan?.cta?.spoken).length > 24) problems.push('cta.spoken: at most 24 characters');
  const { presenter: _look, broll: _scenes, ...visible } = plan ?? {};
  const shown = JSON.stringify({ ...visible, segments: segments.map(({ line, beats }) => ({ line, beats })) });
  if (PROMISE.test(shown)) problems.push('no guarantees, one-click or fully-automatic claims');
  const known = new Set(digits(brief));
  const ids = new Set(Object.keys(broll).flatMap(digits));
  const invented = digits(shown).filter((value) => !known.has(value) && !ids.has(value) && !(plan?.brand?.name ?? '').includes(value));
  if (invented.length) problems.push(`numbers not in the brief: ${[...new Set(invented)].join(', ')}`);
  return problems;
}

const PROMPT = `You are the creative director of short-video ads that stop the scroll. Turn the brief into one shooting plan. JSON only:
{"brand":{"name":string,"say":"pinyin without tones"},"presenter":"English: age, look, hair, exact clothes; never green","topLine":[string,string],
"cover":{"line1":"<=6 chars","line2":"<=6 chars","sub":"<=9 chars","badge":"<=6 chars"},
"segments":[{"setting":"English: place and light","mood":"English: emotion and gestures","line":"spoken Mandarin","beats":[{"text":"part of line, <=10 chars","big":["small line","KEY WORDS"] or null,"visual":{"kind":"presenter"} or {"kind":"broll","id":"b1"} or {"kind":"card","title":string,"lines":[string]} or {"kind":"chat","messages":[{"me":boolean,"text":string}]}}]}],
"broll":{"b1":"English: one silent 3-second real-life scene"},
"cta":{"spoken":string,"line1":string,"line2":string,"button":string,"sub":string}}
Rules:
- 3 or 4 segments: 1 hook as a bold challenge or the audience's sharpest pain; 2 why it hurts; 3 the offer, shown with card or chat visuals when it is software, or with process B-roll when it is a service; 4 relief. Each line is at most ${MAX_LINE_CHARS} Chinese characters and sounds like a real person.
- beats joined together equal the line exactly. Change the picture every beat or two: roughly half presenter, half other visuals.
- Never ask the viewer to message, click, add or contact inside segments. That belongs only in cta.spoken (at most 24 characters).
- Use only facts, prices and numbers in the brief. No guarantees. No question marks in on-screen words. No platform logos.
- Respect every "must not appear" item in the brief. People, shops and clothing must fit the target market.
- A reference breakdown, if present, gives METHOD only (hook type, order, pace). Never copy its words, numbers or people.`;

export async function makePlan({ brief, reference = null }, options = {}) {
  const ask = options.ask ?? askJson;
  const base = `${PROMPT}\n\nBRIEF:\n${String(brief).slice(0, 6000)}${reference ? `\n\nREFERENCE BREAKDOWN:\n${JSON.stringify(reference).slice(0, 6000)}` : ''}`;
  let plan = await ask({ prompt: base }, options);
  let problems = planProblems(plan, brief);
  if (problems.length) {
    plan = await ask({ prompt: `${base}\n\nYour previous plan:\n${JSON.stringify(plan)}\n\nFix every problem and return the whole plan:\n- ${problems.join('\n- ')}` }, options);
    problems = planProblems(plan, brief);
  }
  if (problems.length) throw new Error(`viral_plan_invalid:${problems.slice(0, 4).join('|')}`);
  return plan;
}

export const presenterPrompt = (plan, segment, first) => [
  first
    ? `Photorealistic vertical handheld phone video, 9:16. Presenter: ${plan.presenter}, with a small wireless lapel mic.`
    : 'Use the person in the reference image as the only presenter: identical face, hair, clothes and lapel mic. Photorealistic vertical handheld phone video.',
  `${segment.setting}. ${segment.mood}.`,
  'Starts speaking at once, fast and punchy like a top sales host, and finishes the whole line before the clip ends.',
  `Says in Mandarin Chinese, exactly: "${segment.line}"`,
  plan.brand?.name && segment.line.includes(plan.brand.name) ? `The name ${plan.brand.name} must be pronounced clearly as "${plan.brand.say}".` : '',
  'Every sign and surface is blank. No subtitles, no on-screen text, no logos, no background music.',
].filter(Boolean).join(' ');
export const brollPrompt = (scene) => `Photorealistic vertical handheld phone video, 9:16. ${scene} Natural skin texture and light. Nobody speaks. No on-screen text, no logos, no music.`;
export const coverPrompt = () => 'Use the person in the reference image: identical face, hair and clothes. Waist-up, centred, in front of a perfectly even solid chroma-key green background. Holds one exaggerated thumbnail pose for the whole clip: delighted surprise, mouth open, eyes wide, one hand pointing up. Does not speak. No text, no music.';

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** What is wrong with a spoken take, or null when it can be used. */
export function speechProblem(plan, segment, heard) {
  if (heard?.language && heard.language !== 'cmn') return 'wrong_language';
  const want = plain(segment.line).toLowerCase();
  const got = plain(heard?.text).toLowerCase();
  // Homophones are normal in a transcript; missing or different sentences are not.
  if (distance(want, got) / Math.max(want.length, 1) > 0.25) return 'line_not_spoken';
  const { name, say } = plan.brand ?? {};
  if (name && say && segment.line.includes(name)) {
    const letters = (value) => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z]/g, '');
    if (!letters(heard?.pinyin).includes(letters(say))) return 'brand_mispronounced';
  }
  return null;
}

/** Start and end of each beat inside its clip, from the transcript timing. */
export function beatTimes(beats, phrases) {
  const marks = [];
  for (const phrase of phrases ?? []) {
    const size = plain(phrase.text).length;
    for (let index = 0; index < size; index += 1) marks.push(phrase.start + ((phrase.end - phrase.start) * index) / size);
  }
  const end = phrases?.at(-1)?.end;
  if (!marks.length || !Number.isFinite(end)) throw new Error('viral_no_speech_timing');
  const total = beats.reduce((sum, beat) => sum + plain(beat.text).length, 0);
  let seen = 0;
  const starts = beats.map((beat) => {
    const at = marks[Math.min(marks.length - 1, Math.round((seen / total) * marks.length))];
    seen += plain(beat.text).length;
    return at;
  });
  return beats.map((beat, index) => ({ ...beat, start: starts[index], end: starts[index + 1] ?? end }));
}
