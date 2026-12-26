import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { flowTabs, pricesIn, readChat, turnstile } from '../worker/flow/flow-tabs.mjs';

const chromium = (() => {
  for (const root of [import.meta.url, '/opt/npm-tools/package.json']) { try { return createRequire(root)('playwright').chromium; } catch { /* next */ } }
  return null;
})();

test('prices and outcomes are read in Chinese and in English', () => {
  assert.deepEqual(pricesIn('这次会消耗 24 个点数，开始吗'), [24]);
  assert.equal(readChat('x\nMy prompt here is long\n我将使用默认视频模型 Omni 1.2 Flash 为您生成 1 段视频。', 'My prompt here is long').promised, true);
  assert.deepEqual(pricesIn('Generating this will use 24 credits. OK?'), [24]);
  assert.equal(readChat('My prompt here is long\nAudio generation failed', 'My prompt here is long').failed, true);
  // Older messages above ours must not decide the outcome of this clip.
  assert.equal(readChat('音频生成失败\nMy prompt here is long\nYour video has started', 'My prompt here is long').failed, false);
  assert.equal(readChat('x\nMy prompt here is long\nYour video has started', 'My prompt here is long').started, true);
});
test('the turnstile runs one at a time and survives a failure', async () => {
  const turn = turnstile();
  const seen = [];
  const slow = turn(async () => { await new Promise((r) => setTimeout(r, 20)); seen.push(1); throw new Error('x'); });
  const next = turn(async () => { seen.push(2); return 'ok'; });
  await assert.rejects(slow);
  assert.equal(await next, 'ok');
  assert.deepEqual(seen, [1, 2]);
});

// A small stand-in for the Flow site: same page parts, words and order of steps.
const words = {
  zh: { create: '新建项目', box: '您希望创作什么？', price: (n) => `这次会消耗 ${n} 个点数，开始生成吗？`, approve: '批准', started: '已开始生成视频', more: '更多选项', save: '下载', account: 'Google 账号：X (' },
  en: { create: 'New project', box: 'What do you want to create?', price: (n) => `This will use ${n} credits. Start generating?`, approve: 'Approve', started: 'Your video has started', more: 'More options', save: 'Download', account: 'Google Account: X (' },
};
async function fakeFlow(t, { language = 'en', price = 5, email = 'owner@gmail.com', quiet = false, fails = false, member = true, late = false, flicker = false, menu = true, upload = 'yes' } = {}) {
  let entered = false;
  const browser = await chromium.launch(existsSync('/opt/pw-browsers/chromium') ? { executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome' } : {});
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  const w = words[language];
  const projects = {};
  const stats = { active: 0, most: 0, approvals: 0 };
  await context.route('https://flow.google.com/**', async (route) => {
    const url = new URL(route.request().url());
    const html = (body) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset=utf-8><button aria-label="${w.account}${email})">X</button>${body}` });
    const [, kind, id, part, chat] = url.pathname.split('/');
    if (url.pathname === '/enter') { entered = Boolean(member); return route.fulfill({ json: {} }); }
    if (url.pathname === '/new') { const name = `p${Object.keys(projects).length + 1}`; projects[name] = { videos: [{ src: `/thumb/${name}-old`, name: `${name}-old` }], chats: {} }; return route.fulfill({ json: { name } }); }
    if (url.pathname === '/send') { const { project, text } = route.request().postDataJSON(); const key = `c${Object.keys(projects[project].chats).length + 1}`; projects[project].chats[key] = { text, state: 'asked' }; return route.fulfill({ json: { key } }); }
    if (url.pathname === '/approve') {
      const { project, key } = route.request().postDataJSON();
      const mine = projects[project].chats[key];
      if (mine.state !== 'asked') return route.fulfill({ json: {} });
      mine.state = fails || flicker ? 'failed' : 'started'; stats.approvals += 1; stats.active += 1; stats.most = Math.max(stats.most, stats.active);
      setTimeout(() => { stats.active -= 1; mine.state = fails ? 'failed' : 'started'; if (!fails) projects[project].videos.unshift({ src: `/thumb/${mine.text.slice(0, 7)}`, name: mine.text }); }, 1500);
      return route.fulfill({ json: {} });
    }
    if (kind === 'project' && part === 'chat') {
      const mine = projects[id].chats[chat];
      const state = mine ? { asked: quiet ? `<p>Ready?</p><button onclick="yes()">${w.approve}</button>` : late ? `<p>${w.price(price)}</p><div id=slow></div>` : `<p>${w.price(price)}</p><button onclick="yes()">${w.approve}</button>`, started: `<p>${w.price(price)}</p><p>${w.started}</p>`, failed: '<p>Audio generation failed</p>' }[mine.state] : '';
      return html(`<div id=log>${mine ? `<p>${mine.text}</p>${state}` : ''}</div>${upload === 'no' ? '' : `<button aria-label="Add ingredients to the prompt box" onclick="pick.click()">add</button><input type=file id=pick hidden onchange="const cover=Object.assign(document.createElement('div'),{id:'panel',style:'position:fixed;inset:0;background:#222',innerHTML:'<button>'+this.files[0].name+' Image</button><button id=into>Add to prompt</button>'});document.body.append(cover);into.onclick=()=>cover.remove();if('${upload}'==='rights')document.body.append(Object.assign(document.createElement('div'),{style:'position:relative;z-index:9',innerHTML:'Do you have the necessary rights to this picture?<button onclick=this.parentNode.remove()>I agree</button>'}))">`}<div role=textbox contenteditable=true aria-label="${w.box}" id=box style="min-height:20px"></div><script>
        const post = (to, body) => fetch(to, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
        box.onkeydown = async (e) => { if (e.key !== 'Enter') return; e.preventDefault(); const { key } = await post('/send', { project: '${id}', text: box.innerText }); location.href = '/project/${id}/chat/' + key; };
        if (window.slow) setTimeout(() => { slow.innerHTML = '<div><i>check</i><div onclick="yes()">${w.approve}</div></div><div>Always approve in project</div>'; }, 1500);
        const yes = async () => { await post('/approve', { project: '${id}', key: '${chat}' }); location.reload(); };
      </script>`);
    }
    if (kind === 'project') return html(projects[id].videos.map((video) => `<flow-grid-tile-container style="display:block"><flow-video-tile><img src="${video.src}" width=50 height=50></flow-video-tile>${menu ? '' : `<video src="/clip/${encodeURIComponent(video.name)}"></video>`}<button ${menu ? '' : 'hidden'} aria-label="${w.more}" onclick="this.after(this.nextElementSibling.content.cloneNode(true))">⋮</button><template><div><div role=menuitem>download ${w.save}</div><div role=menuitem onclick="const a=document.createElement('a');a.download='clip.mp4';a.href=window.URL.createObjectURL(new Blob(['${video.name}']));a.click()">720p</div></div></template></flow-grid-tile-container>`).join(''));
    if (kind === 'clip') return route.fulfill({ contentType: 'video/mp4', body: `\0\0\0\x18ftyp${decodeURIComponent(id)}` });
    if (kind === 'thumb') return route.fulfill({ status: 404, body: '' });
    if (url.pathname === '/' && !entered) return html(`<h1>Google Flow</h1><a onclick="fetch('/enter').then(()=>location.reload())">${language === 'zh' ? '使用 Google Flow 创建' : 'Create with Google Flow'}</a>`);
    return html(`<button>Projects</button><button onclick="fetch('/new').then(r=>r.json()).then(r=>location.href='/project/'+r.name)">${w.create}</button>`);
  });
  const folder = () => mkdtempSync(path.join(os.tmpdir(), 'tab-'));
  return { stats, projects, folder, flow: flowTabs({ context, email: 'owner@gmail.com', pace: 0.05 }) };
}
const only = { skip: !chromium && 'no browser here', timeout: 90_000 };

for (const language of ['en', 'zh']) {
  test(`three clips are filmed at once and none is mixed up (${language})`, only, async (t) => {
    const { flow, folder, stats } = await fakeFlow(t, { language });
    await flow.verify();
    const made = await Promise.all(['clip-one of the day', 'clip-two of the day', 'clip-six of the day'].map((prompt) => flow.shoot(prompt, folder(), { maxPoints: 5 })));
    assert.deepEqual(made.map((one) => one.error), [undefined, undefined, undefined]);
    assert.deepEqual(made.map((one) => readFileSync(one.file, 'utf8')), ['clip-one of the day', 'clip-two of the day', 'clip-six of the day']);
    assert.ok(stats.most >= 2, `only ${stats.most} at once`);
    assert.equal(new Set(made.map((one) => one.projectUrl)).size, 3);
    assert.deepEqual(made[0].approvals.map((one) => one.points), [5]);
    // The same project and conversation can go on afterwards.
    const more = await flow.shoot('clip-ten continues', folder(), { maxPoints: 5, chat: made[0].chatUrl });
    assert.equal(more.status, 'DONE', JSON.stringify(more.error));
    assert.equal(readFileSync(more.file, 'utf8'), 'clip-ten continues');
  });
}
test('too dear, no price, a failed clip and a wrong account all stop without paying twice', only, async (t) => {
  const dear = await fakeFlow(t, { price: 24 });
  const one = await dear.flow.shoot('clip-one of the day', dear.folder(), { maxPoints: 5 });
  assert.equal(one.error.code, 'OVER_BUDGET');
  assert.equal(dear.stats.approvals, 0);
  const silent = await fakeFlow(t, { quiet: true });
  const at = silent.folder();
  const two = await silent.flow.shoot('clip-one of the day', at, { maxPoints: 5 });
  assert.equal(two.error.code, 'NO_PRICE');
  assert.equal(silent.stats.approvals, 0);
  const why = readFileSync(path.join(at, 'why.txt'), 'utf8');
  assert.match(why, /Approve/);
  assert.doesNotMatch(why, /@gmail/);
  const bad = await fakeFlow(t, { fails: true });
  assert.equal((await bad.flow.shoot('clip-one of the day', bad.folder(), { maxPoints: 5 })).error.code, 'GEN_FAILED');
  assert.equal(bad.stats.approvals, 1);
  const outside = await fakeFlow(t, { member: false });
  await assert.rejects(outside.flow.verify(), { code: 'NOT_LOGGED_IN' });
  const other = await fakeFlow(t, { email: 'someone@gmail.com' });
  await assert.rejects(other.flow.verify(), { code: 'WRONG_ACCOUNT' });
});
test('an approve button that comes late and is not a real button is still found, without a second message', only, async (t) => {
  const { flow, folder, stats, projects } = await fakeFlow(t, { late: true });
  const made = await flow.shoot('clip-one of the day', folder(), { maxPoints: 5 });
  assert.equal(made.status, 'DONE', JSON.stringify(made.error));
  assert.equal(stats.approvals, 1);
  assert.equal(Object.keys(Object.values(projects)[0].chats).length, 1);
});
test('a clip that says "Failed" for a moment and then arrives is not ordered twice', only, async (t) => {
  const { flow, folder, stats } = await fakeFlow(t, { flicker: true });
  const made = await flow.shoot('clip-one of the day', folder(), { maxPoints: 5 });
  assert.equal(made.status, 'DONE', JSON.stringify(made.error));
  assert.equal(stats.approvals, 1);
});
test('a clip whose download menu does not open is read from the player', only, async (t) => {
  const { flow, folder, stats } = await fakeFlow(t, { menu: false });
  const at = folder();
  const made = await flow.shoot('clip-one of the day', at, { maxPoints: 5 });
  assert.equal(stats.approvals, 1);
  assert.ok(!existsSync(path.join(at, 'why-download.txt')), 'the first try is enough');
  assert.equal(made.status, 'DONE', JSON.stringify(made.error));
  assert.match(readFileSync(made.file, 'latin1'), /ftypclip-one of the day/);
});
test('a picture is handed to Flow; a page without a place for it, or one asking about rights, is reported', only, async (t) => {
  const picture = path.join(mkdtempSync(path.join(os.tmpdir(), 'pic-')), 'host.jpg');
  writeFileSync(picture, 'picture');
  const { flow, folder, stats } = await fakeFlow(t);
  const made = await flow.shoot('clip-one of the day', folder(), { maxPoints: 5, images: [picture] });
  assert.equal(made.status, 'DONE', JSON.stringify(made.error));
  assert.equal(stats.approvals, 1);
  for (const [upload, code] of [['no', 'NO_UPLOAD'], ['rights', 'NEEDS_OWNER']]) {
    const other = await fakeFlow(t, { upload });
    assert.equal((await other.flow.shoot('clip-one of the day', other.folder(), { maxPoints: 5, images: [picture] })).error.code, code);
    assert.equal(other.stats.approvals, 0, 'nothing is paid');
  }
  // Only the owner's earlier yes lets the program press it.
  const agreed = await fakeFlow(t, { upload: 'rights' });
  assert.equal((await agreed.flow.shoot('clip-one of the day', agreed.folder(), { maxPoints: 5, images: [picture], agreed: true })).status, 'DONE');
});
