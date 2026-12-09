'use strict';
process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT_DIR = __dirname;
const { createI18nEngine } = require('./i18n/i18n-runtime');
const { compareVersions } = require('./meter-core');

function makeMockDom() {
  const mkNode = (nodeType, tagName, opts = {}) => {
    const attrs = new Map(Object.entries(opts.attrs || {}));
    const el = {
      nodeType,
      tagName: tagName ? tagName.toUpperCase() : null,
      id: opts.id || '',
      className: opts.className || '',
      nodeValue: opts.nodeValue ?? '',
      children: [],
      childNodes: [],
      firstChild: null,
      lastChild: null,
      nextSibling: null,
      previousSibling: null,
      parentElement: null,
      parentNode: null,
      isContentEditable: Boolean(opts.isContentEditable),
      style: {},
      get textContent() {
        if (this.nodeType === 3) return this.nodeValue;
        return this.childNodes.map(c => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
      },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      closest(selList) {
        const sels = String(selList || '').split(',').map(s => s.trim()).filter(Boolean);
        let cur = this.nodeType === 1 ? this : this.parentElement;
        while (cur && cur.nodeType === 1) {
          for (const s of sels) {
            if (s.startsWith('#') && cur.id === s.slice(1)) return cur;
            if (s.startsWith('.') && cur.className.split(/\s+/).includes(s.slice(1))) return cur;
            if (/^[a-z]+$/i.test(s) && cur.tagName === s.toUpperCase()) return cur;
            const am = s.match(/^([a-z]+)?\[([^=\]]+)(?:="([^"]*)")?\]$/i);
            if (am) {
              const [, tg, at, vl] = am;
              if ((!tg || cur.tagName === tg.toUpperCase()) && cur.hasAttribute(at)) {
                if (vl === undefined || cur.getAttribute(at) === vl) return cur;
              }
            }
          }
          cur = cur.parentElement;
        }
        return null;
      },
      appendChild(c) {
        c.parentElement = this;
        c.parentNode = this;
        c.previousSibling = this.lastChild;
        if (this.lastChild) this.lastChild.nextSibling = c;
        else this.firstChild = c;
        this.lastChild = c;
        this.childNodes.push(c);
        if (c.nodeType === 1) this.children.push(c);
        return c;
      }
    };
    return el;
  };
  const body = mkNode(1, 'BODY');
  return {
    body,
    el: (tag, opts = {}) => mkNode(1, tag, opts),
    text: val => mkNode(3, null, { nodeValue: val })
  };
}

test('v2.38.0 词典同步完整性与 Swarm 面板词条检查', () => {
  const rootDictRaw = fs.readFileSync(path.join(ROOT_DIR, 'i18n', 'zh-CN.json'), 'utf8');
  const srcDictRaw = fs.readFileSync(path.join(ROOT_DIR, 'src', 'i18n', 'zh-CN.json'), 'utf8');
  assert.equal(rootDictRaw, srcDictRaw);

  const rootRtRaw = fs.readFileSync(path.join(ROOT_DIR, 'i18n', 'i18n-runtime.js'), 'utf8');
  const srcRtRaw = fs.readFileSync(path.join(ROOT_DIR, 'src', 'i18n', 'i18n-runtime.js'), 'utf8');
  assert.equal(rootRtRaw, srcRtRaw);

  const dict = JSON.parse(rootDictRaw);
  assert.ok(compareVersions(dict.meta.upstreamReleaseVersion, '2.38.0') >= 0, 'dictionary version should be >= 2.38.0');

  const engine = createI18nEngine(dict);
  const v238Keys = [
    'Import from Chrome',
    'Sites in Chrome',
    'Select Chrome profile',
    'Banked Resets',
    'Use 1 banked reset?',
    'Gemini API Key',
    'Manage API Key',
    'Computer app access',
    'Computer use: app permissions',
    'Sensitive action confirmation',
    'Take over myself',
    'Deny & Stop',
    'This project is in Restricted Mode',
    'Personal Agents',
    'Team Agents',
    'Hide name and email',
    'Seasonal touches'
  ];
  for (const k of v238Keys) {
    const out = engine.translate(k);
    assert.ok(out && /[\u4e00-\u9fa5]/.test(out), `v2.38.0 key should translate: ${k} -> ${out}`);
  }

  assert.match(engine.translate('No settings match') || '', /设置/);
  assert.match(engine.translate('No settings match "proxy"') || '', /proxy/);

  const swarmKeys = [
    'No swarm in this conversation',
    'Watching for a swarm',
    'From anyone',
    'To anyone',
    'All channels',
    'Expand @all',
    'Even pacing',
    'Real-time gaps',
    'Export GIF',
    'Updates automatically',
    'Export graph replay as an animated GIF'
  ];
  for (const k of swarmKeys) {
    const out = engine.translate(k);
    assert.ok(out && /[\u4e00-\u9fa5]/.test(out), `Swarm key should translate: ${k} -> ${out}`);
  }
});

test('v2.38.0 思考与工具步骤外壳中文化且隔离 planner-response-text 正文与代码块', () => {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'i18n', 'zh-CN.json'), 'utf8'));
  const rtSrc = fs.readFileSync(path.join(ROOT_DIR, 'i18n', 'i18n-runtime.js'), 'utf8');
  const d = makeMockDom();

  const agentResp = d.el('div', { attrs: { 'data-testid': 'agent-response', 'data-quotable': 'true' } });
  const stepList = d.el('div', { attrs: { 'data-step-list': 'true' } });

  const workedBtn = d.el('button', { attrs: { 'data-testid': 'worked-for-collapsible' } });
  const workedSpan = d.el('span');
  const tWorked = d.text('Worked for 1m 14s');
  workedSpan.appendChild(tWorked);
  workedBtn.appendChild(workedSpan);
  stepList.appendChild(workedBtn);
  agentResp.appendChild(stepList);

  const toolGroupBtn = d.el('button', { attrs: { 'data-testid': 'tool-group-collapsible' } });
  const expSpan = d.el('span');
  const tExp = d.text('Exploring 1m 14s');
  expSpan.appendChild(tExp);
  const summarySpan = d.el('span');
  const tSummary = d.text('Explored files, ran command');
  summarySpan.appendChild(tSummary);
  const runningSpan = d.el('span');
  const tRunning = d.text('Running check git config');
  runningSpan.appendChild(tRunning);
  toolGroupBtn.appendChild(expSpan);
  toolGroupBtn.appendChild(summarySpan);
  toolGroupBtn.appendChild(runningSpan);
  agentResp.appendChild(toolGroupBtn);

  const stepWrap = d.el('div');
  const sRan = d.el('span'); const tRan = d.text('Ran'); sRan.appendChild(tRan);
  const sAnalyzed = d.el('span'); const tAnalyzed = d.text('Analyzed'); sAnalyzed.appendChild(tAnalyzed);
  const sCanceled = d.el('span'); const tCanceled = d.text('Canceled'); sCanceled.appendChild(tCanceled);
  const sKilled = d.el('span'); const tKilled = d.text('Killed task'); sKilled.appendChild(tKilled);
  stepWrap.appendChild(sRan);
  stepWrap.appendChild(sAnalyzed);
  stepWrap.appendChild(sCanceled);
  stepWrap.appendChild(sKilled);
  agentResp.appendChild(stepWrap);

  const stepPlan = d.el('div', { attrs: { 'data-testid': 'step-plan' } });
  const planLi = d.el('li', { attrs: { 'data-testid': 'step-plan-item' } });
  const planTitle = d.el('span'); const tPlanTitle = d.text('Migrate repository'); planTitle.appendChild(tPlanTitle);
  const planStatus = d.el('span'); const tPlanStatus = d.text('In progress'); planStatus.appendChild(tPlanStatus);
  planLi.appendChild(planTitle);
  planLi.appendChild(planStatus);
  stepPlan.appendChild(planLi);
  agentResp.appendChild(stepPlan);

  const prose = d.el('div', { attrs: { 'data-testid': 'planner-response-text' } });
  const p = d.el('p'); const tProse = d.text('Worked for 6s and Ran check'); p.appendChild(tProse);
  const code = d.el('code'); const tCode = d.text('Exploring 1m 14s'); code.appendChild(tCode);
  prose.appendChild(p);
  prose.appendChild(code);
  agentResp.appendChild(prose);

  d.body.appendChild(agentResp);

  const sandbox = {
    window: {
      __AGY_I18N_CONFIG__: { enabled: true, language: 'zh-CN', brandTitle: 'english' },
      __AGY_I18N_DATA__: dict
    },
    document: { documentElement: d.body, body: d.body, readyState: 'complete' },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1
  };
  sandbox.window.document = sandbox.document;
  vm.runInNewContext(rtSrc, sandbox);
  sandbox.window.__AGY_RUN_FULL_SCAN__();

  assert.equal(tWorked.nodeValue, '已耗时 1 分钟 14 秒');
  assert.equal(tExp.nodeValue, '正在探索 1 分钟 14 秒');
  assert.equal(tSummary.nodeValue, '已浏览文件并运行命令');
  assert.equal(tRunning.nodeValue, '正在运行 check git config');
  assert.equal(tRan.nodeValue, '已运行');
  assert.equal(tAnalyzed.nodeValue, '已分析');
  assert.equal(tCanceled.nodeValue, '已取消');
  assert.equal(tKilled.nodeValue, '已终止任务');
  assert.equal(tPlanTitle.nodeValue, 'Migrate repository');
  assert.equal(tPlanStatus.nodeValue, '进行中');
  assert.equal(tProse.nodeValue, 'Worked for 6s and Ran check');
  assert.equal(tCode.nodeValue, 'Exploring 1m 14s');
});
