// Films several Flow clips at once in one signed-in Chrome, one tab pair each.
// The page handling follows flow-runner.mjs v1.2 on the shooting computer,
// which opens and closes Chrome for every clip and films one at a time.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const HOME = 'https://flow.google.com/';
const fault = (code, message, more = {}) => Object.assign(new Error(message), { code, ...more });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const projectBase = (url) => url?.match(/^(https:\/\/flow\.google\.com\/project\/[^/?#]+)/)?.[1] ?? null;
const bodyOf = (page) => page.locator('body').innerText().catch(() => '');
const shown = (locator) => locator.isVisible().catch(() => false);

/** One at a time, in order of asking; a failure does not block the next. */
export function turnstile() {
  let last = Promise.resolve();
  return (work) => { const mine = last.then(work, work); last = mine.catch(() => {}); return mine; };
}

/** The innermost thing on the page that reads just "Approve", whatever it is made of. */
async function approveByWords(page) {
  const found = await page.evaluateHandle(() => {
    const all = [];
    const walk = (root) => { for (const one of root.querySelectorAll('*')) { all.push(one); if (one.shadowRoot) walk(one.shadowRoot); } };
    walk(document);
    const reads = (one) => /^(check\s*)?(批准|核准|Approve)$/i.test((one.innerText || '').trim()) && one.getClientRects().length > 0 && !one.closest('[aria-disabled="true"]');
    return all.filter(reads).filter((one) => ![...one.children].some(reads)).at(-1) ?? null;
  }).catch(() => null);
  return found?.asElement() ?? null;
}

/** Prices named in a text, in the Chinese and the English page. */
export function pricesIn(text) {
  return [...text.matchAll(/消耗\s*(\d+)\s*个点数|(\d+)\s*(?:个点数|個點數|點數|(?:Flow |AI )?credits?\b)/gi)].map((match) => Number(match[1] ?? match[2]));
}

/** What the conversation says after our own last message. */
export function readChat(text, sent) {
  const from = text.lastIndexOf(sent.slice(0, 18));
  const tail = from >= 0 ? text.slice(from) : text.slice(-1500);
  const started = /已开始|開始生成|开始生成视频|正在开始|已經開始|已開始|排队|排隊|play_circle|has started|have started|is generating|is being generated|queued/i.test(tail);
  return {
    tail, started,
    // Taken away by Flow after it was ordered; nothing will come any more.
    deleted: /视频已删除|影片已刪除|video has been deleted/i.test(tail),
    failed: /音频生成失败|音訊生成失敗|生成失败，请尝试|生成失敗，請嘗試|无法生成此视频|無法生成此影片|无法生成这个视频|audio generation failed|generation failed|failed to generate|(?:couldn['’]t|unable to|can['’]t) generate (?:this|the) video/i.test(tail),
    refused: !started && /视频已删除|影片已刪除|已被取消|已取消|无法生成|無法生成|违反|違反|失败|失敗|不支持|額度不足|积分不足|点数不足|violat|cancell?ed|not enough credits|insufficient credits|out of credits/i.test(tail),
    broken: !started && /出了点问题，请重试|出了點問題，請重試|Something went wrong/i.test(tail),
    promised: !started && /我会|我會|我将|我將|将为[你您]|將為[你您]|已完成|為你生成|为你生成|I['’]ll|I will|Done/.test(tail),
    asking: !started && /[？?]\s*(\n|$)|请问|請問|prompt_suggestion/.test(tail),
    asks: pricesIn(tail),
  };
}

export function chromePath() {
  const found = [process.env.FLOW_CHROME, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe')].find((file) => file && existsSync(file));
  if (!found) throw fault('NO_CHROME', 'Chrome not found');
  return found;
}

/** Starts the profile's Chrome off screen and connects to it. */
export async function openChrome({ chromium, profile, downloads }) {
  // Windows keeps blocks of ports for itself, so a fixed port may never open.
  // Chrome picks a free one and writes it into this file of the profile.
  const portFile = path.join(profile, 'DevToolsActivePort');
  rmSync(portFile, { force: true });
  const child = spawn(chromePath(), [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
    '--remote-debugging-port=0', '--window-position=-3000,-3000', '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
  child.on('error', () => {});
  let browser;
  let why = '';
  for (let i = 0; i < 60 && !browser; i += 1) {
    await sleep(700);
    const port = existsSync(portFile) ? Number(readFileSync(portFile, 'utf8').split('\n')[0]) : 0;
    if (!port) { why = 'no port opened'; continue; }
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch((error) => { why = String(error.message).split('\n')[0]; return null; });
  }
  if (!browser) {
    // Chrome hands over to a window that already has this profile and quits.
    const handed = child.exitCode !== null;
    child.kill();
    throw fault('CDP_FAIL', handed ? 'a Chrome window of this profile is already open; close it' : `Chrome did not answer: ${why.slice(0, 120)}`);
  }
  const context = browser.contexts()[0];
  mkdirSync(downloads, { recursive: true });
  // The profile stays locked until its Chrome is really gone.
  const gone = new Promise((resolve) => { child.once('exit', resolve); });
  return { context, close: async () => {
    const cdp = await browser.newBrowserCDPSession().catch(() => null);
    await Promise.race([cdp?.send('Browser.close').catch(() => {}), sleep(3000)]);
    if (await Promise.race([gone.then(() => false), sleep(25_000).then(() => true)])) { child.kill(); await Promise.race([gone, sleep(3000)]); }
    await Promise.race([browser.close().catch(() => {}), sleep(2000)]);
    await sleep(2000);
  } };
}

/** `context` is a signed-in browser context; `pace` shortens waits in tests. */
export function flowTabs({ context, email, close = async () => {}, pace = 1, log = () => {} }) {
  const rest = (page, ms) => page.waitForTimeout(Math.max(1, ms * pace));
  const alone = turnstile(); // new projects and downloads must not overlap

  const settle = async (page) => {
    for (let i = 0; i < 6; i += 1) {
      const skip = page.getByRole('button', { name: /^(跳过|略過|Skip|知道了|Got it|关闭|Close|Dismiss)$/i }).first();
      // News about Flow itself, shown once to an account; nothing to agree to.
      if (await shown(page.getByText('View all changelogs').first())) { await page.keyboard.press('Escape').catch(() => {}); await rest(page, 500); }
      if (await shown(skip)) await skip.click({ force: true }).catch(() => {});
      else if (await page.locator('.walkthrough-click-shield').count().catch(() => 0)) await page.keyboard.press('Escape').catch(() => {});
      else break;
      await rest(page, 600);
    }
  };
  const go = async (page, url, ms = 4000) => { await page.goto(url, { waitUntil: 'domcontentloaded' }); await rest(page, ms); };
  // A profile that has not used Flow yet lands on the public front page.
  const enter = async (page) => {
    await go(page, HOME, 4000);
    const door = page.getByText(/^\s*(使用\s*Google Flow\s*(创建|創作|建立)|Create with (Google )?Flow)\s*$/i).first();
    if (await shown(door)) {
      const popup = context.waitForEvent('page', { timeout: Math.max(300, 8000 * pace) }).catch(() => null);
      await door.click({ timeout: 10_000 });
      await rest(page, 7000);
      const opened = await popup;
      if (opened) { const url = opened.url(); await opened.close().catch(() => {}); await go(page, url, 5000); }
      if (await shown(door)) throw fault('NOT_LOGGED_IN', 'still on the front page after the entry button');
    }
    signedIn(page);
  };
  const signedIn = (page) => { if (/accounts\.google\.com/.test(page.url())) throw fault('NOT_LOGGED_IN', 'not signed in'); };
  const account = async (page) => {
    const label = await page.locator('[aria-label*="Google 账号"], [aria-label*="Google 帳"], [aria-label*="Google Account"]').first().getAttribute('aria-label', { timeout: 15_000 }).catch(() => '') || '';
    return label.match(/\(([^)]+@[^)]+)\)/)?.[1] ?? (await bodyOf(page)).match(/[\w.+-]+@gmail\.com/)?.[0] ?? null;
  };
  const check = async (page) => {
    const found = await account(page);
    if (found?.toLowerCase() !== email.toLowerCase()) throw fault('WRONG_ACCOUNT', found ? 'this Chrome holds another account' : 'could not read which account this Chrome holds');
  };
  const newProject = (page) => alone(async () => {
    await enter(page);
    if (!projectBase(page.url())) {
      const create = page.getByText(/^\s*(add\w*\s*)?(新建项目|新增專案|建立專案|New project|Create project)\s*$/i).first();
      await settle(page);
      if (!(await shown(create))) await page.getByText(/^\s*(项目|專案|Projects)\s*$/i).first().click({ timeout: 5000 }).catch(() => {});
      await rest(page, 1500);
      await create.click({ timeout: 20_000 });
      await page.waitForURL(/\/project\//, { timeout: 30_000 });
      await rest(page, 3000);
    }
    return projectBase(page.url());
  });
  const videos = (page) => page.$$eval('flow-video-tile img', (images) => images.map((image) => image.getAttribute('src')).filter(Boolean)).catch(() => []);
  const newest = (page) => page.locator('flow-grid-tile-container').filter({ has: page.locator('flow-video-tile') }).first();

  // The newest video of this tab's own project, so tabs never mix up clips.
  const save = async (page, folder) => {
    const whys = [];
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      // One attempt per turn: a clip that will not come must not hold up the others.
      // Reading the page's own player touches nothing shared, so it needs no turn.
      const file = await (attempt % 3 === 1 ? (work) => work() : alone)(() => fetchNewest(page, folder, attempt).catch(async (error) => {
        whys.push(String(error.message).split('\n').slice(0, 1).join('').slice(0, 70));
        log(`下载第 ${attempt} 次没成功：${whys.at(-1)}`);
        // What was on the screen at that moment, before anything is reloaded.
        const tile = await newest(page).evaluate((one) => one.outerHTML.replace(/\s+/g, ' ').slice(0, 3000), undefined, { timeout: 2000 }).catch(() => 'no tile');
        const menu = await page.$$eval('[role="menuitem"], button', (all) => all.filter((one) => one.getClientRects().length).map((one) => `${one.getAttribute('role') ?? 'button'} | ${one.getAttribute('aria-label') ?? ''} | ${one.innerText.replace(/\s+/g, ' ').slice(0, 40)}`).slice(0, 80)).catch(() => []);
        appendFileSync(path.join(folder, 'why-download.txt'), [`--- try ${attempt}`, String(error.message).slice(0, 800), tile, ...menu, ''].join('\n').replace(/[\w.+-]+@[\w.-]+/g, '<mail>'));
        await page.screenshot({ path: path.join(folder, 'why-download.png'), timeout: 5000 }).catch(() => {});
        return null;
      }));
      if (file) return file;
      await page.keyboard.press('Escape').catch(() => {});
      await rest(page, 1500);
      await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
      await rest(page, 4000);
    }
    throw fault('DOWNLOAD_FAIL', `the clip is made but could not be downloaded: ${whys.slice(-3).join(' / ')}`);
  };
  const fetchNewest = async (page, folder, attempt) => {
    await settle(page);
    const tile = newest(page);
    const target = path.join(folder, `flow-${Date.now()}.mp4`);
    await tile.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    await page.mouse.move(2, 2).catch(() => {}); // the buttons only show when the pointer arrives
    await tile.hover({ timeout: 6000 });
    // First straight from the page's own player: seconds, where the menu often
    // ends without any file. The menu stays as the second way.
    if (attempt % 3 === 1) {
      await rest(page, 1500);
      const source = async () => page.$$eval('flow-grid-tile-container video, video', (all) => all.map((one) => one.currentSrc || one.src).filter(Boolean)[0] ?? null).catch(() => null);
      let from = await tile.locator('video').first().evaluate((one) => one.currentSrc || one.src, undefined, { timeout: 2000 }).catch(() => null);
      if (!from) { await tile.click({ timeout: 6000 }); await rest(page, 3000); from = await source(); }
      if (!from) throw new Error('no player on the page');
      const width = await tile.locator('video').first().evaluate((one) => one.videoWidth, undefined, { timeout: 2000 }).catch(() => 0);
      if (width && width < 700) throw new Error(`the player only has ${width} wide`);
      // The page may fetch it itself; if the video host refuses that, the browser session does.
      const inside = await page.evaluate(async (url) => { const answer = await fetch(url); if (!answer.ok) throw new Error('refused'); const data = new Uint8Array(await answer.arrayBuffer()); let text = ''; for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192)); return btoa(text); }, from).catch(() => null);
      const bytes = inside ? Buffer.from(inside, 'base64') : await (await context.request.get(from, { timeout: 45_000 })).body();
      if (bytes.subarray(4, 8).toString('latin1') !== 'ftyp') throw new Error('the player gave no video file');
      writeFileSync(target, bytes);
      return target;
    }
    const byFolder = attempt % 3 === 0;
    const had = new Set(readdirSync(folder));
    if (byFolder) {
      const cdp = await context.newCDPSession(page);
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: folder, eventsEnabled: true }).catch(() => {});
    }
    const waiting = byFolder ? null : page.waitForEvent('download', { timeout: 20_000 }).catch(() => null);
    await tile.locator('button[aria-label="更多选项"], button[aria-label="更多選項"], button[aria-label^="More" i]').first().click({ timeout: 6000 });
    // The menu still moves while it opens, so a pointer sent at once can land on
    // the entry next to it: let it settle, then make sure the sizes are showing.
    const entry = page.getByRole('menuitem', { name: /^\s*(download\s*)?(下载|下載|Download)/i }).first();
    const size = page.locator('[role="menuitem"]').filter({ hasText: /720p/ }).filter({ hasNotText: /下载|下載|Download/i }).last();
    await entry.waitFor({ state: 'visible', timeout: 6000 });
    await rest(page, 600);
    for (const open of [() => entry.hover({ timeout: 4000 }), async () => { await page.mouse.move(2, 2); await entry.hover({ timeout: 4000 }); }, () => entry.click({ timeout: 4000 }), () => page.keyboard.press('ArrowRight')]) {
      await open().catch(() => {});
      if (await size.waitFor({ state: 'visible', timeout: 1500 }).then(() => true, () => false)) break;
    }
    await size.click({ timeout: 4000, force: true });
    for (let i = 0; byFolder && i < 25; i += 1) {
      await sleep(1000);
      const name = readdirSync(folder).find((one) => !had.has(one) && !/\.(crdownload|tmp|png|txt|json)$/.test(one));
      if (!name || !statSync(path.join(folder, name)).size) continue;
      await sleep(1000);
      renameSync(path.join(folder, name), target);
      return target;
    }
    const download = await waiting;
    if (!download) throw new Error('no file arrived');
    await download.saveAs(target);
    if (!statSync(target).size) throw new Error('the file is empty');
    return target;
  };

  /** Gives Flow pictures to work from: the presenter's own look, or the shop's real place and devices. */
  const attach = async (page, files, agreed) => {
    // A name of its own for every picture: an earlier film's presenter may
    // still be in the same project.
    const named = files.map((file) => { const buffer = readFileSync(file); return { name: `${path.basename(file, path.extname(file))}-${createHash('sha256').update(buffer).digest('hex').slice(0, 10)}${path.extname(file)}`, mimeType: /png$/i.test(file) ? 'image/png' : 'image/jpeg', buffer }; });
    const upload = page.locator('input[type="file"]').first();
    let sent = await upload.count() ? await upload.setInputFiles(named).then(() => true, () => false) : false;
    if (!sent) {
      const add = await page.getByRole('button', { name: /Add ingredients|添加素材|新增素材|添加元素|将.*添加到提示/i }).first().click({ timeout: 8000 }).then(() => true, () => false);
      if (!add) throw fault('NO_UPLOAD', 'the page offers no place for a picture');
      await rest(page, 1200);
      const entry = page.locator('[role="menuitem"], [role="option"], [role="tab"], button').filter({ hasText: /Upload|上传|上傳/i }).last();
      const chooser = page.waitForEvent('filechooser', { timeout: 15_000 }).catch(() => null);
      if (await shown(entry)) await entry.click({ timeout: 5000 }).catch(() => {});
      const opened = await chooser;
      if (opened) { await opened.setFiles(named); sent = true; }
    }
    if (!sent) throw fault('NO_UPLOAD', 'the page offers no place for a picture');
    // A first upload may ask about rights to the picture; that answer is the owner's to give.
    const last = named.at(-1).name;
    const into = page.locator('button').filter({ hasText: /^\s*(Add to prompt|添加到提示.*|加入提示.*|新增至提示.*)\s*$/i }).first();
    for (let i = 0; i < 40; i += 1) {
      await rest(page, 800);
      if (await shown(page.getByText(/have the (necessary )?rights|rights to (use|upload)|你拥有|您拥有.*权利|I agree/i).first())) {
        // Answered only where the owner gave his yes beforehand (consent.json).
        const yes = page.getByRole('button', { name: /^(I agree|同意|我同意)$/i }).first();
        if (agreed && await shown(yes)) { await yes.click({ timeout: 5000 }); continue; }
        throw fault('NEEDS_OWNER', 'the page asks to confirm rights for uploaded pictures');
      }
      if (await shown(page.getByText(/Uploading|正在上传|正在上傳/i).first())) continue;
      const mine = page.locator('button').filter({ hasText: last }).first();
      if (!await shown(mine) || !await shown(into)) continue;
      await mine.click({ timeout: 5000 }).catch(() => {});
      await rest(page, 400);
      await into.click({ timeout: 5000 }).catch(() => {});
      await rest(page, 800);
      if (await shown(into)) continue;
      return;
    }
    throw fault('NO_UPLOAD', 'the picture did not arrive');
  };

  const composer = (page) => page.locator('[contenteditable="true"], textarea:visible').last();

  /** Leaves what the pages said and looked like, without the account name. */
  const explain = async (page, media, error, folder) => {
    const buttons = await page.$$eval('button, [role="button"], a, [contenteditable="true"], textarea', (all) => all.map((one) => `${one.tagName} ${one.getAttribute('aria-label') ?? ''} | ${(one.innerText || one.getAttribute('placeholder') || '').replace(/\s+/g, ' ').slice(0, 60)}`).slice(0, 120)).catch(() => []);
    const report = [error.code, error.message, page.url(), '--- buttons', ...buttons, '--- approve', ...await page.$$eval('*', (all) => all.filter((one) => /^(check\s*)?(批准|核准|Approve)$/i.test((one.innerText || '').trim())).map((one) => one.outerHTML.replace(/\s+/g, ' ').slice(0, 400)).slice(-3)).catch(() => []), '--- page', (await bodyOf(page)).slice(-3000), '--- media', media?.url() ?? '', media ? (await bodyOf(media)).slice(-1500) : ''].join('\n');
    writeFileSync(path.join(folder, 'why.txt'), report.replace(/[\w.+-]+@[\w.-]+/g, '<mail>'));
    if (media) await media.screenshot({ path: path.join(folder, 'why-media.png') }).catch(() => {});
    await page.screenshot({ path: path.join(folder, 'why.png') }).catch(() => {});
  };

  /** Makes one clip. Never throws: the outcome has the runner's own shape. */
  async function shoot(prompt, folder, { project = null, chat = null, images = [], agreed = false, maxPoints, timeoutMs = 12 * 60_000 }) {
    const from = Date.now();
    const result = { status: 'RUNNING', approvals: [], startedAt: new Date().toISOString() };
    const page = await context.newPage();
    let media = null;
    try {
      if (chat) await go(page, chat);
      else {
        result.projectUrl = project ?? await newProject(page);
        await go(page, `${result.projectUrl}/chat/new`);
      }
      signedIn(page);
      result.projectUrl = projectBase(page.url()) ?? result.projectUrl;
      await check(page);
      await settle(page);
      // Now and then the page comes up empty; nothing was ordered, so load it again.
      for (let i = 0; !(await shown(composer(page))); i += 1) {
        if (i === 2) throw fault('NOT_STARTED', 'the page stayed empty');
        await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
        await composer(page).waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
      }
      media = await context.newPage();
      await go(media, result.projectUrl, 5000);
      await settle(media);
      const before = new Set(await videos(media));

      let box = page.getByRole('textbox', { name: /您希望创作什么|描述您的目标|What do you want to create|Describe your/i }).first();
      if (!(await shown(box))) box = page.locator('[contenteditable="true"], textarea').last();
      const send = async (text) => {
        await box.click({ timeout: 30_000 });
        await box.fill(text);
        const button = page.getByRole('button', { name: /开始生成|发送|傳送|提交|^\s*(send|submit|arrow_\w+)?\s*(Send|Submit|Start generat)/i }).first();
        if (await shown(button)) await button.click(); else await box.press('Enter');
        // Now and then the page swallows the click; words still in the box were not sent.
        for (let i = 0; i < 3; i += 1) {
          await rest(page, 2500);
          const left = await box.innerText({ timeout: 1000 }).catch(() => '');
          if (!left.trim().startsWith(text.slice(0, 12))) break;
          await box.press('Enter').catch(() => {});
        }
      };
      if (images.length) await attach(page, images, agreed);
      await send(prompt);
      result.submittedAt = new Date().toISOString();
      let last = prompt;
      let lastAt = Date.now();
      let approved = 0; let retried = 0; let nudged = 0; let answered = 0; let round = 0; let made = null; let failedAt = 0; let looked = false;
      await rest(page, 2500);
      result.chatUrl = page.url();
      const waited = () => (Date.now() - lastAt) / pace;
      while (!made) {
        if (Date.now() - from > timeoutMs) throw fault('TIMEOUT', 'no new video in time');
        await rest(page, 4000);
        round += 1;
        // The price question sometimes appears only on the project page.
        let yes = null; let where = page;
        for (const at of [page, media]) {
          const button = at.locator('button, [role="button"], [role="menuitem"], [role="option"], [role="radio"]').and(at.locator(':not([aria-disabled="true"])')).filter({ hasText: /^\s*(check\s*)?(批准|核准|Approve|Confirm)\s*$/i }).last();
          // Not always a real button on the page; the words are the same.
          const found = await shown(button) ? button : await approveByWords(at);
          if (found) { yes = found; where = at; break; }
        }
        const text = await bodyOf(page);
        const chatNow = readChat(text, last);
        // The price is written a moment before its button appears: wait for the
        // button. A remark typed now would only sit in the box and block it.
        const priced = readChat(text, prompt).asks.length > approved;
        if (yes) {
          // Counted from the order itself: a remark sent since then must not hide the price.
          const asks = where === page ? readChat(text, prompt).asks : pricesIn((await bodyOf(where)).slice(-800));
          if (asks.length > approved) {
            const points = asks.at(-1);
            if (points > maxPoints) throw fault('OVER_BUDGET', `asks ${points} points, limit ${maxPoints}`);
            await yes.click({ force: true });
            approved += 1;
            lastAt = Date.now();
            result.approvals.push({ at: new Date().toISOString(), points });
          } else if (!approved && waited() > 30_000) throw fault('NO_PRICE', 'asked to approve without a price, so nothing was approved', { agentText: chatNow.tail });
        }
        if (approved && chatNow.deleted) {
          failedAt ||= Date.now();
          if ((Date.now() - failedAt) / pace > 20_000) throw fault('DELETED', 'Flow took the clip away', { agentText: chatNow.tail });
        } else if (!chatNow.failed) failedAt = 0;
        else {
          // Flow shows "Failed" for a moment and often still delivers the clip.
          // Ordering it again at once would pay twice, so wait for it first.
          failedAt ||= Date.now();
          const since = (Date.now() - failedAt) / pace;
          if (!approved || since > 45_000) throw fault('GEN_FAILED', 'Flow could not make this clip', { agentText: chatNow.tail });
          if (since > 12_000 && !looked) { looked = true; await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); await rest(page, 2500); }
        }
        if (failedAt) { /* only look for the clip below */ } else if (!yes && chatNow.broken) {
          const again = page.getByRole('button', { name: /^\s*(refresh\s*)?(重试|重試|Retry|Try again)\s*$/i }).last();
          if (retried < 1 && await shown(again)) { await again.click().catch(() => {}); retried += 1; lastAt = Date.now(); await rest(page, 3000); } else if (waited() > 6_000) throw fault('NOT_STARTED', 'Flow reported a problem twice', { agentText: chatNow.tail });
        } else if (chatNow.refused && !yes) throw fault('FLOW_REJECTED', 'Flow refused this clip', { agentText: chatNow.tail });
        else if (priced && !yes && waited() > 45_000) throw fault('NOT_STARTED', 'asked for approval but showed no button', { agentText: chatNow.tail });
        else if (!yes && !approved && !priced && chatNow.asking && answered < 1 && waited() > 12_000) {
          last = '按你的理解和建议直接生成，不需要再问我，使用默认设置。';
          await send(last); answered += 1; lastAt = Date.now();
        } else if (!yes && !approved && !priced && chatNow.promised && nudged < 2 && waited() > 22_000) {
          last = '请现在直接开始生成，按默认设置，不需要再问我。';
          await send(last); nudged += 1; lastAt = Date.now();
        } else if (!chatNow.started && !approved && waited() > 70_000) throw fault('NOT_STARTED', 'Flow did not start', { agentText: chatNow.tail });
        if (!approved) continue; // no charge approved, so nothing new can appear
        if (round % 3 === 0) { await media.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); await rest(media, 3500); }
        made = (await videos(media)).find((source) => !before.has(source)) ?? null;
      }
      result.generatedAt = new Date().toISOString();
      if (/\/chat\//.test(page.url())) result.chatUrl = page.url();
      // A continued clip shows its picture early; the chat counts until it is done.
      for (let i = 0; i < 60 && /(^|\n)\s*\d{1,3}\s*%\s*(\n|$)/.test(readChat(await bodyOf(page), prompt).tail); i += 1) await rest(page, 3000);
      for (let i = 0; i < 24 && /\d+\s*%/.test(await newest(media).innerText().catch(() => '')); i += 1) await rest(media, 3000);
      await media.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
      await rest(media, 4000);
      result.file = await save(media, folder);
      result.sha256 = createHash('sha256').update(readFileSync(result.file)).digest('hex');
      result.status = 'DONE';
    } catch (error) {
      result.status = 'FAILED';
      result.error = { code: error.code && /^[A-Z_]+$/.test(error.code) ? error.code : 'ERROR', message: String(error.message).split('\n')[0].slice(0, 300) };
      if (error.agentText) result.agentText = error.agentText.slice(0, 1500);
      await explain(page, media, result.error, folder);
    } finally {
      result.seconds = Math.round((Date.now() - from) / 1000);
      writeFileSync(path.join(folder, `${new Date().toISOString().replace(/[:.]/g, '-')}-result.json`), JSON.stringify(result, null, 2));
      await page.close().catch(() => {});
      await media?.close().catch(() => {});
    }
    return result;
  }

  /** Confirms the account before anything is sent. */
  async function verify(folder) {
    const page = await context.newPage();
    try { await enter(page); await check(page); } catch (error) {
      if (folder) await explain(page, null, error, folder).catch(() => {});
      throw error;
    } finally { await page.close().catch(() => {}); }
  }
  return { shoot, verify, close };
}
