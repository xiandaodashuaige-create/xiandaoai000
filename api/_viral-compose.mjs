// Cuts, captions, sound and end card for a finished vertical ad (#4775).
// Layout is authored on a 720x1280 grid; libass scales it to the output size.
import { spawn } from 'node:child_process';
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import sharp from 'sharp';

const W = 1080;
const H = 1920;
const FPS = 30;
export const SPEED = 1.2;
const VOICE_SPEED = 1.05;
const FONT_DIR = path.join(os.tmpdir(), 'viral-fonts');
const FONTS = {
  'NotoSansSC-Black.otf': 'https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/SubsetOTF/SC/NotoSansSC-Black.otf',
  'ZCOOLQingKeHuangYou-Regular.ttf': 'https://raw.githubusercontent.com/google/fonts/main/ofl/zcoolqingkehuangyou/ZCOOLQingKeHuangYou-Regular.ttf',
};
const BODY = 'Noto Sans SC Black';
const POSTER = 'ZCOOL QingKe HuangYou';
const C = { white: 'FFFFFF', yellow: 'FFDD1E', black: '000000', red: 'EB2828', green: '18B25C', navy: '0E2054', blue: '265CEB', ink: '14181F', grey: '6E7682', pale: 'F0F5FF' };

export function run(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ['-hide_banner', '-y', ...args], { cwd });
    let log = '';
    child.stderr.on('data', (chunk) => { log = (log + chunk).slice(-20000); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(log) : reject(new Error(`viral_ffmpeg_${code}_${log.slice(-800)}`))));
  });
}

async function ensureFonts(workdir) {
  await mkdir(FONT_DIR, { recursive: true });
  await Promise.all(Object.entries(FONTS).map(async ([name, url]) => {
    const file = path.join(FONT_DIR, name);
    try { await access(file); return; } catch { /* first use on this instance */ }
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`viral_font_${response.status}`);
    await writeFile(file, Buffer.from(await response.arrayBuffer()));
  }));
  // A Windows drive letter breaks a filter graph, so libass gets a relative folder.
  await mkdir(path.join(workdir, 'fonts'), { recursive: true });
  await Promise.all(Object.keys(FONTS).map((name) => copyFile(path.join(FONT_DIR, name), path.join(workdir, 'fonts', name))));
}

// ---------- ASS drawing helpers
const bgr = (hex) => `&H${hex.slice(4, 6)}${hex.slice(2, 4)}${hex.slice(0, 2)}&`;
const clock = (seconds) => {
  const cs = Math.max(0, Math.round(seconds * 100));
  const pad = (value) => String(value).padStart(2, '0');
  return `${Math.floor(cs / 360000)}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
};
export const assText = (text) => String(text ?? '').replace(/[{}\\]/gu, '').replace(/\s*\n\s*/gu, ' ').trim().replace(/[，。！？、；：,.!?;:]+$/u, '');
const units = (text) => [...String(text)].reduce((sum, char) => sum + (/[\u2e80-\uffef]/u.test(char) ? 1 : 0.56), 0);
// libass sizes a font by its line height, so one CJK glyph is narrower than fs.
const EM = { [BODY]: 0.69, [POSTER]: 0.86 };
const widthOf = (text, size, font = BODY) => units(text) * size * EM[font];
const fit = (text, size, max, font) => Math.min(size, Math.floor(size * Math.min(1, max / Math.max(1, widthOf(text, size, font)))));
const POP = '\\fscx62\\fscy62\\t(0,110,\\fscx107\\fscy107)\\t(110,170,\\fscx100\\fscy100)';

export function createSheet() {
  const events = [];
  const add = (layer, start, end, body) => { if (end > start) events.push(`Dialogue: ${layer},${clock(start)},${clock(end)},D,,0,0,0,,${body}`); };
  const text = (start, end, x, y, value, { size = 62, font = BODY, color = C.white, stroke = 0, strokeColor = C.black, shadow = 0, shadowColor = C.red, align = 5, rotate = 0, pop = false, max = 680, layer = 5 } = {}) => {
    const clean = assText(value);
    if (!clean) return;
    const fs = fit(clean, size, max, font);
    add(layer, start, end, `{\\an${align}\\pos(${x},${y})\\fn${font}\\fs${fs}\\1c${bgr(color)}\\3c${bgr(strokeColor)}\\4c${bgr(shadowColor)}\\bord${stroke}\\shad${shadow}\\frz${rotate}${pop ? POP : ''}}${clean}`);
  };
  const box = (start, end, x, y, w, h, r, color, { layer = 3, alpha = 0, stroke = 0, strokeColor = C.white, rotate = 0, pop = false } = {}) => {
    const k = r * 0.45;
    const shape = `m ${r} 0 l ${w - r} 0 b ${w - k} 0 ${w} ${k} ${w} ${r} l ${w} ${h - r} b ${w} ${h - k} ${w - k} ${h} ${w - r} ${h} l ${r} ${h} b ${k} ${h} 0 ${h - k} 0 ${h - r} l 0 ${r} b 0 ${k} ${k} 0 ${r} 0`;
    const a = alpha.toString(16).padStart(2, '0').toUpperCase();
    add(layer, start, end, `{\\an5\\pos(${x + w / 2},${y + h / 2})\\1c${bgr(color)}\\1a&H${a}&\\3c${bgr(strokeColor)}\\bord${stroke}\\shad0\\frz${rotate}${pop ? POP : ''}\\p1}${shape}{\\p0}`);
  };
  const raw = (layer, start, end, body) => add(layer, start, end, body);
  const toString = () => `[Script Info]\nScriptType: v4.00+\nPlayResX: 720\nPlayResY: 1280\nScaledBorderAndShadow: yes\nWrapStyle: 2\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: D,${BODY},60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${events.join('\n')}\n`;
  return { text, box, raw, toString };
}

function twoLines(sheet, start, end, y, small, big, pop = true) {
  const bigSize = fit(big, 132, 660, POSTER);
  sheet.text(start, end, 360, y - bigSize * 0.82, small, { size: 98, font: POSTER, stroke: 9, shadow: 5, rotate: 3, pop, max: 640 });
  sheet.text(start, end, 360, y, big, { size: bigSize, font: POSTER, color: C.yellow, stroke: 10, shadow: 6, rotate: 3, pop, max: 660, layer: 6 });
}

// ---------- timeline
const COVER_SECONDS = 1.1;
export function buildTimeline(plan, takes, ctaSeconds) {
  const voices = [];
  const cuts = [];
  const captions = [];
  let clock_ = 0.1;
  plan.segments.forEach((segment, index) => {
    const beats = takes[index].beats;
    const from = Math.max(0, beats[0].start - 0.05);
    const to = beats.at(-1).end + 0.08;
    const offset = clock_;
    const at = (source) => offset + (source - from) / SPEED;
    voices.push({ index, from, to, offset });
    beats.forEach((beat, order) => {
      const start = order === 0 ? (index === 0 ? 0 : offset) : at(beat.start);
      const end = order === beats.length - 1 ? at(to) : at(beat.end);
      const cut = { start, end, visual: beat.visual, segment: index, source: from + Math.max(0, start - offset) * SPEED };
      const opening = index === 0 && order === 0;
      if (opening) {
        // The poster is a flash, not a slide: hand over to the film quickly.
        const flip = end - COVER_SECONDS > 0.35 ? COVER_SECONDS : end;
        cuts.push({ ...cut, end: flip, visual: { kind: 'cover' } });
        if (flip < end) cuts.push({ ...cut, start: flip, source: from + (flip - offset) * SPEED });
      } else cuts.push(cut);
      captions.push({ start, end, text: beat.text, big: beat.big, onCard: ['card', 'chat'].includes(beat.visual.kind), hidden: opening });
    });
    clock_ = at(to);
  });
  const ctaStart = clock_ + 0.03;
  const ctaEnd = ctaStart + ctaSeconds / VOICE_SPEED;
  const total = ctaEnd + 0.6;
  if (plan.cta?.spoken) {
    captions.push({ start: ctaStart, end: ctaEnd, text: plan.cta.spoken, big: null, onCard: true, hidden: false, isCta: true });
  }
  cuts.push({ start: clock_, end: total, visual: { kind: 'end' } });
  // One picture held for two beats is one cut, unless it is the presenter:
  // a punch-in keeps a talking head moving.
  const merged = [];
  for (const cut of cuts) {
    const last = merged.at(-1);
    const held = last && last.visual.kind !== 'presenter' && JSON.stringify(last.visual) === JSON.stringify(cut.visual);
    if (held) last.end = cut.end;
    else merged.push({ ...cut });
  }
  return { voices, cuts: merged, captions, ctaStart, total };
}

// ---------- pictures drawn by the program
/** Cuts the presenter out of an even backdrop, whatever shade it was shot in.
 * Returns null when the backdrop is not even enough to trust the cut. */
export async function cutOut(shot) {
  const { data, info } = await sharp(shot).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const at = (x, y) => (y * width + x) * 4;
  const samples = [];
  for (let step = 0; step < 40; step += 1) {
    samples.push(at(Math.floor((step / 40) * width), 6), at(4, Math.floor((step / 40) * height * 0.35)), at(width - 5, Math.floor((step / 40) * height * 0.35)));
  }
  const key = [0, 1, 2].map((channel) => samples.map((index) => data[index + channel]).sort((a, b) => a - b)[samples.length >> 1]);
  const sum = key[0] + key[1] + key[2] || 1;
  const chroma = (index) => {
    const total = data[index] + data[index + 1] + data[index + 2] || 1;
    return Math.hypot(data[index] / total - key[0] / sum, data[index + 1] / total - key[1] / sum);
  };
  if (key[1] < key[0] * 1.2 || key[1] < key[2] * 1.2) return null; // not a green backdrop
  let removed = 0;
  for (let index = 0; index < data.length; index += 4) {
    // The colour of near-black hair is noise, but a lit backdrop is never dark.
    const dark = (0.34 - (data[index] + data[index + 1] + data[index + 2]) / sum) / 0.14;
    const alpha = Math.max(0, Math.min(1, Math.max((chroma(index) - 0.07) / 0.07, dark)));
    if (alpha < 0.5) removed += 1;
    data[index + 3] = Math.round(alpha * 255);
    data[index + 1] = Math.min(data[index + 1], Math.max(data[index], data[index + 2]) + 6); // green spill
  }
  // Crumbs of backdrop and pinholes vanish; the outline stays.
  const { data: smooth } = await sharp(data, { raw: { width, height, channels: 4 } }).extractChannel(3).median(7).raw().toBuffer({ resolveWithObject: true });
  for (let index = 0; index < width * height; index += 1) data[index * 4 + 3] = smooth[index];
  const share = removed / (width * height);
  if (share < 0.2 || share > 0.85) return null;
  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

export async function coverBase(shot, output, cut = null) {
  const cutout = cut ? await readFile(cut) : await cutOut(shot);
  // No clean cut-out: the full photo still makes a good poster.
  if (!cutout) {
    // The headline fills the top third, so the photo goes below it and her face
    // stays free; the space above is the same room, out of focus.
    const drop = Math.round(H * 0.2);
    const photo = await sharp(shot).resize(W, H, { fit: 'cover' }).modulate({ saturation: 1.15 }).toBuffer();
    const fade = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H - drop}"><defs><linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".12" stop-color="#fff"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#f)"/></svg>`);
    const lower = await sharp(await sharp(photo).extract({ left: 0, top: 0, width: W, height: H - drop }).toBuffer()).ensureAlpha().composite([{ input: fade, blend: 'dest-in' }]).png().toBuffer();
    const above = await sharp(await sharp(photo).extract({ left: 0, top: 0, width: W, height: Math.round(H * 0.12) }).toBuffer()).resize(W, H, { fit: 'fill' }).blur(40).toBuffer();
    await sharp(above).composite([{ input: lower, left: 0, top: drop }]).png().toFile(output);
    return;
  }

  const rays = Array.from({ length: 24 }, (_, index) => {
    const point = (angle) => `${540 + 2400 * Math.cos((angle * Math.PI) / 180)},${960 + 2400 * Math.sin((angle * Math.PI) / 180)}`;
    return `<polygon points="540,960 ${point(index * 15)} ${point(index * 15 + 6)}" fill="#fff" fill-opacity=".28"/>`;
  }).join('');
  const back = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFB21E"/><stop offset="1" stop-color="#FF7A1A"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>${rays}</svg>`);
  // Where she runs out of the still, that straight edge goes off the poster too.
  const still = await sharp(cutout).metadata();
  const { info: seen } = await sharp(cutout).trim({ threshold: 1 }).toBuffer({ resolveWithObject: true });
  const cutLeft = -(seen.trimOffsetLeft ?? 0) <= 2;
  const cutRight = still.width + (seen.trimOffsetLeft ?? 0) - seen.width <= 2;
  const person = await sharp(cutout).trim({ threshold: 1 }).resize(cutLeft && cutRight ? { width: W + 16 } : { height: 1340, width: 1040, fit: 'inside' }).extend({ top: 34, bottom: 0, left: 34, right: 34, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const { width, height } = await sharp(person).metadata();
  // White sticker edge: grow the cut-out's alpha and fill it with white.
  const { data: mask } = await sharp(person).extractChannel('alpha').blur(9).raw().toBuffer({ resolveWithObject: true });
  const sticker = Buffer.alloc(width * height * 4, 255);
  for (let index = 0; index < width * height; index += 1) sticker[index * 4 + 3] = Math.max(0, Math.min(255, (mask[index] - 14) * 12));
  const edge = await sharp(sticker, { raw: { width, height, channels: 4 } }).png().toBuffer();
  const left = cutLeft ? -42 : cutRight ? W - width + 42 : Math.max(0, Math.round((W - width) / 2) - 70);
  // Her head stays below the headline; a taller picture loses its lower end.
  const top = Math.max(H - 1374, H - height);
  const part = { left: Math.max(0, -left), top: 0, width: Math.min(width - Math.max(0, -left), W - Math.max(0, left)), height: Math.min(height, H - top) };
  const layers = await Promise.all([edge, person].map(async (layer) => ({ input: await sharp(layer).extract(part).png().toBuffer(), left: Math.max(0, left), top })));
  await sharp(back).composite(layers).png().toFile(output);
}

/** Dark, blurred still from the shoot, so text screens belong to the same film. */
async function calm(source, output) {
  const tint = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#0E2054" fill-opacity=".66"/></svg>`);
  await sharp(source).resize(W, H, { fit: 'cover' }).blur(22).composite([{ input: tint }]).png().toFile(output);
}

function drawCover(sheet, plan, end) {
  const { line1, line2, sub, badge } = plan.cover;
  sheet.text(0, end, 360, 165, line1, { size: 190, font: POSTER, stroke: 14, shadow: 8, rotate: 4, max: 640 });
  sheet.text(0, end, 360, 350, line2, { size: 205, font: POSTER, color: C.yellow, stroke: 14, shadow: 8, rotate: 4, max: 660, layer: 6 });
  if (badge) {
    const w = Math.min(330, widthOf(badge, 60) + 56);
    sheet.box(0, end, 700 - w, 960, w, 84, 22, C.red, { stroke: 4, rotate: -6, layer: 7 });
    sheet.text(0, end, 700 - w / 2, 1002, badge, { size: 60, rotate: -6, max: w - 40, layer: 8 });
  }
  if (sub) {
    const w = Math.min(640, widthOf(sub, 84) + 80);
    sheet.box(0, end, 360 - w / 2, 1104, w, 118, 28, C.navy, { layer: 7 });
    sheet.text(0, end, 360, 1163, sub, { size: 84, max: w - 60, layer: 8 });
  }
}

function drawCard(sheet, cut, plan) {
  const { start, end, visual } = cut;
  if (visual.kind === 'chat') {
    sheet.box(start, end, 40, 190, 640, 120, 34, C.white);
    sheet.box(start, end, 64, 214, 72, 72, 36, C.blue, { layer: 4 });
    sheet.text(start, end, 100, 250, 'AI', { size: 46 });
    sheet.text(start, end, 158, 250, plan.brand?.name || '', { size: 50, color: C.ink, align: 4, max: 480 });
    const step = Math.min(0.5, (end - start) / (visual.messages.length + 1));
    visual.messages.slice(0, 4).forEach((message, index) => {
      const at = start + 0.04 + index * step;
      const w = Math.min(560, widthOf(message.text, 54) + 60);
      const x = message.me ? 680 - w : 40;
      sheet.box(at, end, x, 350 + index * 120, w, 94, 30, message.me ? C.green : C.white, { pop: true });
      sheet.text(at, end, x + w / 2, 397 + index * 120, message.text, { size: 54, color: message.me ? C.white : C.ink, max: w - 40, pop: true });
    });
  } else {
    sheet.box(start, end, 50, 200, 620, 640, 40, C.white);
    sheet.box(start, end, 50, 200, 620, 112, 40, C.blue, { layer: 4 });
    sheet.text(start, end, 86, 256, plan.brand?.name || '', { size: 52, align: 4, max: 540 });
    sheet.text(start, end, 86, 372, visual.title, { size: 68, color: C.ink, align: 4, max: 540 });
    const lines = visual.lines.slice(0, 3);
    const step = Math.min(0.28, (end - start) / (lines.length + 1));
    lines.forEach((line, index) => {
      const y = 440 + index * 126;
      const at = start + 0.06 + index * step;
      sheet.box(at, end, 86, y, 548, 104, 24, C.pale, { layer: 4 });
      sheet.box(at, end, 108, y + 24, 56, 56, 28, C.green, { layer: 5 });
      sheet.raw(6, at, end, `{\\an7\\pos(0,0)\\1a&HFF&\\3c&HFFFFFF&\\bord3.4\\shad0\\p1}m 123 ${y + 53} l 133 ${y + 64} l 151 ${y + 41} l 133 ${y + 64}{\\p0}`);
      sheet.text(at, end, 188, y + 52, line, { size: 52, color: C.ink, align: 4, max: 420 });
    });
  }
  sheet.text(start, end, 690, 1244, '界面示意', { size: 32, color: 'D2DAEB', align: 6 });
}

function drawEnd(sheet, plan, start, end) {
  const { line1, line2, button, sub } = plan.cta;
  twoLines(sheet, start, end, 420, line1 || plan.cover.line1, line2 || plan.cover.line2);
  sheet.text(start + 0.12, end, 360, 560, plan.brand?.name || '', { size: 74, stroke: 5, pop: true });
  const at = start + 0.25;
  sheet.raw(6, at, end, `{\\move(360,700,360,724,0,320)\\an5\\1c${bgr(C.yellow)}\\bord2\\shad0\\p1}m 0 0 l 84 0 l 42 66{\\p0}`);
  sheet.box(at, end, 80, 780, 560, 156, 78, C.green, { stroke: 6, pop: true });
  sheet.text(at, end, 360, sub ? 836 : 858, button, { size: 80, pop: true, max: 480 });
  sheet.text(at, end, 360, 896, sub, { size: 48, pop: true, max: 460 });
}

// ---------- sound effects, generated so no licence is involved
function soundEffects({ cuts, captions, total }) {
  const rate = 44100;
  const out = new Float32Array(Math.ceil((total + 0.5) * rate));
  const add = (at, seconds, wave) => {
    const from = Math.floor(Math.max(0, at) * rate);
    for (let index = 0; index < seconds * rate && from + index < out.length; index += 1) out[from + index] += wave(index / rate);
  };
  let seed = 7;
  let smooth = 0;
  const noise = () => { seed = (seed * 16807) % 2147483647; smooth += ((seed / 1073741823.5 - 1) - smooth) * 0.16; return smooth; };
  const boom = (gain) => (t) => gain * Math.sin(2 * Math.PI * (95 * t - 90 * t * t)) * Math.exp(-11 * t);
  add(0, 0.35, boom(0.8));
  cuts.slice(1).forEach((cut) => add(cut.start - 0.1, 0.22, (t) => 0.7 * noise() * Math.sin((Math.PI * t) / 0.22) ** 2));
  captions.filter((item) => item.big).forEach((item) => add(item.start, 0.35, boom(0.3)));
  cuts.filter((cut) => cut.visual.kind === 'chat').forEach((cut) => add(cut.start + 0.04, 0.3, (t) => 0.2 * (Math.sin(2 * Math.PI * 1318 * t) + 0.6 * Math.sin(2 * Math.PI * 1976 * t)) * Math.exp(-14 * t)));
  add(cuts.at(-1).start, 0.35, boom(0.7));
  const wav = Buffer.alloc(44 + out.length * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + out.length * 2, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(out.length * 2, 40);
  out.forEach((value, index) => wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), 44 + index * 2));
  return wav;
}

/** takes[i] = {file, beats}, broll = {id: file}, coverFile or coverStill = {frame, cut}, cta = {file, seconds}, music = file */
export async function composeAd({ plan, takes, broll, coverFile, coverStill = null, cta, music, workdir }) {
  await ensureFonts(workdir);
  const timeline = buildTimeline(plan, takes, cta.seconds);
  const { cuts, captions, voices, ctaStart, total } = timeline;
  const at = (name) => path.join(workdir, name);
  if (!coverStill) await run(['-ss', '1.2', '-i', coverFile, '-frames:v', '1', at('cover-shot.png')], workdir);
  const sceneSource = Object.values(broll).at(-1) ?? takes.find((take) => !take.voiceover)?.file ?? coverFile;
  await run(['-ss', '1', '-i', sceneSource, '-frames:v', '1', at('scene.png')], workdir);
  await Promise.all([coverBase(coverStill?.frame ?? at('cover-shot.png'), at('cover-base.png'), coverStill?.cut), calm(at('scene.png'), at('calm.png'))]);

  const files = [];
  let talking = 0;
  for (const [index, cut] of cuts.entries()) {
    const frames = Math.round(cut.end * FPS) - Math.round(cut.start * FPS);
    if (frames < 1) continue;
    const seconds = frames / FPS;
    const kind = cut.visual.kind === 'broll' && !broll[cut.visual.id] ? 'presenter' : cut.visual.kind;
    const still = kind === 'cover' ? 'cover-base.png' : ['card', 'chat', 'end'].includes(kind) ? 'calm.png' : null;
    const zoom = still ? (kind === 'cover' ? 1.06 : 1) : kind === 'presenter' ? [1, 1.24, 1.08][talking++ % 3] : 1;
    const speed = kind === 'presenter' ? SPEED : 1.1;
    const input = still
      ? ['-loop', '1', '-framerate', String(FPS), '-i', at(still)]
      : ['-ss', (kind === 'presenter' ? cut.source : 0.25).toFixed(3), '-i', kind === 'presenter' ? takes[cut.segment].file : broll[cut.visual.id]];
    const grow = `(${zoom}+${still ? 0.02 : 0.055}*t/${seconds.toFixed(3)})`;
    const filter = `${still ? '' : `setpts=(PTS-STARTPTS)/${speed},`}fps=${FPS},tpad=stop_mode=clone:stop_duration=${seconds.toFixed(3)},scale=w='2*trunc(${W}*${grow}/2)':h='2*trunc(${H}*${grow}/2)':eval=frame:flags=bilinear,crop=${W}:${H}:(iw-${W})/2:(ih-${H})*0.3,setsar=1,format=yuv420p`;
    const file = at(`cut-${index}.mp4`);
    await run([...input, '-an', '-vf', filter, '-frames:v', String(frames), '-r', String(FPS), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '14', file], workdir);
    files.push(file);
  }
  await writeFile(at('cuts.txt'), files.map((file) => `file '${path.basename(file)}'`).join('\n'));

  const sheet = createSheet();
  drawCover(sheet, plan, cuts[0].end);
  for (const cut of cuts) if (['card', 'chat'].includes(cut.visual.kind)) drawCard(sheet, cut, plan);
  for (const cut of cuts.slice(1, -1)) {
    if (['card', 'chat'].includes(cut.visual.kind) || !plan.topLine?.[0]) continue;
    const [first, second = ''] = plan.topLine.map(assText);
    sheet.raw(5, cut.start, cut.end, `{\\an5\\pos(360,92)\\fn${BODY}\\fs${fit(`${first} ${second}`, 52, 640, BODY)}\\bord4\\shad0\\3c&H000000&\\1c${bgr(C.yellow)}}${first} {\\1c&HFFFFFF&}${second}`);
  }
  for (const item of captions) {
    if (item.hidden) continue;
    if (item.big?.[1]) twoLines(sheet, item.start, item.end, item.onCard ? 1090 : 1050, item.big[0], item.big[1]);
    else sheet.text(item.start, item.end, 360, item.onCard ? 1090 : 1040, item.text, { size: 88, stroke: 6, pop: true, max: 660 });
  }
  drawEnd(sheet, plan, cuts.at(-1).start, total);
  await writeFile(at('overlay.ass'), sheet.toString());
  await writeFile(at('sfx.wav'), soundEffects(timeline));

  const audioInputs = voices.flatMap((voice) => ['-i', takes[voice.index].file]);
  const count = voices.length;
  const graph = [
    `[0:v]ass=overlay.ass:fontsdir=fonts[v]`,
    ...voices.map((voice, index) => `[${index + 1}:a]atrim=${voice.from.toFixed(3)}:${voice.to.toFixed(3)},asetpts=PTS-STARTPTS,atempo=${SPEED},aresample=44100,adelay=${Math.round(voice.offset * 1000)}:all=1[a${index}]`),
    `[${count + 1}:a]asetpts=PTS-STARTPTS,atempo=${VOICE_SPEED},aresample=44100,adelay=${Math.round(ctaStart * 1000)}:all=1[a${count}]`,
    `${Array.from({ length: count + 1 }, (_, index) => `[a${index}]`).join('')}amix=${count + 1}:normalize=0,highpass=f=80,loudnorm=I=-15:TP=-2,aresample=44100,apad,atrim=0:${total.toFixed(3)},asplit[voice][key]`,
    `[${count + 2}:a]aresample=44100,aloop=loop=-1:size=2147483647,atrim=0:${total.toFixed(3)},volume=0.55,afade=t=out:st=${(total - 0.6).toFixed(3)}:d=0.6[music]`,
    '[music][key]sidechaincompress=threshold=0.03:ratio=7:attack=15:release=260[bed]',
    `[${count + 3}:a]volume=0.5[sfx]`,
    `[voice][bed][sfx]amix=3:normalize=0:duration=first,loudnorm=I=-14:TP=-1.5,aresample=48000[a]`,
  ].join(';');
  await run(['-f', 'concat', '-safe', '0', '-i', at('cuts.txt'), ...audioInputs, '-i', cta.file, '-i', music, '-i', at('sfx.wav'),
    '-filter_complex', graph, '-map', '[v]', '-map', '[a]', '-t', total.toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', at('final.mp4')], workdir);
  await run(['-ss', Math.max(0, cuts[0].end - 0.12).toFixed(3), '-i', at('final.mp4'), '-frames:v', '1', '-q:v', '2', at('cover.jpg')], workdir);
  return { file: at('final.mp4'), coverFile: at('cover.jpg'), data: await readFile(at('final.mp4')), seconds: total, cuts: cuts.length };
}
