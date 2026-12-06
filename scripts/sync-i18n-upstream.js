'use strict';

/**
 * 上游 Antigravity-Chinese-Localization 词典同步工具
 * 仅增量合入上游新增词条与 Swarm 面板译文，保留本地 ContextMeter 既有覆盖词条。
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const vm = require('vm');

const ROOT_DIR = path.resolve(__dirname, '..');
const UPSTREAM_OWNER = 'antigravity-cn-community';
const UPSTREAM_REPO = 'Antigravity-Chinese-Localization';
const ROOT_DICT_PATH = path.join(ROOT_DIR, 'i18n', 'zh-CN.json');
const SRC_DICT_PATH = path.join(ROOT_DIR, 'src', 'i18n', 'zh-CN.json');

const SWARM_EXTRA_EXACT = {
  "Looking for this conversation's swarm…": '正在查找当前对话的集群……',
  'No swarm in this conversation': '当前对话中暂无集群',
  'Watching for a swarm': '正在等待集群启动',
  Board: '留言板',
  Hive: '蜂巢视图',
  Follow: '跟随',
  'From anyone': '任意发送者',
  'To anyone': '任意接收者',
  'All channels': '全部频道',
  'Expand @all': '展开 @all',
  'Even pacing': '匀速回放',
  'Real-time gaps': '真实间隔',
  'Export GIF': '导出 GIF',
  'overview · from the narrator’s notes': '概览 · 来自旁白记录',
  'Narrator’s page': '旁白页面',
  'Want this view different? Tell the coordinator.': '希望调整此视图？请告诉协调者。',
  '@mention, width = count': '@提及，线宽 = 次数',
  'via @all': '通过 @all',
  'posted with no mention': '无提及发帖',
  '@all posts, drawn by Expand @all': '@all 帖子，由“展开 @all”绘制',
  'Right-click image to save, or open in a new tab.': '右键图片保存，或在新标签页中打开。',
  'Updates automatically': '自动更新',
  'Swarm views': '集群视图',
  'System alerts': '系统告警',
  'Search posts': '搜索帖子',
  Channels: '频道',
  'Show posts by one member': '按单个成员筛选发帖',
  'Filter by poster': '按发帖者筛选',
  'Show posts that call on one member': '筛选提及某成员的帖子',
  'Filter by recipient': '按接收者筛选',
  'Show posts in one channel': '显示指定频道的帖子',
  'Filter by channel': '按频道筛选',
  'Keep the newest post in view': '始终保持最新帖子可见',
  "Show or hide each member's posts": '显示或隐藏各成员帖子',
  Replay: '回放',
  'Jump to start': '跳到开头',
  'Previous post (←)': '上一条帖子 (←)',
  'Previous post': '上一条帖子',
  'Play / pause replay (space)': '播放 / 暂停回放 (空格)',
  'Play replay': '播放回放',
  'Next post (→)': '下一条帖子 (→)',
  'Next post': '下一条帖子',
  'Scrub through board posts': '拖动浏览留言板帖子',
  'Replay position': '回放位置',
  'Show everything and follow live': '显示全部并实时跟随',
  'Graph view': '关系图视图',
  'Threads as cells, with each worker where it works': '线程呈蜂巢单元排列，各工作节点位于其作业区',
  'Who @mentions whom': '谁 @提及 了谁',
  'Hide killed and inactive members from the graph': '在关系图中隐藏已终止和非活跃成员',
  'Draw @all as an edge to every member': '将 @all 绘制为指向所有成员的连线',
  'Replay pacing': '回放节奏',
  'Replay speed': '回放速度',
  'Export graph replay as an animated GIF': '将关系图回放导出为动态 GIF',
  Ran: '已运行',
  Canceled: '已取消',
  'Killed task': '已终止任务',
  'Not started': '未开始',
  'In progress': '进行中',
  Done: '已完成'
};

function normalizeTag(tag) {
  const raw = String(tag || '').trim();
  if (!raw) return '';
  return raw.startsWith('v') ? raw : `v${raw}`;
}

function stripLeadingV(tag) {
  return String(tag || '').trim().replace(/^v/i, '');
}

function httpsGetText(url, headers = {}, timeoutMs = 15000, redirectsLeft = 4) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'antigravity-context-viewer',
          Accept: 'application/vnd.github+json',
          ...headers
        },
        timeout: timeoutMs
      },
      res => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          httpsGetText(nextUrl, headers, timeoutMs, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (status < 200 || status >= 300) {
            reject(new Error(`HTTP ${status} requesting ${url}: ${body.slice(0, 200)}`));
            return;
          }
          resolve(body);
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error(`Request timeout (${timeoutMs}ms): ${url}`)));
    req.on('error', reject);
  });
}

async function fetchLatestUpstreamRelease(options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 12000;
  const apiUrl = `https://api.github.com/repos/${UPSTREAM_OWNER}/${UPSTREAM_REPO}/releases/latest`;
  const raw = await httpsGetText(apiUrl, {}, timeoutMs);
  const data = JSON.parse(raw);
  const tagName = normalizeTag(data.tag_name || data.name || '');
  if (!tagName) {
    throw new Error('Upstream latest release response missing tag_name');
  }
  return {
    tag: tagName,
    version: stripLeadingV(tagName),
    publishedAt: data.published_at || null,
    htmlUrl: data.html_url || null
  };
}

function parseUpstreamDictionarySource(sourceCode) {
  const sandbox = {
    module: { exports: {} },
    exports: {}
  };
  vm.createContext(sandbox);
  vm.runInContext(String(sourceCode || ''), sandbox, {
    filename: 'upstream-dictionary.js',
    timeout: 5000
  });
  const exported = sandbox.module.exports || {};
  const dictionary = exported.dictionary && typeof exported.dictionary === 'object' ? exported.dictionary : {};
  const coreWords = exported.coreWords && typeof exported.coreWords === 'object' ? exported.coreWords : {};
  const patterns = Array.isArray(exported.patterns) ? exported.patterns : [];
  const selfHealMap = exported.selfHealMap && typeof exported.selfHealMap === 'object' ? exported.selfHealMap : {};
  if (Object.keys(dictionary).length === 0) {
    throw new Error('Parsed upstream dictionary is empty');
  }
  return { dictionary, coreWords, patterns, selfHealMap };
}

function normalizePatternKey(item) {
  if (!item || typeof item !== 'object') return null;
  const src = typeof item.pattern === 'string'
    ? item.pattern
    : (typeof item.source === 'string' ? item.source : (item.regex instanceof RegExp ? item.regex.source : ''));
  const flags = typeof item.flags === 'string'
    ? item.flags
    : (item.regex instanceof RegExp ? item.regex.flags : '');
  if (!src) return null;
  return `${src}\u0000${flags}`;
}

function sortObjectKeys(obj) {
  const out = {};
  for (const key of Object.keys(obj).sort()) {
    out[key] = obj[key];
  }
  return out;
}

function mergeDictionaries(localDict, upstreamParsed, targetVersion, dictSha256) {
  const baseExact = localDict && typeof localDict.exact === 'object' ? { ...localDict.exact } : {};
  const baseCoreWords = localDict && typeof localDict.coreWords === 'object' ? { ...localDict.coreWords } : {};
  const baseSelfHealMap = localDict && typeof localDict.selfHealMap === 'object' ? { ...localDict.selfHealMap } : {};
  const basePatterns = Array.isArray(localDict && localDict.patterns) ? localDict.patterns.slice() : [];

  let addedUpstreamExact = 0;
  let preservedOverrides = 0;
  for (const [k, v] of Object.entries(upstreamParsed.dictionary || {})) {
    if (typeof v !== 'string' || !v) continue;
    if (!Object.prototype.hasOwnProperty.call(baseExact, k)) {
      baseExact[k] = v;
      addedUpstreamExact++;
    } else if (baseExact[k] !== v) {
      preservedOverrides++;
    }
  }

  let addedSwarmExtra = 0;
  for (const [k, v] of Object.entries(SWARM_EXTRA_EXACT)) {
    if (!Object.prototype.hasOwnProperty.call(baseExact, k)) {
      baseExact[k] = v;
      addedSwarmExtra++;
    }
  }

  let addedCoreWords = 0;
  for (const [k, v] of Object.entries(upstreamParsed.coreWords || {})) {
    if (typeof v === 'string' && v && !Object.prototype.hasOwnProperty.call(baseCoreWords, k)) {
      baseCoreWords[k] = v;
      addedCoreWords++;
    }
  }

  let addedSelfHeal = 0;
  for (const [k, v] of Object.entries(upstreamParsed.selfHealMap || {})) {
    if (typeof v === 'string' && v && !Object.prototype.hasOwnProperty.call(baseSelfHealMap, k)) {
      baseSelfHealMap[k] = v;
      addedSelfHeal++;
    }
  }

  const seenPatterns = new Set();
  for (const p of basePatterns) {
    const sig = normalizePatternKey(p);
    if (sig) seenPatterns.add(sig);
  }
  let addedPatterns = 0;
  for (const p of upstreamParsed.patterns || []) {
    const sig = normalizePatternKey(p);
    if (!sig || seenPatterns.has(sig)) continue;
    seenPatterns.add(sig);
    basePatterns.push(p);
    addedPatterns++;
  }

  const nextMeta = {
    ...(localDict && localDict.meta ? localDict.meta : {}),
    sourceProject: 'Antigravity-Chinese-Localization',
    upstreamUrl: `https://github.com/${UPSTREAM_OWNER}/${UPSTREAM_REPO}`,
    upstreamReleaseVersion: stripLeadingV(targetVersion),
    license: 'MIT',
    adoptedSourceFiles: {
      ...((localDict && localDict.meta && localDict.meta.adoptedSourceFiles) || {}),
      'src/dictionary.js': dictSha256
    }
  };

  const merged = {
    meta: nextMeta,
    exact: sortObjectKeys(baseExact),
    patterns: basePatterns,
    coreWords: sortObjectKeys(baseCoreWords),
    selfHealMap: sortObjectKeys(baseSelfHealMap)
  };

  return {
    merged,
    stats: {
      addedUpstreamExact,
      preservedOverrides,
      addedSwarmExtra,
      addedCoreWords,
      addedSelfHeal,
      addedPatterns,
      totalExact: Object.keys(merged.exact).length,
      totalPatterns: merged.patterns.length,
      totalCoreWords: Object.keys(merged.coreWords).length,
      totalSelfHealMap: Object.keys(merged.selfHealMap).length
    }
  };
}

function readLocalDictionary(dictPath = ROOT_DICT_PATH) {
  return JSON.parse(fs.readFileSync(dictPath, 'utf8'));
}

async function syncUpstreamDictionary(options = {}) {
  const rootDictPath = options.rootDictPath || ROOT_DICT_PATH;
  const srcDictPath = options.srcDictPath || SRC_DICT_PATH;
  const localDict = readLocalDictionary(rootDictPath);
  const currentVersion = String(localDict?.meta?.upstreamReleaseVersion || '').trim();

  let targetTag = normalizeTag(options.tag || '');
  let releaseMeta = null;
  if (!targetTag) {
    releaseMeta = await fetchLatestUpstreamRelease(options);
    targetTag = releaseMeta.tag;
  }
  const targetVersion = stripLeadingV(targetTag);

  if (options.checkOnly) {
    return {
      ok: true,
      checkOnly: true,
      currentVersion,
      targetVersion,
      targetTag,
      updateAvailable: currentVersion !== targetVersion,
      releaseMeta
    };
  }

  if (!options.force && currentVersion === targetVersion) {
    return {
      ok: true,
      skipped: true,
      reason: 'already_up_to_date',
      currentVersion,
      targetVersion,
      targetTag
    };
  }

  const rawUrl = `https://raw.githubusercontent.com/${UPSTREAM_OWNER}/${UPSTREAM_REPO}/${encodeURIComponent(targetTag)}/src/dictionary.js`;
  const sourceCode = options.dictionarySource || (await httpsGetText(rawUrl, { Accept: 'text/plain' }, options.timeoutMs || 15000));
  const dictSha256 = crypto.createHash('sha256').update(sourceCode, 'utf8').digest('hex');
  const parsed = parseUpstreamDictionarySource(sourceCode);
  const { merged, stats } = mergeDictionaries(localDict, parsed, targetVersion, dictSha256);

  const serialized = JSON.stringify(merged) + '\n';
  fs.mkdirSync(path.dirname(rootDictPath), { recursive: true });
  fs.writeFileSync(rootDictPath, serialized, 'utf8');
  if (srcDictPath) {
    fs.mkdirSync(path.dirname(srcDictPath), { recursive: true });
    fs.writeFileSync(srcDictPath, serialized, 'utf8');
  }

  return {
    ok: true,
    skipped: false,
    previousVersion: currentVersion,
    targetVersion,
    targetTag,
    stats
  };
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  let tag = '';
  let checkOnly = false;
  let force = false;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--tag' && args[i + 1]) {
      tag = args[++i];
    } else if (a === '--check-only') {
      checkOnly = true;
    } else if (a === '--force') {
      force = true;
    } else if (a === '--json') {
      json = true;
    }
  }
  return { tag, checkOnly, force, json };
}

if (require.main === module) {
  const opts = parseCliArgs(process.argv);
  syncUpstreamDictionary(opts)
    .then(result => {
      if (opts.json || opts.checkOnly) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.skipped) {
        console.log(`上游词典已是最新版本 v${result.targetVersion}，无需重复同步。`);
      } else {
        const s = result.stats;
        console.log(
          `已同步上游词典 v${result.previousVersion || '未知'} -> v${result.targetVersion}: ` +
          `新增上游词条 ${s.addedUpstreamExact} 条，保留本地覆盖 ${s.preservedOverrides} 条，` +
          `补充 Swarm/步骤词条 ${s.addedSwarmExtra} 条，词典总计 ${s.totalExact} 条。`
        );
      }
    })
    .catch(err => {
      console.error(`同步上游词典失败: ${err && err.message ? err.message : err}`);
      process.exit(1);
    });
}

module.exports = {
  SWARM_EXTRA_EXACT,
  fetchLatestUpstreamRelease,
  parseUpstreamDictionarySource,
  mergeDictionaries,
  syncUpstreamDictionary
};
