// Flow version of the full-video engine (#3933, #4775): same plan, checks and
// edit as the Gemini route, but every clip is shot by Google Flow on the
// owner's own computer. The existing studio4 stays untouched as the fallback.
//   node worker/flow/studio5.mjs <job.json> <output folder>
// job.json: { "brief": string, "market": "MY", "customer": string, "presenterTier": "original" | "lite", "maxPoints": 200 }
// FLOW_RUNNER_DIR points at the local flow-runner folder.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { access, appendFile, copyFile, mkdir, readFile, readdir, rename, statfs, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beatTimes, makePlan, plain, planProblems, revisePlan, styleOf } from '../../api/_viral-plan.mjs';
import { flowTabs, openChrome, turnstile } from './flow-tabs.mjs';
import { forWriter, ownClip, ownScene, readMaterials } from './materials.mjs';
import { composeAd, run as ffmpeg } from '../../api/_viral-compose.mjs';

const GOOD_ENOUGH = 0.85;
// No second take of an unclear line is started after this much filming time.
const REDO_UNTIL_MS = 5 * 60_000;
const MOSTLY_WRONG = 0.5;
const MAX_VOICE_TAKES = 3;
// Flow clips are 8 seconds; on 2026-12-23 a 34-character line lost its ending.
const MAX_LINE = 28;

const TRAD_TO_SIMP = new Map([
  ['聯', '联'], ['廣', '广'], ['員', '员'], ['預', '预'], ['約', '约'], ['療', '疗'],
  ['護', '护'], ['臉', '脸'], ['讓', '让'], ['們', '们'], ['說', '说'], ['話', '话'],
  ['動', '动'], ['價', '价'], ['錢', '钱'], ['買', '买'], ['賣', '卖'], ['體', '体'],
  ['驗', '验'], ['業', '业'], ['務', '务'], ['時', '时'], ['間', '间'], ['題', '题'],
  ['寫', '写'], ['幫', '帮'], ['給', '给'], ['這', '这'], ['個', '个'], ['沒', '没'],
  ['過', '过'], ['還', '还'], ['來', '来'], ['開', '开'], ['關', '关'], ['裡', '里'],
  ['專', '专'], ['產', '产'], ['術', '术'], ['錯', '错'], ['認', '认'], ['確', '确'],
  ['詢', '询'], ['訊', '讯'], ['號', '号'], ['點', '点'], ['擊', '击'], ['絡', '络'],
  ['視', '视'], ['頻', '频'], ['畫', '画'], ['鏡', '镜'], ['頭', '头'], ['聲', '声'],
  ['詞', '词'], ['換', '换'], ['準', '准'], ['備', '备'], ['選', '选'], ['擇', '择'],
  ['優', '优'], ['數', '数'], ['據', '据'], ['訂', '订'], ['單', '单'], ['記', '记'],
  ['錄', '录'], ['報', '报'], ['試', '试'], ['請', '请'], ['問', '问'], ['復', '复'],
  ['簡', '简'], ['輕', '轻'], ['鬆', '松'], ['實', '实'], ['際', '际'], ['網', '网'],
  ['頁', '页'], ['結', '结'], ['構', '构'], ['總', '总'], ['館', '馆'], ['醫', '医'],
  ['妝', '妆'], ['髮', '发'], ['紋', '纹'], ['繡', '绣'], ['脫', '脱'], ['潔', '洁'],
  ['膚', '肤'], ['齡', '龄'], ['緊', '紧'], ['緻', '致'], ['補', '补'], ['濕', '湿'],
  ['潤', '润'], ['養', '养'], ['顏', '颜'], ['鹿', '鹿'],
]);
const DIGIT_TO_ZH = { 0: '零', 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 7: '七', 8: '八', 9: '九' };
const CORE_REQUIRED_TERMS = ['AI广告员工', 'AI员工', 'AI', 'WhatsApp'];
const BRAND_SUFFIX_RE = /(?:广告投放)?ai(?:广告)?员工$|ai$|广告投放$|美容院$|美睫$|医美$|皮肤管理$/i;

/** Common Flow-mispronounced phrases and clearer spoken substitutes (D-341). */
export const EASY_WORD_SUBSTITUTIONS = [
  ['投放人群', '投放客人'],
  ['精准人群', '精准客人'],
  ['人群', '客人'],
  ['客群', '客人'],
  ['转化率', '成交率'],
  ['获客', '找客人'],
];

/** Lossless normalization for ASR/script comparison: fold traditional chars,
 * lowercase, and strip punctuation/spaces (collapsing "a i" -> "ai"). */
export function normalizeVoiceText(text) {
  let out = '';
  for (const ch of String(text ?? '')) out += TRAD_TO_SIMP.get(ch) ?? ch;
  return out.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count += 1;
    pos += needle.length;
  }
  return count;
}

const digitsToZh = (digits) => [...String(digits)].map((d) => DIGIT_TO_ZH[d] ?? d).join('');
const PRODUCTION_TOOLS = Symbol('studio5.localTools');

function countDigitCodeOccurrences(haystack, digits) {
  if (!digits) return 0;
  const arabicRe = new RegExp(`(?<!\\d)${digits}(?!\\d)`, 'g');
  const zhDigits = digitsToZh(digits);
  const zhRe = new RegExp(`(?<![零〇一二两三四五六七八九])${zhDigits}(?![零〇一二两三四五六七八九])`, 'g');
  return (haystack.match(arabicRe)?.length ?? 0) + (haystack.match(zhRe)?.length ?? 0);
}

/** Single fail-closed voiceover verification gate (D-341, #5651). */
export async function verifyVoiceLine(clip, expectedLine, { brand = '', scoreFn, folder, requiredTerms = [], allowLegacyNumericScore = false } = {}) {
  const declaredBrand = String(brand ?? '').trim();
  const normBrand = normalizeVoiceText(declaredBrand);
  const normExpected = normalizeVoiceText(expectedLine);
  let raw;
  try {
    raw = await scoreFn(clip, expectedLine, folder);
  } catch (error) {
    return {
      ok: false, unverified: true, reason: 'CHECKER_UNAVAILABLE', score: null, heard: '',
      brandCheck: normBrand ? 'UNVERIFIED' : 'SKIPPED_NO_BRAND', missingTerms: [], error: String(error?.message ?? error), legacyScoreOnly: false,
    };
  }
  if (raw === null || raw === undefined) {
    return {
      ok: false, unverified: true, reason: 'CHECKER_UNAVAILABLE', score: null, heard: '',
      brandCheck: normBrand ? 'UNVERIFIED' : 'SKIPPED_NO_BRAND', missingTerms: [], legacyScoreOnly: false,
    };
  }
  // Numeric-only scores lack `heard` transcript and fail closed by default (AC12).
  // Only legacy non-production test stubs under `node --test` opt into legacyScoreOnly.
  if (typeof raw === 'number') {
    if (Number.isNaN(raw)) {
      return {
        ok: false, unverified: true, reason: 'CHECKER_UNAVAILABLE', score: null, heard: '',
        brandCheck: normBrand ? 'UNVERIFIED' : 'SKIPPED_NO_BRAND', missingTerms: [], legacyScoreOnly: false,
      };
    }
    if (!allowLegacyNumericScore) {
      return {
        ok: false, unverified: true, reason: 'NO_HEARD', score: raw, heard: '',
        brandCheck: normBrand ? 'UNVERIFIED' : 'SKIPPED_NO_BRAND', missingTerms: [], legacyScoreOnly: false,
      };
    }
    const ok = raw >= GOOD_ENOUGH;
    return {
      ok, unverified: false, reason: ok ? 'OK' : 'LOW_SCORE', score: raw, heard: null,
      brandCheck: normBrand ? 'NOT_IN_LINE' : 'SKIPPED_NO_BRAND', missingTerms: [], legacyScoreOnly: true,
    };
  }
  const score = typeof raw.score === 'number' && !Number.isNaN(raw.score) ? raw.score : null;
  const heard = typeof raw.heard === 'string' ? raw.heard : '';
  if (score === null) {
    return {
      ok: false, unverified: true, reason: 'CHECKER_UNAVAILABLE', score: null, heard,
      brandCheck: normBrand ? 'UNVERIFIED' : 'SKIPPED_NO_BRAND', missingTerms: [], legacyScoreOnly: false,
    };
  }
  if (!heard.trim()) {
    return {
      ok: false, unverified: true, reason: 'NO_HEARD', score, heard: '',
      brandCheck: normBrand ? 'UNVERIFIED' : 'SKIPPED_NO_BRAND', missingTerms: [], legacyScoreOnly: false,
    };
  }
  const normHeard = normalizeVoiceText(heard);
  let brandCheck = 'SKIPPED_NO_BRAND';
  if (normBrand) {
    let targetBrand = normBrand;
    let expectedBrandCount = countOccurrences(normExpected, targetBrand);
    if (expectedBrandCount === 0) {
      const stem = normBrand.replace(BRAND_SUFFIX_RE, '');
      if (stem.length >= 2 && stem !== normBrand) {
        const stemCount = countOccurrences(normExpected, stem);
        if (stemCount > 0) {
          targetBrand = stem;
          expectedBrandCount = stemCount;
        }
      }
    }
    if (expectedBrandCount === 0) brandCheck = 'NOT_IN_LINE';
    else brandCheck = countOccurrences(normHeard, targetBrand) >= expectedBrandCount ? 'PASSED' : 'FAILED';
  }
  const missingTerms = [];
  const terms = new Set([...CORE_REQUIRED_TERMS, ...requiredTerms]);
  for (const digits of String(expectedLine ?? '').match(/\d{2,}/g) ?? []) terms.add(digits);
  for (const term of terms) {
    const normTerm = normalizeVoiceText(term);
    if (!normTerm) continue;
    const isDigitCode = /^\d{2,}$/.test(normTerm);
    const expectedCount = isDigitCode
      ? countDigitCodeOccurrences(normExpected, normTerm)
      : countOccurrences(normExpected, normTerm);
    if (expectedCount === 0) continue;
    const actualCount = isDigitCode
      ? countDigitCodeOccurrences(normHeard, normTerm)
      : countOccurrences(normHeard, normTerm);
    if (actualCount < expectedCount) missingTerms.push(term);
  }
  const brandFailed = brandCheck === 'FAILED';
  const termsFailed = missingTerms.length > 0;
  const scoreFailed = score < GOOD_ENOUGH;
  const ok = !brandFailed && !termsFailed && !scoreFailed;
  const reason = ok ? 'OK' : brandFailed ? 'BRAND_MISMATCH' : termsFailed ? 'TERM_MISMATCH' : 'LOW_SCORE';
  return { ok, unverified: false, reason, score, heard, brandCheck, missingTerms, legacyScoreOnly: false };
}

/** Replaces one hard-to-pronounce phrase in segment.line + beats (text & big) in place. */
export function applyWordReplacement(segment, usedPairs = []) {
  const already = new Set(usedPairs.map((item) => item.from));
  for (const [from, to] of EASY_WORD_SUBSTITUTIONS) {
    if (already.has(from) || !String(segment?.line ?? '').includes(from)) continue;
    segment.line = segment.line.replaceAll(from, to);
    for (const beat of segment.beats ?? []) {
      if (typeof beat.text === 'string') beat.text = beat.text.replaceAll(from, to);
      if (Array.isArray(beat.big)) beat.big = beat.big.map((part) => (typeof part === 'string' ? part.replaceAll(from, to) : part));
    }
    return { from, to };
  }
  return null;
}

/** Switches all presenter beats in a segment to a non-lip-sync visual (broll/card/chat).
 * Returns false if no valid replacement visual is available. */
export function switchSegmentToNonPresenterVisuals(segment, plan, broll = {}) {
  const beats = Array.isArray(segment?.beats) ? segment.beats : [];
  const validVisual = (visual) => {
    if (!visual || visual.kind === 'presenter') return false;
    if (visual.kind === 'broll') return Boolean(visual.id && broll[visual.id]);
    return visual.kind === 'card' || visual.kind === 'chat';
  };
  let replacement = beats.map((beat) => beat.visual).find(validVisual) ?? null;
  if (!replacement) {
    const availableBrollId = Object.keys(broll).find((id) => Boolean(broll[id]));
    if (availableBrollId) replacement = { kind: 'broll', id: availableBrollId };
  }
  if (!replacement && plan?.offerType === 'software') {
    const title = plan.cover?.line1 || plan.brand?.name || '重点说明';
    const lines = beats.map((beat) => beat.text).filter(Boolean).slice(0, 3);
    if (lines.length) replacement = { kind: 'card', title, lines };
  }
  if (!replacement) return false;
  for (const beat of beats) {
    if (!validVisual(beat.visual)) beat.visual = structuredClone(replacement);
  }
  return true;
}
// Points one request may cost. The presenter uses the original model: Lite can
// not extend a clip, so its presenter changes face and clothes between lines.
const POINTS = { original: 30, lite: 7 };
const LITE = '【模型要求】这次请务必使用 Veo 3.1 Lite（最省点数的 Lite 模型）来生成，不要用 Fast 或 Quality。';
const CLEAN = '画面上不要任何字幕、标题字、贴纸和平台图标，背景墙上不要任何字母、文字或招牌，屏幕留空；真实手持拍摄质感，自然光，人物自然。';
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

// The cheap model needs it said, or its people do not match the presenter.
const looks = (people) => (/Chinese/i.test(people) ? '（东亚华人面孔）' : '');
export const presenterText = (plan, segment, lite = false) => [...(lite ? [LITE] : []),
  `${ASK}主播：${plan.presenter}，衣领夹着小麦克风。地点：${segment.setting}。状态：${segment.mood}。正面对着镜头，一开始就说话，${styleOf(plan).say}。`,
  `口播（自然的普通话，一口气说完，逐字）：「${segment.line}」`, CLEAN, '不要背景音乐。'].join('\n');
/** The same person from her picture, so her lines can be filmed side by side. */
export const likeText = (plan, segment, lite = false) => [...(lite ? [LITE] : []),
  `${ASK}主播就是参考图里的这个人：同样的脸、发型、衣服和领夹麦。地点和参考图一样。状态：${segment.mood}。正面对着镜头，一开始就说话，${styleOf(plan).say}。`,
  `口播（自然的普通话，一口气说完，逐字）：「${segment.line}」`, CLEAN, '不要背景音乐。'].join('\n');
/** Flow takes some clips away after filming them and gives no reason; the same
 * words were taken away three times in a row on 2026-12-26. Asked again without
 * the strong feeling, still from her picture, so the film keeps one face. */
export const calmText = (plan, segment, lite = false) => [...(lite ? [LITE] : []),
  `${ASK}主播就是参考图里的这个人：同样的脸、发型、衣服和领夹麦。地点和参考图一样。表情自然放松，动作不大。正面对着镜头，一开始就说话。`,
  `口播（自然的普通话，一口气说完，逐字）：「${segment.line}」`, CLEAN, '不要背景音乐。'].join('\n');
export const extendText = (segment, plan = {}) => [
  `把刚才这段视频向后延长 8 秒，直接生成，不要提问。同一个人、同样的脸、发型、衣服和领夹麦，继续对着镜头说话，${plan.style && plan.style !== 'lively' ? styleOf(plan).say : '语速快、有激情'}。状态：${segment.mood}。`,
  `口播（自然的普通话，一口气说完，逐字）：「${segment.line}」`, CLEAN, '不要背景音乐。'].join('\n');
// Flow keeps failing on scenes that name a messaging platform.
export const sceneText = (plan, scene) => [LITE, `${ASK}只要画面和现场环境声，不要任何人说话、不要旁白、不要音乐。`, `场景：${scene.replace(/whats\s*app/gi, '聊天软件')}。画面里的人都是：${plan.people}${looks(plan.people)}，穿长袖上班服或工作服。`, CLEAN].join('\n');
export const coverText = (plan) => [LITE, `${ASK}人物：${plan.presenter}${looks(plan.presenter)}。半身居中，背景是完全均匀的纯绿色幕布。全程保持一个夸张的惊喜表情：张嘴、睁大眼、一只手指向上方。不说话。`, CLEAN, '不要音乐。'].join('\n');

const RATE = 16000;
/** Spoken stretches in 16 kHz mono sound. The bar sits between this clip's own
 * room noise and its own voice level, so a street scene works like a studio. */
export function speechFrom(pcm) {
  const step = RATE / 50;
  const levels = Array.from({ length: Math.floor(pcm.length / step) }, (_, frame) => {
    let power = 0;
    for (let index = 0; index < step; index += 1) power += (pcm[frame * step + index] / 32768) ** 2;
    return 10 * Math.log10(power / step + 1e-9);
  });
  const smooth = levels.map((_, index) => { const near = levels.slice(Math.max(0, index - 2), index + 3); return near.reduce((sum, value) => sum + value, 0) / near.length; });
  const sorted = [...smooth].sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.05)];
  const high = sorted[Math.floor(sorted.length * 0.9)];
  if (!(high - low > 8)) return []; // no voice standing out from the room
  const bar = low + 0.35 * (high - low);
  const speech = [];
  let from = null;
  let quiet = 0;
  const close = (end) => { if (from !== null && end - from >= 5) speech.push({ start: from / 50, end: end / 50 }); from = null; quiet = 0; };
  smooth.forEach((level, frame) => {
    if (level > bar) { from ??= frame; quiet = 0; } else if (from !== null && (quiet += 1) >= 8) close(frame - quiet + 1);
  });
  close(smooth.length - quiet);
  return speech;
}

/** Gives each spoken stretch its words: whole clauses where that fits the
 * lengths best, plain proportion when there are more pauses than clauses. */
export function phrasesFor(line, speech) {
  const clauses = String(line).split(/[，。！？、；,.!?;]/u).map(plain).filter(Boolean);
  const text = clauses.join('');
  const total = speech.reduce((sum, part) => sum + part.end - part.start, 0);
  if (clauses.length >= speech.length) {
    const pace = total / text.length;
    const best = (clause, part) => {
      const left = speech.length - part;
      if (!left) return clause === clauses.length ? { cost: 0, cut: [] } : null;
      let found = null;
      for (let end = clause + 1; end <= clauses.length - left + 1; end += 1) {
        const rest = best(end, part + 1);
        if (!rest) continue;
        const cost = rest.cost + (speech[part].end - speech[part].start - clauses.slice(clause, end).join('').length * pace) ** 2;
        if (!found || cost < found.cost) found = { cost, cut: [end, ...rest.cut] };
      }
      return found;
    };
    let from = 0;
    return best(0, 0).cut.map((end, index) => { const phrase = { ...speech[index], text: clauses.slice(from, end).join('') }; from = end; return phrase; });
  }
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

/** Flow says so in chat when the account is empty; asking again can not help. */
export function outOfPoints(result) {
  const text = [result.agentText, ...(result.autoReplies ?? []).map((item) => item.question)].join('\n');
  const [, left] = text.match(/(?:仅剩|仅余|只剩)\s*(\d+)\s*(?:积分|点数|点)/u) ?? [];
  if (left === undefined) {
    const english = text.match(/only (?:have )?(\d+) (?:\w+ )?credits?|(not enough|insufficient|out of) (?:\w+ )?credits/i);
    return english ? `剩 ${english[1] ?? '不够的'} 点` : null;
  }
  const [, refresh] = text.match(/(\d{4}-\d\d-\d\d \d\d:\d\d UTC)\s*刷新/u) ?? [];
  return `剩 ${left} 点${refresh ? `，${refresh} 刷新` : ''}`;
}

/** Everything that touches the local machine; tests replace it. */
export function localTools(runner, { customer, market }) {
  const python = path.join(runner, 'asr-venv', 'Scripts', 'python.exe');
  // Chrome profiles that may hold the wanted account; the runner checks the
  // account before it submits anything, so trying one costs no points.
  const list = (value) => String(value || '').split(';').map((item) => item.trim()).filter(Boolean);
  const profiles = list(process.env.FLOW_PROFILES);
  // The owner's own paid accounts in order of preference. One that runs out of
  // points, or is not signed in, is skipped for the rest of this job.
  const accounts = list(process.env.FLOW_ACCOUNTS || process.env.FLOW_ACCOUNT);
  const profileOf = new Map();
  const skipped = new Map();
  // One Chrome stays open for the whole film and works in several tabs. When this
  // is switched off (FLOW_TABS=0), the older one-at-a-time runner does the work.
  let tabs = null;
  const tabsWork = Boolean(profiles.length) && process.env.FLOW_TABS !== '0';
  const signedOut = new Set(); // no account at all in it, so no use to any account
  let broken = null; // opening failed twice: say so at once instead of trying for every clip
  const saving = turnstile();
  const runnerTurn = turnstile();
  const opening = turnstile();
  const openTabs = (owner, email, folder) => opening(async () => {
    if (tabs?.owner === owner) return tabs;
    if (tabs) { await tabs.close(); tabs = null; }
    const { chromium } = createRequire(path.join(runner, 'package.json'))('playwright');
    // Which Chrome said what, without account names: "wrong account" and "not
    // signed in" need different things from the owner.
    const tried = [];
    const account = accounts.findIndex((item) => item === email) + 1;
    const note = (profile, text) => { tried.push(`account ${account} | Chrome ${profiles.indexOf(profile) + 1} | ${text}`); };
    const record = () => appendFile(path.join(folder, 'why-accounts.txt'), `${tried.join('\n')}\n`).catch(() => {});
    for (const profile of profileOf.has(owner) ? [profileOf.get(owner)] : profiles) {
      if (signedOut.has(profile)) continue;
      if (!(await exists(profile))) { note(profile, 'no such folder'); continue; }
      const chrome = await openChrome({ chromium, profile, downloads: path.join(os.tmpdir(), 'studio5-downloads') });
      const found = flowTabs({ ...chrome, email, log: (text) => console.log(text) });
      // Keep the picture of the first Chrome, the one meant for this account.
      const proof = await exists(path.join(folder, 'why.txt')) ? null : folder;
      try { await found.verify(proof); } catch (error) {
        await chrome.close();
        note(profile, `${error.code ?? 'ERROR'}: ${String(error.message).split('\n')[0].slice(0, 100)}`);
        if (error.code === 'NOT_LOGGED_IN') signedOut.add(profile);
        if (!['WRONG_ACCOUNT', 'NOT_LOGGED_IN'].includes(error.code)) await record();
        if (['WRONG_ACCOUNT', 'NOT_LOGGED_IN'].includes(error.code)) continue;
        throw error;
      }
      profileOf.set(owner, profile);
      tabs = { ...found, owner };
      return tabs;
    }
    await record();
    return null;
  });
  let mayUpload = false;
  try { mayUpload = JSON.parse(readFileSync(path.join(import.meta.dirname, 'consent.json'), 'utf8')).ownGeneratedPictures === true; } catch { /* no yes on file */ }
  return {
    [PRODUCTION_TOOLS]: true,
    /** How many clips may be filmed at once. */
    get lanes() { return tabsWork ? 4 : 1; },
    /** The owner's own yes to Flow's question about pictures, for pictures this
     * program made itself. A customer's photos need the customer's word instead. */
    get mayUpload() { return tabsWork && mayUpload; },
    async close() { await tabs?.close(); tabs = null; },
    /** Everything filming needs, looked at once before a point is spent: all faults together, not one per run. */
    async ready(folder) {
      const faults = [];
      if (!(await exists(python)) || !(await exists(path.join(runner, 'qa_voice.py')))) faults.push('speech_checker_missing');
      const disk = await statfs(folder).catch(() => null);
      if (disk && disk.bavail * disk.bsize < 3e9) faults.push('disk_nearly_full');
      if (tabsWork) {
        let open = null;
        let why = 'flow_account_not_logged_in';
        if (!accounts.length) accounts.push(...list((await readJson(path.join(runner, 'config.json'), {})).flowEmail));
        for (const email of accounts) {
          const owner = createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 8);
          try { open = await openTabs(owner, email, folder); } catch (error) { why = `chrome_failed:${error.code ?? ''} ${String(error.message).split('\n')[0]}`; }
          if (open) break;
        }
        if (!open) faults.push(why);
      }
      return faults;
    },
    /** The same writer, looking at pictures in one folder and nothing else. */
    async look({ prompt, folder }) {
      const seen = await command('claude', ['-p', '--output-format', 'text', '--strict-mcp-config', '--no-session-persistence', '--model', 'sonnet', '--allowedTools', 'Read'], { input: prompt, cwd: folder, timeoutMs: 180_000, shell: process.platform === 'win32' });
      const json = seen.stdout.match(/\{[\s\S]*\}/);
      if (seen.code !== 0 || !json) throw new Error(`flow_look_failed:${(seen.stderr || seen.stdout).slice(-200)}`);
      return JSON.parse(json[0]);
    },
    /** Her outline without the room, for the cover; false when it can not be made. */
    async cut(picture, output) {
      const { code } = await command(python, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'cut_out.py'), picture, output], { timeoutMs: 90_000 });
      return code === 0 && await exists(output);
    },
    async ask({ prompt }) {
      // An empty folder and no connectors: the writer needs the brief, not a
      // project to read. An older claude without these options gets a plain call.
      const cwd = path.join(os.tmpdir(), 'studio5-writer');
      await mkdir(cwd, { recursive: true });
      let last;
      for (const lean of [['--strict-mcp-config', '--no-session-persistence', '--model', 'sonnet'], []]) {
        last = await command('claude', ['-p', '--output-format', 'text', ...lean], { input: prompt, cwd, timeoutMs: 180_000, shell: process.platform === 'win32' });
        const json = last.stdout.match(/\{[\s\S]*\}/);
        if (last.code === 0 && json) { try { return JSON.parse(json[0]); } catch { /* ask the plain way */ } }
      }
      throw new Error(`flow_plan_writer_failed:${(last.stderr || last.stdout).slice(-200)}`);
    },
    async shoot(prompt, folder, { maxPoints, timeoutMs, images, chatUrl, owner: chatOwner, lane = 0 } = {}) {
      if (!accounts.length) accounts.push(...list((await readJson(path.join(runner, 'config.json'), {})).flowEmail));
      if (!accounts.length) throw new Error('flow_account_not_configured');
      const file = path.join(folder, 'prompt.txt');
      await writeFile(file, prompt);
      // One Chrome profile, one job at a time: customer orders go first.
      while ((await readdir(path.join(runner, 'jobs')).catch(() => [])).length) await new Promise((resolve) => setTimeout(resolve, 15_000));
      const elsewhere = (item) => ['WRONG_ACCOUNT', 'NOT_LOGGED_IN'].includes(item.error?.code);
      let empty = null;
      for (const email of accounts) {
        // A Flow project and its chats belong to one account.
        const owner = createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 8);
        if (chatUrl && chatOwner && owner !== chatOwner) continue;
        if (skipped.has(owner)) { empty = skipped.get(owner) ?? empty; continue; }
        const stateFile = path.join(runner, 'state', 'customers', `${customer}-studio5-${owner}.json`);
        const state = await readJson(stateFile, {});
        const flow = (profile, ...args) => runnerTurn(async () => {
          const before = new Set(await readdir(folder));
          await command(process.execPath, [path.join(runner, 'flow-runner.mjs'), ...args, '--expect-email', email, '--out', folder, ...(profile ? ['--profile', profile] : [])], { cwd: runner });
          const last = (await readdir(folder)).filter((name) => name.endsWith('-result.json') && !before.has(name)).sort().pop();
          return last ? readJson(path.join(folder, last), {}) : {};
        });
        let result;
        if (tabsWork) {
          try {
            const open = await openTabs(owner, email, folder).catch((error) => { if (broken) throw broken; console.log(`Chrome 没打开，再试一次：${error.message}`); return openTabs(owner, email, folder).catch((again) => { broken = again; throw again; }); });
            if (!open) { skipped.set(owner, null); continue; }
            // Every lane keeps its own project, so clips can not be mixed up.
            const project = lane ? state.lanes?.[lane] : state.projectUrl;
            result = await open.shoot(prompt, folder, { maxPoints, ...(timeoutMs ? { timeoutMs } : {}), ...(images ? { images, agreed: mayUpload && images.every((file) => path.basename(file) === 'host.jpg') } : {}), chat: chatUrl, project });
            if (result.projectUrl && !project) await saving(async () => {
              const now = await readJson(stateFile, {});
              if (lane) now.lanes = { ...now.lanes, [lane]: result.projectUrl }; else now.projectUrl ??= result.projectUrl;
              await writeFile(stateFile, JSON.stringify(now));
            });
            if (result.status !== 'DONE' && outOfPoints(result)) { empty = result; skipped.set(owner, result); continue; }
            return { ...result, owner };
          } catch (error) {
            return { status: 'FAILED', error: { code: 'CHROME_FAILED', message: `${error.code ?? ''} ${String(error.message).split('\n')[0]}`.trim() } };
          }
        }
        for (const profile of profileOf.has(owner) ? [profileOf.get(owner)] : profiles.length ? profiles : [null]) {
          if (profile && !(await exists(profile))) continue;
          result = await flow(profile, 'run', '--prompt-file', file, '--timeout-min', '12', '--max-points', String(maxPoints),
            ...(chatUrl ? ['--chat', chatUrl] : state.projectUrl ? ['--project', state.projectUrl] : []));
          if (!elsewhere(result)) { profileOf.set(owner, profile); break; }
        }
        if (!result || elsewhere(result)) { skipped.set(owner, null); continue; }
        if (result.status !== 'DONE' && outOfPoints(result)) { empty = result; skipped.set(owner, result); continue; }
        if (result.error?.code === 'DOWNLOAD_FAIL' && result.projectUrl) {
          // Already paid for: fetch it, never generate it again.
          const fetched = await flow(profileOf.get(owner), 'download', '--project', result.projectUrl);
          if (fetched.status === 'DONE' && fetched.file) result = { ...result, status: 'DONE', file: fetched.file, error: undefined };
        }
        if (result.projectUrl && !state.projectUrl) await writeFile(stateFile, JSON.stringify({ projectUrl: result.projectUrl }));
        return { ...result, owner };
      }
      // This chat can not go on, but another account may still have points.
      if (chatUrl && skipped.size < accounts.length) return { status: 'FAILED', error: { code: 'ACCOUNT_CHANGED' } };
      if (empty) return empty;
      throw new Error('flow_account_not_logged_in');
    },
    /** Pinyin match + ASR transcript of one line; null when the checker is missing. */
    async score(clip, line, folder) {
      if (!(await exists(python))) return null;
      const checker = path.join(runner, 'qa_voice.py');
      if (!(await exists(checker))) return null;
      const script = path.join(folder, 'line.json');
      const report = path.join(folder, 'voice.json');
      await mkdir(folder, { recursive: true });
      await writeFile(script, JSON.stringify([line]));
      const { code, stderr } = await command(python, [checker, clip, script, report], { timeoutMs: 150_000 });
      if (code !== 0) throw new Error(`voice_checker_failed:${code}:${stderr.slice(-120)}`);
      const data = await readJson(report, null);
      if (!data || typeof data !== 'object') return null;
      const score = typeof data.perLine?.[0] === 'number' ? data.perLine[0] : null;
      const heard = typeof data.heard === 'string' ? data.heard : '';
      return { score, heard };
    },
    async voice(text, output) {
      const config = await readJson(path.join(runner, 'config.json'), {});
      const sample = config.voiceRef || process.env.FLOW_VOICE_SAMPLE;
      // The voice service on this computer sleeps at times. One closing line is
      // not worth waiting minutes for: a ready-made voice takes over.
      let why = 'no sample';
      if (sample) {
        const { code, stderr } = await command(process.execPath, [path.join(runner, 'tts-clone.mjs'), 'zh', sample, output], { input: text, timeoutMs: 100_000 });
        if (code === 0 && await exists(output)) return 'clone';
        why = stderr.slice(-120) || 'no answer in time';
      }
      const { synthesizeVoiceover } = await import('../../api/_cloud-tts.mjs');
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const spare = await synthesizeVoiceover({ text, voice: 'zh-CN-XiaoxiaoNeural', rate: '+6%', outputPath: output, timeoutMs: 30_000 });
        if (spare.ok) return 'spare';
        why += ` / ${spare.reason}`;
      }
      throw new Error(`flow_voiceover_failed:${why}`);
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
  const manifest = { mode: 'v5', startedAt: new Date().toISOString(), steps: [], notes: [], customer: job.customer ?? null };
  // Where the time went, so slow steps are found by numbers and not by guessing.
  const timed = async (name, work) => {
    const from = Date.now();
    try { return await work(); } finally {
      (manifest.timing ??= {})[name] = (manifest.timing[name] ?? 0) + Math.round((Date.now() - from) / 1000);
      await writeFile(at('progress.json'), JSON.stringify({ now: name, timing: manifest.timing, steps: manifest.steps })).catch(() => {});
    }
  };
  const finish = async (more) => {
    Object.assign(manifest, more, { finishedAt: new Date().toISOString() });
    manifest.totalPoints = manifest.steps.reduce((sum, step) => sum + step.points, 0);
    manifest.usage = { flowPoints: manifest.totalPoints, aliyunSeconds: 0 };
    await writeFile(at('manifest.json'), JSON.stringify(manifest, null, 2));
    return manifest;
  };

  // Work running beside the main line: its outcome is kept, never unhandled.
  const working = new Set();
  const settled = (promise) => {
    const kept = promise.then((value) => ({ get: () => value }), (error) => ({ get: () => { throw error; } }));
    working.add(kept);
    void kept.then(() => working.delete(kept));
    return kept;
  };
  // The speech checker is heavy: two at once where the memory allows, never more.
  const ears = [turnstile(), turnstile()];
  let turn = 0;
  const scoring = (work) => ears[os.freemem() > 10e9 ? (turn += 1) % 2 : 0](work);

  // A change to an earlier film keeps every clip that still fits.
  const before = job.previous ? { plan: await readJson(path.join(job.previous, 'plan.json'), null), manifest: await readJson(path.join(job.previous, 'manifest.json'), null) } : null;
  const kept = new Map();
  let sameHost = false;
  const keepClips = async (plan) => {
    if (!before?.plan) return;
    sameHost = before.plan.presenter === plan.presenter && (before.plan.style ?? 'lively') === (plan.style ?? 'lively');
    for (const name of await readdir(job.previous).catch(() => [])) {
      if (!/^[ABC]\d$/.test(name) || (name[0] === 'A' && !sameHost)) continue;
      const old = await readJson(path.join(job.previous, name, 'clip.json'), null);
      if (old && await exists(old.file)) kept.set(old.prompt, { ...old, host: name[0] === 'A', score: name[0] === 'A' ? before.manifest?.voiceScores?.[Number(name[1]) - 1] ?? null : null });
    }
  };

  // A clip already paid for is used again when the same job is restarted.
  const used = new Set();
  let pending = 0;
  const clip = async (name, prompt, { tier = 'lite', chatUrl, owner, lane, images, calmer, until } = {}) => {
    log(`开始 ${name}`);
    const folder = at(name);
    await mkdir(folder, { recursive: true });
    const done = await readJson(path.join(folder, 'clip.json'), null);
    if (done && [prompt, calmer].includes(done.prompt) && await exists(done.file)) { used.add(done.hash); manifest.steps.push({ name, reused: true, points: done.points }); return done; }
    const old = kept.get(prompt);
    if (old) {
      // Paid for with the earlier version, so it costs this one nothing.
      used.add(old.hash);
      manifest.steps.push({ name, reused: true, points: 0 });
      await writeFile(path.join(folder, 'clip.json'), JSON.stringify({ ...old, points: 0 }));
      return old;
    }
    let code;
    let why = '';
    let asked = prompt;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      // Only a second take has a limit: the film already holds a first one to go on with.
      if (until && Date.now() - Date.parse(manifest.startedAt) >= until) throw new Error(`flow_clip_failed:${name}:TOO_LATE${code ? `:after ${code}` : ''}`);
      if (manifest.steps.reduce((sum, step) => sum + step.points, 0) + pending + POINTS[tier] > (Number(job.maxPoints) || 200)) throw new Error('flow_points_limit');
      // Clips being filmed side by side have not reported their price yet.
      pending += POINTS[tier];
      let result;
      const since = () => Math.round((Date.now() - Date.parse(manifest.startedAt)) / 1000);
      const from = since();
      try { result = await timed(name, () => tools.shoot(asked, folder, { maxPoints: POINTS[tier], timeoutMs: (images ? 3.3 : tier === 'lite' ? 4 : 5) * 60_000, chatUrl, owner, lane, ...(images ? { images } : {}) })); } finally { pending -= POINTS[tier]; }
      code = result.status === 'DONE' && result.file ? null : result.error?.code ?? 'NO_RESULT';
      const hash = code ? null : createHash('sha256').update(await readFile(result.file)).digest('hex');
      why = code ? String(result.error?.message ?? '').slice(0, 160) : '';
      const empty = code ? outOfPoints(result) : null;
      if (empty) { manifest.steps.push({ name, attempt, status: 'NO_POINTS', points: 0 }); throw new Error(`flow_no_points:${empty}`); }
      // Flow's library sometimes hands back an earlier video.
      if (!code && used.has(hash)) code = 'OLD_VIDEO';
      // Flow returns the points of a failed generation.
      const points = code === 'GEN_FAILED' ? 0 : (result.approvals ?? []).reduce((sum, item) => sum + (item.points ?? 0), 0);
      manifest.steps.push({ name, attempt, status: code ?? 'DONE', points, from, to: since(), ...(code ? { why: String(result.error?.message ?? '').slice(0, 200) } : {}) });
      if (!code) {
        used.add(hash);
        const shot = { prompt: asked, file: result.file, points, hash, chatUrl: result.chatUrl ?? null, owner: result.owner ?? null };
        await writeFile(path.join(folder, 'clip.json'), JSON.stringify(shot));
        return shot;
      }
      if (code === 'DELETED' && calmer) asked = calmer;
      // Anything else may have been charged already: stop instead of paying twice.
      // A cheap scene that never came is worth one more order, counted as paid.
      if (tier === 'lite' && attempt < (code === 'DELETED' ? 2 : 3) && ['TIMEOUT', 'DELETED'].includes(code)) continue;
      // From her picture a line can simply be filmed again: one that is late or was
      // taken away holds the whole film up, and going on from another clip is slower.
      if (images && attempt < 3 && ['TIMEOUT', 'DELETED', 'OLD_VIDEO', 'ERROR'].includes(code)) continue;
      // Not started costs nothing and a new chat usually works; anything else gets three tries.
      if (code !== 'NOT_STARTED' && !(code === 'GEN_FAILED' && attempt < 3)) break;
    }
    throw new Error(`flow_clip_failed:${name}:${code}${why ? `:${why}` : ''}`);
  };

  const secondsOf = async (file) => {
    const time = (await ffmpeg(['-i', file, '-f', 'null', '-'], output)).match(/Duration: (\d+):(\d+):([\d.]+)/);
    return time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : 8;
  };
  const heard = async (file, name) => {
    const raw = at(`${name}.pcm`);
    await ffmpeg(['-i', file, '-vn', '-af', 'highpass=f=200,lowpass=f=3500', '-ac', '1', '-ar', String(RATE), '-f', 's16le', raw], output);
    const bytes = await readFile(raw);
    const speech = speechFrom(new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.length & ~1))));
    return speech;
  };

  try {
    // One customer's film must never be built on another's.
    if (job.previous && (!before.manifest?.customer || before.manifest.customer !== job.customer)) throw new Error('previous_film_of_another_customer');
    let plan = await readJson(at('plan.json'), null);
    // The customer's files are looked at once; what cannot be read is said, and the film goes on.
    let materials = await readJson(at('materials.json'), null);
    if (!materials) {
      // A change keeps the numbering of the earlier film and looks only at what is new.
      materials = before ? await readJson(path.join(job.previous, 'materials.json'), []) : [];
      const given = (job.files ?? []).filter((item) => !materials.some((old) => old.source === item.source)).map((item, index) => ({ ...item, id: `m${materials.length + index + 1}` }));
      if (given.length) {
        log('开始 看素材');
        try { materials.push(...await timed('look', () => readMaterials(given, `${job.brief}\n${job.revision ?? ''}`, tools.look, at('look')))); } catch (error) { manifest.notes.push(`素材没看成：${error.message}`); (manifest.unread ??= []).push('上传的素材这次没能看懂，先按文字需求拍'); }
      }
      // Earlier shop material of this customer, numbered after the new ones.
      for (const item of before ? [] : job.shop ?? []) if (await exists(item.file)) materials.push({ ...item, id: `m${materials.length + 1}` });
      if (materials.length) await writeFile(at('materials.json'), JSON.stringify(materials, null, 1));
    }
    if (job.missed?.length) (manifest.unread ??= []).push(`有 ${job.missed.length} 个素材没取到`);
    const told = forWriter(materials);
    const showable = materials.filter((item) => item.show).map((item) => item.id);
    if (!plan && before?.plan && job.revision) {
      log('开始 改分镜');
      const change = await timed('plan', () => revisePlan({ plan: before.plan, request: job.revision, brief: job.brief, preferences: job.preferences, photos: told.photos }, { ask: tools.ask, maxLineChars: MAX_LINE, showable }));
      plan = change.plan;
      Object.assign(manifest, { understood: change.understood, changed: change.parts, lasting: change.lasting });
      await writeFile(at('change.json'), JSON.stringify({ understood: change.understood, changed: change.parts, lasting: change.lasting }));
      await writeFile(at('plan.json'), JSON.stringify(plan, null, 2));
    } else if (plan && job.revision) Object.assign(manifest, await readJson(at('change.json'), {}));
    if (!plan) {
      // A storyboard that was already approved is filmed as it is.
      const problems = job.plan ? planProblems(job.plan, job.brief, MAX_LINE) : [];
      if (problems.length) throw new Error(`flow_given_plan_invalid:${problems.slice(0, 4).join('|')}`);
      if (!job.plan) log('开始 写分镜');
      plan = job.plan ?? await timed('plan', () => makePlan({ brief: job.brief, reference: job.reference ?? told.reference, style: job.style ?? null, preferences: job.preferences ?? [], photos: told.photos }, { ask: tools.ask, maxLineChars: MAX_LINE, drafts: 2, showable }));
      await writeFile(at('plan.json'), JSON.stringify(plan, null, 2));
    }
    await keepClips(plan);
    // Free local steps first, so a fault there never wastes Flow points.
    const music = await tools.music();
    const declaredBrand = (plan.brand?.name || job.brand || '').trim();
    const allowLegacyNumericScore = !tools?.[PRODUCTION_TOOLS] && Boolean(process.env.NODE_TEST_CONTEXT || process.execArgv.includes('--test'));
    const verifyLine = (clipFile, expectedLine, folder) => verifyVoiceLine(clipFile, expectedLine, {
      brand: declaredBrand,
      scoreFn: (c, l, f) => scoring(() => timed('check', () => tools.score(c, l, f))),
      folder,
      allowLegacyNumericScore,
    });
    const ctaFile = at('cta.wav');
    // The closing voice is made while the filming runs; it has its own backup and is verified before delivery.
    const voiceReady = settled((async () => {
      if (!(await exists(ctaFile))) {
        // The same closing line in the same voice is only ever made once.
        const kept = path.join(output, '..', '_voice', `${createHash('sha256').update(`${job.market ?? 'MY'}|${plan.cta.spoken}`).digest('hex').slice(0, 24)}.wav`);
        if (!(await exists(kept))) {
          log('开始 配音');
          await mkdir(path.dirname(kept), { recursive: true });
          if (await timed('voice', () => tools.voice(plan.cta.spoken, `${kept}.part.wav`)) === 'spare') manifest.notes.push('本机配音没反应，结尾一句用了备用声音');
          await rename(`${kept}.part.wav`, kept);
        }
        await copyFile(kept, ctaFile);
      }
      let ctaSpeech = await heard(ctaFile, 'cta');
      let ctaSeconds = ctaSpeech.at(-1)?.end ?? await secondsOf(ctaFile);
      let ctaVerdict = await verifyLine(ctaFile, plan.cta.spoken, at('cta'));
      if (ctaVerdict.unverified) {
        throw Object.assign(new Error(`voice_unverified:cta:${ctaVerdict.reason}`), { stage: '未完成口播核验：结尾行动句核验失败' });
      }
      if (!ctaVerdict.ok || !(ctaSeconds > 0)) {
        const retryFile = at('cta-retry.wav');
        try {
          await timed('voice', () => tools.voice(plan.cta.spoken, retryFile, { preferSpare: true }));
        } catch (error) {
          throw Object.assign(new Error(`cta_voiceover_failed:${error.message}`), { stage: '结尾行动句口播没做好，请修改结尾台词后重做' });
        }
        const retrySpeech = await heard(retryFile, 'cta-retry');
        const retrySeconds = retrySpeech.at(-1)?.end ?? await secondsOf(retryFile);
        const retryVerdict = await verifyLine(retryFile, plan.cta.spoken, at('cta-retry'));
        if (retryVerdict.unverified) {
          throw Object.assign(new Error(`voice_unverified:cta-retry:${retryVerdict.reason}`), { stage: '未完成口播核验：结尾行动句复核失败' });
        }
        if (!retryVerdict.ok || !(retrySeconds > 0)) {
          const brandNote = retryVerdict.brandCheck === 'FAILED' || ctaVerdict.brandCheck === 'FAILED' ? '（品牌名没念清）' : '';
          throw Object.assign(new Error(`cta_voiceover_failed:${retryVerdict.reason}`), { stage: `结尾行动句口播没做好${brandNote}，请修改结尾台词后重做` });
        }
        await copyFile(retryFile, ctaFile);
        ctaSpeech = retrySpeech;
        ctaSeconds = retrySeconds;
        ctaVerdict = retryVerdict;
      }
      return { file: ctaFile, seconds: ctaSeconds, score: ctaVerdict.score, verification: ctaVerdict };
    })());

    await mkdir(at('ready'), { recursive: true });
    const lite = job.presenterTier === 'lite';
    const tier = lite ? 'lite' : 'original';
    // A change of words on the cover or the closing card needs no camera at all.
    // Clips of an earlier film are paid for, whichever tier they were filmed in.
    const lines = plan.segments.map((segment) => [likeText(plan, segment, lite), calmText(plan, segment, lite), presenterText(plan, segment, lite), likeText(plan, segment), extendText(segment, plan), presenterText(plan, segment)]);
    const allKept = lines.every((texts) => texts.some((text) => kept.has(text))) && [...Object.values(plan.broll).filter((scene) => !ownScene(scene)).map((scene) => sceneText(plan, scene))].every((text) => kept.has(text));
    const faults = allKept ? [] : await timed('ready', async () => (await tools.ready?.(at('ready'))) ?? []);
    if (faults.length) throw new Error(faults.join(' + '));

    // Scenes and cover do not need the presenter, so they are filmed beside her.
    const extras = [...(kept.has(coverText(plan)) ? [{ name: 'C1', prompt: coverText(plan) }] : []), ...Object.entries(plan.broll).map(([id, scene], index) => ({ id, name: `B${index + 1}`, prompt: sceneText(plan, scene), own: ownScene(scene) })).filter((one) => !one.own)];
    const filmed = {};
    // The customer's own pictures need no camera.
    for (const [id, scene] of Object.entries(plan.broll)) {
      const item = materials.find((one) => one.id === ownScene(scene));
      if (!item) continue;
      try { filmed[id] = await timed('own', () => ownClip(item, at(`own-${id}.mp4`), output)); manifest.steps.push({ name: `own-${id}`, status: 'DONE', points: 0 }); } catch (error) { manifest.notes.push(`${item.id} 用不了：${error.message}`); }
    }
    const filmExtras = async (lane) => {
      for (let next = extras.shift(); next; next = extras.shift()) {
        // A missing scene is covered by the presenter instead of failing the job.
        try { filmed[next.id ?? 'cover'] = (await clip(next.name, next.prompt, { lane })).file; } catch (error) { if (/^flow_(no_points|points_limit)/.test(error.message)) throw error; manifest.notes.push(error.message); }
      }
    };
    // A fault in the free local steps shows within seconds; no points before that.
    const early = await Promise.race([voiceReady, new Promise((resolve) => setTimeout(resolve, 20_000, null))]);
    early?.get();
    let beside = null;
    const startBeside = () => { beside ??= settled(Promise.all(Array.from({ length: Math.max(0, (tools.lanes ?? 1) - 1) }, (_, index) => filmExtras(index + 1)))); };

    // One conversation, extended line by line, keeps one person on screen.
    const takes = [];
    // The same person goes on in her own conversation when only some lines change.
    let chat = lite || !sameHost ? null : [...kept.values()].filter((old) => old.host && old.chatUrl).map(({ chatUrl, owner }) => ({ chatUrl, owner }))[0] ?? null;
    let restarts = 0;
    const checks = [];
    const redo = [];
    const rechecks = [];
    // A line that only has a few unclear words is not worth minutes of the customer's
    // wait; one that is mostly wrong is. Both places that film a line again ask here.
    const retake = (score) => ((score ?? 0) < MOSTLY_WRONG ? {} : { until: tools.redoUntilMs ?? REDO_UNTIL_MS });
    const refilmLegacy = async ({ take, name, fresh, own, segment }) => {
      await rename(at(name, 'clip.json'), at(name, 'clip-first.json')).catch(() => {});
      try {
        const file = await own(await fresh(retake(take.score)));
        const speech = await heard(file, name);
        if (!speech.length) { take.note(take.score); return; }
        // The new take goes into the cut at once; it is checked meanwhile, and a worse one is taken out again.
        const first = { file: take.file, score: take.score, beats: take.beats };
        Object.assign(take, { file, beats: beatTimes(segment.beats, phrasesFor(segment.line, speech)) });
        rechecks.push(verifyLine(file, segment.line, at(name)).then((verdict) => {
          const score = verdict.score;
          Object.assign(take, score !== null && score > first.score ? { score, verification: verdict } : first);
          take.note(take.score);
        }));
        return;
      } catch (error) { if (/^flow_no_points/.test(error.message)) throw error; manifest.notes.push(`${name} 重拍失败：${error.message}`); }
      take.note(take.score);
    };
    const appendQaNote = (text) => { manifest.qaNote = `${manifest.qaNote ?? ''}${text}`; };
    const remediateSegment = async ({ take, index, name, segment, fresh, own }) => {
      const initial = take.verification;
      if (!initial || initial.unverified) {
        const why = initial?.reason === 'NO_HEARD' ? '（缺少识别文本）' : '';
        throw Object.assign(new Error(`voice_unverified:${name}:${initial?.reason ?? 'UNKNOWN'}`), { stage: `未完成口播核验：第 ${index + 1} 句${why}` });
      }
      if (initial.ok) return;
      if (initial.legacyScoreOnly) {
        await refilmLegacy({ take, name, fresh, own, segment });
        return;
      }
      let attempts = 1;
      let brandFailedEver = initial.brandCheck === 'FAILED';
      let lastVerdict = initial;
      const replacedPairs = [];
      const pointsSpent = () => manifest.steps.reduce((sum, step) => sum + step.points, 0);
      while (attempts < MAX_VOICE_TAKES) {
        if (pointsSpent() + pending + POINTS[tier] > (Number(job.maxPoints) || 200)) break;
        const sub = applyWordReplacement(segment, replacedPairs);
        if (sub) {
          replacedPairs.push(sub);
          (manifest.wordReplacements ??= []).push({ segmentIndex: index, ...sub });
          await writeFile(at('plan.json'), JSON.stringify(plan, null, 2));
        }
        attempts += 1;
        await rename(at(name, 'clip.json'), at(name, `clip-attempt-${attempts - 1}.json`)).catch(() => {});
        let file;
        try {
          file = await own(await fresh(retake(lastVerdict.score)));
        } catch (error) {
          if (/^flow_no_points/.test(error.message)) throw error;
          if (/^flow_points_limit/.test(error.message)) break;
          manifest.notes.push(`${name} 第 ${attempts} 次重拍失败：${error.message}`);
          continue;
        }
        const speech = await heard(file, name);
        if (!speech.length) {
          manifest.notes.push(`${name} 第 ${attempts} 次重拍无有效人声`);
          continue;
        }
        const verdict = await verifyLine(file, segment.line, at(name));
        if (verdict.unverified) {
          throw Object.assign(new Error(`voice_unverified:${name}:${verdict.reason}`), { stage: `未完成口播核验：第 ${index + 1} 句` });
        }
        if (verdict.brandCheck === 'FAILED') brandFailedEver = true;
        lastVerdict = verdict;
        if (verdict.ok) {
          Object.assign(take, { file, score: verdict.score, beats: beatTimes(segment.beats, phrasesFor(segment.line, speech)), verification: verdict });
          if (replacedPairs.length) {
            const detail = replacedPairs.map((pair) => `「${pair.from}」改为「${pair.to}」`).join('、');
            appendQaNote(`第 ${index + 1} 句已将${detail}，字幕已同步。`);
          }
          return;
        }
      }
      // All retakes failed or points reached maxPoints: fall back to system voiceover using the final segment.line.
      const { cover: _ignoredCover, ...availableBroll } = filmed;
      const switched = switchSegmentToNonPresenterVisuals(segment, plan, availableBroll);
      if (!switched) {
        const brandNote = brandFailedEver ? '（品牌名没念清）' : '';
        throw Object.assign(new Error(`voice_fallback_no_visual:${name}`), { stage: `第 ${index + 1} 句口播没做好${brandNote}，且没有可用替换画面，请修改台词后重做` });
      }
      await writeFile(at('plan.json'), JSON.stringify(plan, null, 2));
      const voiceFile = at(`${name}-voice.wav`);
      try {
        await timed('voice', () => tools.voice(segment.line, voiceFile));
      } catch (error) {
        const brandNote = brandFailedEver ? '（品牌名没念清）' : '';
        throw Object.assign(new Error(`voice_fallback_failed:${name}:${error.message}`), { stage: `第 ${index + 1} 句口播没做好${brandNote}，请修改台词后重做` });
      }
      const voiceSpeech = await heard(voiceFile, `${name}-voice`);
      if (!voiceSpeech.length) {
        const brandNote = brandFailedEver ? '（品牌名没念清）' : '';
        throw Object.assign(new Error(`voice_fallback_silent:${name}`), { stage: `第 ${index + 1} 句口播没做好${brandNote}，请修改台词后重做` });
      }
      const voiceVerdict = await verifyLine(voiceFile, segment.line, at(`${name}-voice`));
      if (voiceVerdict.unverified) {
        throw Object.assign(new Error(`voice_unverified:${name}-voice:${voiceVerdict.reason}`), { stage: `未完成口播核验：第 ${index + 1} 句配音核验失败` });
      }
      if (!voiceVerdict.ok) {
        if (voiceVerdict.brandCheck === 'FAILED') brandFailedEver = true;
        const brandNote = brandFailedEver ? '（品牌名没念清）' : '';
        throw Object.assign(new Error(`voice_fallback_rejected:${name}:${voiceVerdict.reason}`), { stage: `第 ${index + 1} 句口播没做好${brandNote}，请修改台词后重做` });
      }
      Object.assign(take, { file: voiceFile, voiceover: true, score: voiceVerdict.score, beats: beatTimes(segment.beats, phrasesFor(segment.line, voiceSpeech)), verification: voiceVerdict });
      const brandPrefix = brandFailedEver ? '品牌名没念清，' : '';
      const replaceDetail = replacedPairs.length ? `，并将${replacedPairs.map((pair) => `「${pair.from}」改为「${pair.to}」`).join('、')}，字幕已同步` : '';
      appendQaNote(`第 ${index + 1} 句${brandPrefix}已改用配音${replaceDetail}。`);
    };
    // The cover is the presenter of this very film: her liveliest moment, cut out.
    // Flow takes such posed cover clips away again and again, and this costs nothing.
    const stillOf = async (filmedTakes) => {
      const frame = at('cover-pick.png');
      const cut = at('cover-cut.png');
      const earlier = job.previous && before.plan?.presenter === plan.presenter ? path.join(job.previous, 'cover-pick.png') : null;
      if (earlier && await exists(earlier)) {
        await copyFile(earlier, frame);
        const cutBefore = path.join(job.previous, 'cover-cut.png');
        if (await exists(cutBefore)) { await copyFile(cutBefore, cut); return { frame, cut }; }
        return { frame, cut: null };
      }
      const moments = filmedTakes.slice(0, 3).flatMap(({ file }) => [0.8, 2.2, 3.6].map((second) => ({ file, second })));
      await mkdir(at('cover'), { recursive: true });
      const shots = [];
      for (const [index, { file, second }] of moments.entries()) {
        const shot = at('cover', `${index + 1}.png`);
        await ffmpeg(['-ss', String(second), '-i', file, '-frames:v', '1', shot], output).catch(() => {});
        if (await exists(shot)) shots.push(shot);
      }
      if (!shots.length) return null;
      let best = 0;
      if (tools.look && shots.length > 1) try {
        await ffmpeg([...shots.flatMap((shot) => ['-i', shot]), '-filter_complex', `${shots.map((_, index) => `[${index}:v]scale=300:-2[s${index}]`).join(';')};${shots.map((_, index) => `[s${index}]`).join('')}hstack=inputs=${shots.length}`, '-frames:v', '1', '-q:v', '4', at('cover', 'row.jpg')], output);
        const answer = await tools.look({ prompt: `row.jpg holds ${shots.length} stills of one woman, numbered 1 to ${shots.length} from left to right. Look at it with your Read tool and choose the one that makes the best thumbnail: eyes open, lively or surprised face, mouth open rather than closed, a pointing or raised hand if there is one, nothing over her face, not blurred. JSON only: {"best":number}`, folder: at('cover') });
        if (shots[Number(answer?.best) - 1]) best = Number(answer.best) - 1;
      } catch { /* the first still will do */ }
      await copyFile(shots[best], frame);
      return { frame, cut: await tools.cut?.(frame, cut).catch(() => false) ? cut : null };
    };
    // Her other lines, filmed side by side from her picture once she exists.
    const ahead = new Map();
    const fromPicture = (segment, index, more) => clip(`A${index + 1}`, likeText(plan, segment, lite), { tier, lane: index ? 3 + index : 0, images: [at('host.jpg')], calmer: calmText(plan, segment, lite), ...more });
    // Her clips arrive in any order, and each is checked as soon as it is here.
    const onArrival = new Map();
    const verifyArrival = (file, index) => verifyLine(file, plan.segments[index].line, at(`A${index + 1}`));
    const filmAhead = async (file, first = 1) => {
      // Flow asks to confirm the rights to an uploaded picture. The owner answers
      // that once; until he has, her lines are filmed one after another.
      if (!tools.mayUpload || (tools.lanes ?? 1) < 3 || lines.slice(first).every((texts) => texts.some((text) => kept.has(text)))) return;
      plan.segments.forEach((segment, index) => {
        if (index < first || lines[index].some((text) => kept.has(text))) return;
        ahead.set(index, settled(fromPicture(segment, index).then((shot) => { onArrival.set(shot.file, settled(verifyArrival(shot.file, index))); return shot; })));
      });
    };
    startBeside();
    // A customer who already has a presenter: her picture exists, so nothing waits for line 1.
    const known = before ? (sameHost && lines.some((texts) => !texts.some((text) => kept.has(text))) ? path.join(job.previous, 'host.jpg') : null) : job.host?.presenter === plan.presenter ? job.host.picture : null;
    let pictured = false;
    if (known && tools.mayUpload && await exists(known)) { await copyFile(known, at('host.jpg')); await filmAhead(null, 0); pictured = ahead.size > 0; }
    for (let index = 0; index < plan.segments.length; index += 1) {
      const segment = plan.segments[index];
      const name = `A${index + 1}`;
      const fresh = (more) => clip(name, presenterText(plan, segment, lite), { tier, ...more });
      const old = lines[index].find((text) => kept.has(text));
      const extended = !old && !lite && Boolean(chat?.chatUrl);
      let shot;
      const waiting = ahead.get(index);
      ahead.delete(index);
      if (waiting) {
        try { shot = (await waiting).get(); } catch (error) {
          if (/^flow_(no_points|points_limit)/.test(error.message)) throw error;
          manifest.notes.push(`${name} 照定妆照同时拍没成功，改为接着拍：${error.message}`);
          // Nothing to go on from yet: a new line 1 would be another face, so all start from her.
          // Lite clips stand alone anyway: the others from her picture are kept.
          if (!lite && !chat && !before) { await Promise.all(ahead.values()); ahead.clear(); pictured = false; for (let next = index + 1; next < plan.segments.length; next += 1) await rename(at(`A${next + 1}`, 'clip.json'), at(`A${next + 1}`, 'clip-old.json')).catch(() => {}); }
        }
      }
      const pictureTake = Boolean(shot);
      const again = pictureTake ? (more) => fromPicture(segment, index, more) : fresh;
      if (shot) { /* filmed side by side */ } else if (old) shot = await clip(name, old, { tier });
      else if (extended) {
        try { shot = await clip(name, extendText(segment, plan), { tier, ...chat }); } catch (error) {
          if (/:ACCOUNT_CHANGED(:|$)/.test(error.message) && restarts < 2) {
            // Another account can not continue this person: start her again there.
            restarts += 1;
            manifest.notes.push(`${name} 时账号点数用完，已自动换账号，主播从第 1 段重拍`);
            for (let past = 1; past <= index; past += 1) await rename(at(`A${past}`, 'clip.json'), at(`A${past}`, `clip-old-${restarts}.json`));
            takes.length = 0;
            for (const [text, clipKept] of kept) if (clipKept.host) kept.delete(text);
            delete manifest.qaNote;
            chat = null;
            index = -1;
            continue;
          }
          if (/^flow_(no_points|points_limit)/.test(error.message)) throw error;
          manifest.notes.push(`${name} 延长失败，改为单独拍：${error.message}`);
          shot = await fresh();
        }
      } else shot = await fresh();
      // An extended result holds everything so far; the new line is its last 8 seconds.
      const own = async ({ file }) => {
        const seconds = await secondsOf(file);
        if (seconds < 12) return file;
        const part = at(`${name}.mp4`);
        await ffmpeg(['-ss', (seconds - 8).toFixed(3), '-i', file, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-c:a', 'aac', part], output);
        return part;
      };
      const file = await own(shot);
      // In one conversation the next line is filmed while this one is checked.
      // Reused clips are always re-verified against the current segment.line (D-341 AC 6).
      const later = (!lite || pictureTake) && !old;
      const initialVerdict = later ? null : await verifyLine(file, segment.line, at(name));
      const note = (value) => { if (value !== null && value < GOOD_ENOUGH) appendQaNote(`第 ${index + 1} 句口播有个别字可能不够清楚，画面上的字幕是准确的。`); };
      if (!old || !chat) chat = lite || !shot.chatUrl ? null : { chatUrl: shot.chatUrl, owner: shot.owner };
      if (!index && !pictured) {
        await ffmpeg(['-ss', '0.4', '-i', file, '-frames:v', '1', '-q:v', '2', at('host.jpg')], output);
        if (!before) await filmAhead(file);
      }
      const speech = await heard(file, name);
      if (!speech.length) throw new Error(`flow_no_speech:${name}`);
      const take = { file, score: initialVerdict?.score ?? null, verification: initialVerdict, beats: beatTimes(segment.beats, phrasesFor(segment.line, speech)), note };
      takes.push(take);
      const enqueueIfFailed = (verdict) => {
        take.score = verdict.score;
        take.verification = verdict;
        if (verdict.unverified || !verdict.ok) {
          if (verdict.legacyScoreOnly && pictureTake) return refilmLegacy({ take, name, fresh: again, own, segment });
          if (verdict.legacyScoreOnly && extended) { note(verdict.score); return; }
          redo.push({ take, index, name, fresh: again, own, segment });
        }
      };
      if (later) {
        const alone = async () => (onArrival.has(file) ? (await onArrival.get(file)).get() : await verifyArrival(file, index));
        checks.push(settled(alone().then(enqueueIfFailed)));
      } else {
        enqueueIfFailed(initialVerdict);
      }
    }
    const still = settled(filmed.cover || kept.has(coverText(plan)) ? Promise.resolve(null) : timed('cover', () => stillOf(takes)));
    for (const check of await Promise.all(checks)) check.get();
    if (beside) (await beside).get();
    await filmExtras(); // whatever is left, or everything when only one clip at a time is possible
    for (const one of redo.filter(({ take }) => takes.includes(take))) await remediateSegment(one);
    const { cover, ...broll } = filmed;
    const coverFile = cover ?? takes.find((take) => !take.voiceover)?.file ?? Object.values(broll)[0] ?? takes[0].file;
    const coverStill = (await still).get();
    const cta = (await voiceReady).get();

    log('开始 剪辑');
    const cut = async () => { const used = takes.map((take) => take.file); return { used, ad: await timed('edit', () => composeAd({ plan, takes: takes.map((take) => ({ ...take })), broll, coverFile, coverStill, cta, music, workdir: output })) }; };
    let { used: inFilm, ad } = await cut();
    await Promise.all(rechecks);
    if (takes.some((take, index) => take.file !== inFilm[index])) ({ ad } = await cut());
    return await finish({ status: 'DONE', deliverable: ad.file, cover: ad.coverFile, seconds: ad.seconds, cuts: ad.cuts, voiceScores: takes.map((take) => take.score), ctaVoiceScore: cta.score });
  } catch (error) {
    // Clips still being filmed are paid for: let them finish and be kept.
    if (working.size) await Promise.all(working);
    return finish({ status: 'FAILED', error: String(error.message).slice(0, 600), ...(error.stage ? { stage: error.stage } : {}) });
  } finally { await tools.close?.(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const job = await readJson(process.argv[2], null);
  const runner = process.env.FLOW_RUNNER_DIR;
  if (!job?.brief || !process.argv[3] || !runner) { console.error('用法：FLOW_RUNNER_DIR=<flow-runner 文件夹> node studio5.mjs <job.json> <输出文件夹>'); process.exit(2); }
  // Other languages keep using studio4 until this engine has been checked in them.
  if ((job.market ?? 'MY') !== 'MY') { console.error('studio5 只支持普通话（MY）'); process.exit(2); }
  // Internal tests name an earlier test run instead of a folder.
  if (/^[a-z0-9-]{1,40}$/.test(job.previousRun ?? '')) job.previous = path.join(path.resolve(process.argv[3]), '..', job.previousRun);
  if (job.given) { job.files = await readJson(path.join(`${path.resolve(process.argv[3])}-given`, 'files.json'), []); if (!job.files.length) { console.error('测试素材没取到'); process.exit(2); } }
  if (/^[a-z0-9-]{1,40}$/.test(job.hostRun ?? '')) {
    const earlier = path.join(path.resolve(process.argv[3]), '..', job.hostRun);
    const { presenter } = await readJson(path.join(earlier, 'plan.json'), {});
    if (presenter) { job.host = { picture: path.join(earlier, 'host.jpg'), presenter }; job.preferences = [...job.preferences ?? [], `Usual presenter: copy this text word for word into "presenter" unless the customer asks for someone else: ${presenter}`]; }
  }
  const customer = String(job.customer ?? 'default').replace(/[^\w-]/g, '_');
  const manifest = await flowVideo(job, path.resolve(process.argv[3]), localTools(runner, { customer, market: 'MY' }));
  console.log('v5 工单结束：', manifest.status, manifest.deliverable ?? manifest.error, '总点数', manifest.totalPoints);
  process.exitCode = manifest.status === 'DONE' ? 0 : manifest.error?.includes('flow_account_not_logged_in') ? 3 : 1;
}
