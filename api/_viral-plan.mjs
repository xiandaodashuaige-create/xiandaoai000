// Shooting plan for one complete vertical ad: hook cover, presenter lines cut
// into beats, B-roll, product demo, and a spoken + visual call to action.
import { askJson } from './_gemini-media.mjs';

export const CHARS_PER_SECOND = 4.7; // measured on real clips; longer lines get cut off
export const MAX_LINE_CHARS = 36;
const MIN_LINE_CHARS = 20;
export const plain = (text) => String(text ?? '').replace(/[\s，。！？、；：,.!?;:'"“”‘’()（）·\-—…]/gu, '');
export const secondsFor = (line) => Math.min(10, Math.max(4, Math.ceil(plain(line).length / CHARS_PER_SECOND + 0.6)));

// The video model refuses a realistic face asking viewers to make contact, so
// that sentence always belongs to the voice-over and the end card.
const CONTACT = /whats\s*app|私信|发消息给|發消息給|联系我|聯繫我|加我|点(?:下方|下面|击)|點(?:下方|下面|擊)/iu;
const PROMISE = /保证|保證|百分百|100\s*%|稳赚|穩賺|必爆|全自动|全自動|一键|一鍵/u;
// Fine when the customer's own brief says them, invented pressure or hype otherwise.
const HYPE = /名额有限|名額有限|先到先得|限时|限時|最后\d*[天位个個]|爆款|全网|全網|第一|最好|完全不|彻底|徹底|神器|优选|優選|首选|首選|顶级|頂級|水润|水潤|透亮|根根分明|香气|香氣/gu;
const digits = (text) => String(text ?? '').match(/\d+(?:\.\d+)?/gu) ?? [];
const VISUALS = new Set(['presenter', 'broll', 'card', 'chat']);

const words = new Intl.Segmenter('zh', { granularity: 'word' });
/** Places in a line where the picture may change: never inside a word or the brand name. */
export function wordEdges(line, brand = '') {
  const text = plain(line);
  const edges = new Set([0, text.length]);
  let at = 0;
  // Segment the punctuated line, so words never join across a pause.
  for (const { segment } of words.segment(String(line))) { at += plain(segment).length; edges.add(at); }
  const name = plain(brand);
  for (let from = name ? text.indexOf(name) : -1; from >= 0; from = text.indexOf(name, from + 1)) {
    for (let inside = from + 1; inside < from + name.length; inside += 1) edges.delete(inside);
    edges.add(from).add(from + name.length);
  }
  return [...edges].sort((a, b) => a - b);
}

/** Moves every cut to the nearest word edge; a writer model counts characters, not words. */
export function alignBeats(plan) {
  for (const segment of Array.isArray(plan?.segments) ? plan.segments : []) {
    const beats = Array.isArray(segment?.beats) ? segment.beats : [];
    const raw = String(segment?.line ?? '');
    const text = plain(raw);
    if (!beats.length || beats.map((beat) => plain(beat?.text)).join('') !== text) continue;
    const edges = wordEdges(raw, plan.brand?.name);
    const near = (at, low, high) => edges.filter((edge) => edge > low && edge < high).sort((a, b) => Math.abs(a - at) - Math.abs(b - at) || b - a)[0];
    let start = 0;
    let wanted = 0;
    const kept = [];
    beats.forEach((beat, index) => {
      wanted += plain(beat.text).length;
      const end = index === beats.length - 1 ? text.length : near(wanted, start, text.length);
      if (end === undefined || end <= start) return;
      const part = text.slice(start, end);
      let big = null;
      if (Array.isArray(beat.big) && part.length >= 4) {
        const split = near(start + plain(beat.big[0]).length, start + 1, end - 1);
        if (split !== undefined) big = [text.slice(start, split), text.slice(split, end)];
      }
      kept.push({ ...beat, text: part, big });
      start = end;
    });
    if (start === text.length) segment.beats = kept;
  }
  return plan;
}

export function planProblems(plan, brief = '', maxLine = MAX_LINE_CHARS) {
  const problems = [];
  const segments = Array.isArray(plan?.segments) ? plan.segments : [];
  if (segments.length !== 4) problems.push('segments: need exactly 4');
  if (!['software', 'service', 'product'].includes(plan?.offerType)) problems.push('offerType: software, service or product');
  if (!plan?.people) problems.push('people: required');
  const broll = plan?.broll && typeof plan.broll === 'object' ? plan.broll : {};
  const shots = Object.keys(broll).length;
  if (shots < 3 || shots > 5) problems.push('broll: need 3 to 5 clips');
  segments.forEach((segment, index) => {
    const at = `segments[${index}]`;
    const line = String(segment?.line ?? '');
    const beats = Array.isArray(segment?.beats) ? segment.beats : [];
    if (plain(line).length < MIN_LINE_CHARS || plain(line).length > maxLine) problems.push(`${at}.line: ${MIN_LINE_CHARS} to ${maxLine} characters, now ${plain(line).length}`);
    if (CONTACT.test(line)) problems.push(`${at}.line: contact requests belong in cta.spoken only`);
    if (!segment?.setting || !segment?.mood) problems.push(`${at}: setting and mood are required`);
    if (beats.map((beat) => plain(beat?.text)).join('') !== plain(line)) problems.push(`${at}.beats: texts joined must equal line`);
    for (const beat of beats) {
      const visual = beat?.visual ?? {};
      if (plain(beat?.text).length > 12) problems.push(`${at}: a beat is longer than 12 characters`);
      if (beat?.big && plain(beat.big.join('')) !== plain(beat.text)) problems.push(`${at}: big must split the beat text itself, "${beat.text}"`);
      if (['card', 'chat'].includes(visual.kind) && plan?.offerType !== 'software') problems.push(`${at}: card and chat are only for software, use broll`);
      if (!VISUALS.has(visual.kind)) problems.push(`${at}: unknown visual`);
      if (visual.kind === 'broll' && !broll[visual.id]) problems.push(`${at}: broll ${visual.id} is not defined`);
      if (visual.kind === 'card' && (!visual.title || !visual.lines?.length)) problems.push(`${at}: card needs title and lines`);
      if (visual.kind === 'chat' && !visual.messages?.length) problems.push(`${at}: chat needs messages`);
    }
  });
  for (const [name, value, max] of [['cover.line1', plan?.cover?.line1, 6], ['cover.line2', plan?.cover?.line2, 6], ['cover.sub', plan?.cover?.sub, 9], ['cover.badge', plan?.cover?.badge, 6], ['cta.line1', plan?.cta?.line1, 7], ['cta.line2', plan?.cta?.line2, 7], ['topLine', plan?.topLine?.join(''), 14]]) {
    if (plain(value).length > max) problems.push(`${name}: at most ${max} characters`);
  }
  const uses = segments.flatMap((segment) => (Array.isArray(segment?.beats) ? segment.beats : []).map((beat) => beat?.visual?.id ?? null));
  const again = [...new Set(uses.filter((id, index) => id && uses.indexOf(id) < index && uses[index - 1] !== id))];
  if (again.length) problems.push(`broll ${again.join(', ')}: shown at two separate moments, use each clip once`);
  if (segments.some((segment) => plain(segment?.line).length > 14 && !/[，。！,.!、；]/u.test(segment.line))) problems.push('segments: every line needs commas or full stops where the speaker pauses');
  if (!plan?.presenter) problems.push('presenter: required');
  if (!plan?.cover?.line1 || !plan?.cover?.line2) problems.push('cover: line1 and line2 are required');
  if (!plan?.cta?.spoken || !plan?.cta?.button) problems.push('cta: spoken and button are required');
  if (plain(plan?.cta?.spoken).length > 24) problems.push('cta.spoken: at most 24 characters');
  const { presenter: _look, broll: _scenes, ...visible } = plan ?? {};
  const shown = JSON.stringify({ ...visible, segments: segments.map(({ line, beats }) => ({ line, beats })) });
  const crew = shown.match(CREW_TALK)?.[0];
  if (crew) problems.push(`"${crew}" is a direction to the film crew, carry it out and never say or show it`);
  if (PROMISE.test(shown)) problems.push('no guarantees, one-click or fully-automatic claims');
  const hype = [...new Set(shown.match(HYPE) ?? [])].filter((word) => !String(brief).includes(word));
  if (hype.length) problems.push(`words the brief does not use: ${hype.join(', ')}`);
  const known = new Set(digits(brief));
  const ids = new Set(Object.keys(broll).flatMap(digits));
  const invented = digits(shown).filter((value) => !known.has(value) && !ids.has(value) && !(plan?.brand?.name ?? '').includes(value));
  if (invented.length) problems.push(`numbers not in the brief: ${[...new Set(invented)].join(', ')}`);
  return problems;
}

/** Words that only make sense to whoever makes the film. */
const CREW_TALK = /(?:放进|用在|剪进)(?:片子|视频里|影片)|(?:照着|按照|参考)[^，。,]{0,6}(?:视频|照片|图片|素材)[^，。,]{0,4}拍|参考(?:视频|图片|素材)|(?:店面|门店)照片|分镜|镜头\d/u;

/** How the same story can be told. `say` directs the presenter, `plan` the writer. */
export const STYLES = {
  lively: { say: '语速快、有激情，像带货主播', plan: 'fast, bold and funny, like a top sales host' },
  calm: { say: '语气温柔、自然放松，像跟朋友聊天', plan: 'gentle and reassuring, like a friend talking; softer words, soft daylight, no shouting' },
  premium: { say: '沉稳自信、有质感，吐字清楚', plan: 'composed and refined; few words, elegant places, close details, no slang' },
  process: { say: '语气亲切、讲解清楚，像在旁边示范', plan: 'shows the work: 5 broll clips of hands, tools and steps; the presenter is on screen only for the first beat and the last beat, every other beat is broll, card or chat' },
};
export const styleOf = (plan) => STYLES[plan?.style] ?? STYLES.lively;

const promptFor = (maxLine) => `You are the creative director of short-video ads that stop the scroll. Turn the brief into one shooting plan. JSON only:
{"offerType":"software|service|product","style":"lively|calm|premium|process","brand":{"name":string,"say":"pinyin without tones"},"people":"English: ethnicity and look of ordinary people in the target market, e.g. Malaysian Chinese and Malay women","presenter":"English: age, look, hair, exact clothes; never green","topLine":["<=6 chars","<=8 chars"],
"cover":{"line1":"<=6 chars","line2":"<=6 chars","sub":"<=9 chars","badge":"<=6 chars"},
"segments":[{"setting":"English: place and light","mood":"English: emotion and gestures","line":"spoken Mandarin","beats":[{"text":"part of line, <=10 chars","big":["first part of text","KEY WORDS that end the text"] or null,"visual":{"kind":"presenter"} or {"kind":"broll","id":"b1"} or {"kind":"card","title":string,"lines":[string]} or {"kind":"chat","messages":[{"me":boolean,"text":string}]}}]}],
"broll":{"b1":"English: one silent 3-second real-life scene"},
"cta":{"spoken":string,"line1":"<=7 chars","line2":"<=7 chars","button":string,"sub":string}}
Rules:
- Exactly 4 segments: 1 hook as a bold challenge or the audience's sharpest pain; 2 why it hurts; 3 the offer, shown with card or chat visuals when it is software, or with process B-roll when it is a service; 4 relief. Each line has ${MIN_LINE_CHARS + 2} to ${maxLine - 2} Chinese characters without punctuation and sounds like a real person. Write normal commas and full stops into line so it can be spoken with pauses.
- beats joined together equal the line exactly. Change the picture every beat or two: roughly half presenter, half other visuals. Cut only where a speaker would pause: each beat is a complete phrase that makes sense alone, usually 4 to 8 characters. Wrong: 天天画 / 眼线贴睫毛. Right: 天天画眼线 / 贴睫毛. Use each broll clip at one moment only (one beat or two beats in a row).
- big only splits the words being spoken into two parts; it never adds other words. Break it where a person would pause, never inside a word. Use it on about half the beats.
- card and chat draw an app screen: only for software. A chat reply greets, answers or offers to help; it never says a booking is made, a price is agreed or a result is certain, unless the brief says the product does that. A shop or service shows real process, details and results in broll.
- The presenter is one host for the shop from start to end and talks TO the audience ("you"). She never pretends to be a past customer or to have had the treatment herself, and her clothes fit a host. One place can change per segment, not who she is.
- Never ask the viewer to message, click, add or contact inside segments. That belongs only in cta.spoken (at most 24 characters).
- cta.button and cta.sub stand inside the contact button. sub is one short thing the viewer can do or ask there, at most 9 characters, such as 先问清楚再决定; it never says who the ad is for. Wrong: 马来西亚美容院老板娘. Leave sub "" when there is nothing to add.
- Use only facts, prices and numbers in the brief: never invent a technique, material, benefit, time saving, service style or offer. Feelings and everyday situations are fine; a visible result (glowing skin, separated lashes) is a claim, so leave it out unless the brief says it. No guarantees. No question marks in on-screen words. No platform logos.
- style: ${Object.entries(STYLES).map(([name, style]) => `${name} = ${style.plan}`).join('; ')}. Take the one the brief or the customer's preferences ask for, in whatever words; otherwise lively.
- SHOP PHOTOS, if present, describe the customer's real place, devices and way of working. Use them: when can_be_shown_as_is is true, show the real picture by writing that broll entry as "OWN <id>: what it shows" (each id once, at most 3); otherwise write a broll scene that looks like it (same kind of room, device shape and colour, tool, hand movement step by step). At least 1 broll scene is always filmed new. Never name a device brand the brief does not name. In a filmed scene with the shop's device, describe it with the same shape, colour and lid every time and keep it partly out of frame, close on hands and client: only the real picture shows the whole machine.
- A filmed treatment scene shows the very treatment the brief is about. For facials the client lies on a facial bed with a towel round the hair; never a hairdresser's chair, hair washing or nail table. Name the bed, the towel and the hands in the scene.
- A filmed phone comes out with a black, dead screen: never film a phone lighting up or showing a message. For software show that moment as a chat visual; otherwise film the busy hands, with no phone in the picture.
- The brief mixes two kinds of words: what to tell the viewer, and directions for you (which photo or clip to use, what to film like what, length, style, what to leave out). Directions are carried out, never spoken or shown. Wrong line: 店面照片直接放进片子,手法照着视频拍.
- CUSTOMER PREFERENCES, if present, are how this customer likes videos made. They are never a source of facts about the shop.
- Respect every "must not appear" item in the brief. People, shops and clothing must fit the target market.
- A reference breakdown, if present, gives METHOD only (hook type, order, pace). Never copy its words, numbers or people.`;

// A second reader: the writer is a poor judge of what it made up.
const REVIEW = `You check an ad before money is spent. List only INVENTED FACTS: a technique, material, ingredient, number, duration, time or money saving, certificate, customer count, facility (such as a separate room), service promise, free offer, measurable result, or a first-person story of having been a customer ("I had it done", "mine feel natural") that the BRIEF does not state and that a customer could later hold the shop to. Do NOT list: rewording or emphasis of something in the brief, saying who it is for when the brief names that audience, feelings, everyday situations, the audience's problem, or how the generic service is normally done. An empty list is the usual answer. JSON only: {"unsupported":[{"text":string,"why":string}]}`;

/** Small words that only name the viewer ("马来西亚美容院老板娘"): a note for whoever makes the ad, not something to read on a button. */
const NAMES_VIEWER = /(?:老板娘?|老闆娘?|店主|店长|人群|客群|受众|女性|女士|女生|男士|妈妈|宝妈|上班族|白领|学生|人士|顾客|客户)(?:们|看)?$/u;
const ACTION = /问|聊|看看|找|约|领|试|查|了解|咨询|联系|回复|预约/u;

/** Repairs what needs no judgement, so a slip never costs another model call. */
export function tidyPlan(plan) {
  const sub = plain(plan?.cta?.sub);
  if (NAMES_VIEWER.test(sub) && !ACTION.test(sub)) plan.cta.sub = '';
  if (!Array.isArray(plan?.segments)) return plan;
  const shown = new Set();
  let last = null;
  for (const segment of plan.segments) {
    if (!Array.isArray(segment?.beats)) continue;
    const edges = wordEdges(segment.line, plan.brand?.name);
    let at = 0;
    segment.beats = segment.beats.flatMap((beat) => {
      const start = at;
      const end = start + plain(beat?.text).length;
      at = end;
      if (end - start <= 12) return [beat];
      const middle = edges.filter((edge) => edge - start >= 3 && end - edge >= 3 && edge - start <= 12 && end - edge <= 12)
        .sort((a, b) => Math.abs(a - (start + end) / 2) - Math.abs(b - (start + end) / 2))[0];
      if (middle === undefined) return [beat];
      const text = plain(beat.text);
      return [{ ...beat, text: text.slice(0, middle - start), big: null }, { ...beat, text: text.slice(middle - start), big: null }];
    });
    for (const beat of segment.beats) {
      if (beat?.big && plain([beat.big].flat().join('')) !== plain(beat.text)) beat.big = null;
      const id = beat?.visual?.kind === 'broll' ? beat.visual.id : null;
      if (id && id !== last && shown.has(id)) beat.visual = { kind: 'presenter' };
      last = beat?.visual?.kind === 'broll' ? beat.visual.id : null;
      if (last) shown.add(last);
    }
  }
  // An unused scene would be shot and paid for without ever being shown.
  const used = new Set(plan.segments.flatMap((segment) => (segment?.beats ?? []).map((beat) => beat?.visual?.id)));
  if (plan.broll && Object.keys(plan.broll).filter((id) => used.has(id)).length >= 3) {
    plan.broll = Object.fromEntries(Object.entries(plan.broll).filter(([id]) => used.has(id)));
  }
  return plan;
}

/** Rules first, then a second reader for invented facts. */
async function checkPlan(plan, { brief, text, maxLine, ask, options }) {
  const problems = planProblems(plan, brief, maxLine);
  const own = Object.values(plan.broll ?? {}).map((scene) => String(scene).match(/^OWN (\w+)/)?.[1]).filter(Boolean);
  const wrong = own.filter((id, index) => !(options.showable ?? []).includes(id) || own.indexOf(id) < index);
  if (wrong.length) problems.push(`broll: OWN ${wrong.join(', ')} can not be shown, describe a new scene instead`);
  if (problems.length) return problems;
  const shown = { topLine: plan.topLine, cover: plan.cover, lines: plan.segments.map((segment) => segment.line), cards: plan.segments.flatMap((segment) => segment.beats.map((beat) => beat.visual).filter((visual) => visual.lines || visual.messages)), cta: plan.cta };
    const { unsupported } = await ask({ prompt: `${REVIEW}\n\nBRIEF:\n${text}\n\nAD:\n${JSON.stringify(shown)}` }, options);
    return (Array.isArray(unsupported) ? unsupported : []).map((item) => `not supported by the brief, remove or rephrase: "${item.text}"`);
}

export async function makePlan({ brief, reference = null, style = null, preferences = [], photos = null }, options = {}) {
  const ask = options.ask ?? askJson;
  const text = String(brief).slice(0, 6000);
  const maxLine = options.maxLineChars ?? MAX_LINE_CHARS;
  const base = `${promptFor(maxLine)}\n\nBRIEF:\n${text}${reference ? `\n\nREFERENCE BREAKDOWN:\n${JSON.stringify(reference).slice(0, 6000)}` : ''}${photos ? `\n\nSHOP PHOTOS:\n${JSON.stringify(photos).slice(0, 5000)}` : ''}${preferences.length ? `\n\nCUSTOMER PREFERENCES:\n- ${preferences.join('\n- ').slice(0, 2000)}` : ''}${STYLES[style] ? `\n\nThe customer chose style: ${style}` : ''}`;
  const check = (plan) => checkPlan(plan, { brief, text, maxLine, ask, options });
  const read = async (prompt) => { const plan = tidyPlan(alignBeats(await ask({ prompt }, options))); return { plan, problems: await check(plan) }; };
  // Writing drafts side by side takes as long as one, and one of them usually passes.
  const drafts = await Promise.allSettled(Array.from({ length: options.drafts ?? 1 }, () => read(base)));
  const written = drafts.flatMap((draft) => (draft.status === 'fulfilled' ? [draft.value] : []));
  if (!written.length) throw drafts[0].reason;
  let { plan, problems } = written.sort((a, b) => a.problems.length - b.problems.length)[0];
  const seen = new Set();
  for (let repair = 0; problems.length && repair < 3; repair += 1) {
    problems.forEach((problem) => seen.add(problem));
    ({ plan, problems } = await read(`${base}\n\nYour previous plan:\n${JSON.stringify(plan)}\n\nFix every problem below, do not bring back an earlier one, keep the rest, and return the whole plan:\n- ${[...seen].join('\n- ')}`));
  }
  if (problems.length) throw new Error(`viral_plan_invalid:${problems.slice(0, 4).join('|')}`);
  return plan;
}

const PARTS = /^(presenter|people|style|topLine|cover|cta|segments\[[0-3]\]|broll\.\w+)$/;
/** Takes only the named parts from the rewrite; everything else stays as the customer saw it. */
export function mergeRevision(before, after, parts) {
  const plan = structuredClone(before);
  for (const part of parts) {
    const segment = part.match(/^segments\[(\d)\]$/);
    if (segment) { if (after.segments?.[segment[1]]) plan.segments[segment[1]] = after.segments[segment[1]]; }
    else if (part.startsWith('broll.')) { const id = part.slice(6); if (after.broll?.[id]) plan.broll[id] = after.broll[id]; }
    else if (after[part] !== undefined) plan[part] = after[part];
  }
  // A changed line may use a new scene.
  for (const segment of plan.segments) for (const beat of segment.beats) {
    const id = beat.visual?.id;
    if (id && !plan.broll[id] && after.broll?.[id]) plan.broll[id] = after.broll[id];
  }
  return plan;
}

const REVISE = `The customer has seen the finished ad below and asks for a change. Work out what they really mean, change as few parts as possible, and keep every other part word for word: each changed line or scene has to be filmed again and costs time and money. Wording on screen, cover, top line and closing card cost nothing. JSON only:
{"understood":"one plain sentence in the customer's language: what will change","parts":["only from: presenter, people, style, topLine, cover, cta, segments[0], segments[1], segments[2], segments[3], broll.<id>"],"plan":{the whole plan in the same format, with the change made},"lasting":["a preference the customer states as lasting or as a dislike that would apply to their next video too, in their language; usually empty"]}
- presenter, people and style refilm the whole ad: name them only when the customer asks for another person, look or overall style.
- "beats" of a changed line must again join to the line exactly.`;

/** Changes an approved plan the way the customer asks, touching nothing else. */
export async function revisePlan({ plan: before, request, brief, preferences = [], photos = null }, options = {}) {
  const ask = options.ask ?? askJson;
  const text = String(brief).slice(0, 6000);
  // What the customer asks for in the change may state new facts, such as a price.
  const facts = `${text}\n${request}`;
  const maxLine = options.maxLineChars ?? MAX_LINE_CHARS;
  const base = `${promptFor(maxLine)}\n\n${REVISE}\n\nBRIEF:\n${text}${photos ? `\n\nSHOP PHOTOS:\n${JSON.stringify(photos).slice(0, 5000)}` : ''}${preferences.length ? `\n\nCUSTOMER PREFERENCES:\n- ${preferences.join('\n- ').slice(0, 2000)}` : ''}\n\nFINISHED AD:\n${JSON.stringify(before)}\n\nCUSTOMER ASKS:\n${String(request).slice(0, 2000)}`;
  let problems = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const answer = await ask({ prompt: `${base}${problems.length ? `\n\nYour last answer had these problems, fix them:\n- ${problems.join('\n- ')}` : ''}` }, options);
    const parts = [...new Set(Array.isArray(answer?.parts) ? answer.parts : [])].filter((part) => PARTS.test(part));
    if (!parts.length || !answer.plan) { problems = ['parts: name at least one part, and return the whole plan']; continue; }
    const plan = tidyPlan(alignBeats(mergeRevision(before, answer.plan, parts)));
    problems = await checkPlan(plan, { brief: facts, text: facts, maxLine, ask, options });
    if (!problems.length) return { plan, parts, understood: String(answer.understood ?? '').slice(0, 200), lasting: (Array.isArray(answer.lasting) ? answer.lasting : []).map((item) => String(item).slice(0, 120)).slice(0, 3) };
  }
  throw new Error(`viral_revision_invalid:${problems.slice(0, 4).join('|')}`);
}

export const presenterPrompt = (plan, segment, first) => [
  first
    ? `Photorealistic vertical handheld phone video, 9:16. Presenter: ${plan.presenter}, with a small wireless lapel mic.`
    : 'Use the person in the reference image as the only presenter: identical face, hair, clothes and lapel mic. Ignore the background of the reference image. Photorealistic vertical handheld phone video.',
  `Location: ${segment.setting}. ${segment.mood}.`,
  'Starts speaking at once, fast and punchy like a top sales host, and finishes the whole line before the clip ends.',
  `Says in Mandarin Chinese, exactly: "${segment.line}"`,
  plan.brand?.name && segment.line.includes(plan.brand.name) ? `The name ${plan.brand.name} must be pronounced clearly as "${plan.brand.say}".` : '',
  'Every sign and surface is blank. No subtitles, no on-screen text, no logos, no background music.',
].filter(Boolean).join(' ');
export const brollPrompt = (scene, people) => `Photorealistic vertical handheld phone video, 9:16. ${scene} Everyone in it is ${people}. Natural skin texture and light. Nobody speaks. No on-screen text, no logos, no music.`;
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
