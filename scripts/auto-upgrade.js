'use strict';
process.noAsar = true;

/**
 * Antigravity 版本匹配检查与汉化自动升级闭环脚本 (scripts/auto-upgrade.js)
 * 支持：
 *   - --check / status: 比对本机 Antigravity 版本、本地词典版本、上游汉化 Release 与插件 Release
 *   - --apply / run:    匹配版本后自动同步词典、执行校验并热刷新本机守护与运行时注入
 *   - schedule:enable / schedule:disable / schedule:status: 管理 macOS LaunchAgent 或 Windows 计划任务
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const { getStateDir, resolveAsarTarget } = require('../asar-engine');
const { inspectHostRecoveryState } = require('../host-recovery');
const { compareVersions, parseSemver } = require('../meter-core');
const { findStandaloneNodePath, isElectronExecutable } = require('../autostart');
const { syncUpstreamDictionary } = require('./sync-i18n-upstream');

const MAC_LABEL = 'com.antigravity.context-meter.auto-upgrade';
const WIN_TASK_NAME = 'AntigravityContextMeterAutoUpgrade';
const PLUGIN_UPSTREAM_OWNER = 'elviscjn-cjn';
const PLUGIN_UPSTREAM_REPO = 'antigravity-context-viewer';

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeVbs(value) {
  return String(value ?? '').replace(/"/g, '""');
}

function fetchJson(url, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'antigravity-context-viewer',
          Accept: 'application/vnd.github+json'
        },
        timeout: timeoutMs
      },
      res => {
        const status = res.statusCode || 0;
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (status < 200 || status >= 300) {
            reject(new Error(`HTTP ${status}: ${text.slice(0, 160)}`));
            return;
          }
          try {
            resolve(JSON.parse(text));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error(`Timeout (${timeoutMs}ms)`)));
    req.on('error', reject);
  });
}

function readLocalPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    return String(pkg.version || '').trim() || null;
  } catch {
    return null;
  }
}

function readLocalDictVersion() {
  try {
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'i18n', 'zh-CN.json'), 'utf8'));
    return String(dict?.meta?.upstreamReleaseVersion || '').trim() || null;
  } catch {
    return null;
  }
}

function isUpstreamDictCompatibleWithHost(upstreamVersion, hostVersion) {
  if (!upstreamVersion) return false;
  if (!hostVersion) return true;
  try {
    if (compareVersions(upstreamVersion, hostVersion) <= 0) return true;
    const up = parseSemver(upstreamVersion);
    const hv = parseSemver(hostVersion);
    if (up && hv && up.major === hv.major && up.minor === hv.minor) return true;
    return false;
  } catch {
    return false;
  }
}

async function inspectUpgradeState(options = {}) {
  const stateDir = options.stateDir ? path.resolve(String(options.stateDir)) : getStateDir();
  const targetRes = resolveAsarTarget(options.asarPath || null, { stateDir });
  const hostRecovery = inspectHostRecoveryState({
    stateDir,
    asarPath: targetRes?.asarPath || undefined
  });

  const hostVersion = hostRecovery?.hostVersion || hostRecovery?.hostDiskVersion || null;
  const localDictVersion = readLocalDictVersion();
  const localPluginVersion = readLocalPackageVersion();

  let upstreamDict = null;
  let upstreamDictError = null;
  try {
    const res = await syncUpstreamDictionary({ checkOnly: true, timeoutMs: options.timeoutMs || 10000 });
    upstreamDict = {
      tag: res.targetTag,
      version: res.targetVersion,
      publishedAt: res.releaseMeta?.publishedAt || null,
      htmlUrl: res.releaseMeta?.htmlUrl || null
    };
  } catch (err) {
    upstreamDictError = err?.message || String(err);
  }

  let upstreamPlugin = null;
  let upstreamPluginError = null;
  try {
    const rel = await fetchJson(
      `https://api.github.com/repos/${PLUGIN_UPSTREAM_OWNER}/${PLUGIN_UPSTREAM_REPO}/releases/latest`,
      options.timeoutMs || 10000
    );
    const tag = String(rel.tag_name || '').trim();
    upstreamPlugin = {
      tag,
      version: tag.replace(/^v/i, ''),
      publishedAt: rel.published_at || null,
      htmlUrl: rel.html_url || null
    };
  } catch (err) {
    upstreamPluginError = err?.message || String(err);
  }

  let dictUpdateAvailable = false;
  if (upstreamDict?.version && localDictVersion) {
    try {
      dictUpdateAvailable = compareVersions(upstreamDict.version, localDictVersion) > 0;
    } catch {
      dictUpdateAvailable = upstreamDict.version !== localDictVersion;
    }
  } else if (upstreamDict?.version && !localDictVersion) {
    dictUpdateAvailable = true;
  }

  const dictMatchesHost = upstreamDict?.version
    ? isUpstreamDictCompatibleWithHost(upstreamDict.version, hostVersion)
    : false;
  const needsDictSync = Boolean(dictUpdateAvailable && dictMatchesHost);

  let pluginUpdateAvailable = false;
  if (upstreamPlugin?.version && localPluginVersion) {
    try {
      pluginUpdateAvailable = compareVersions(upstreamPlugin.version, localPluginVersion) > 0;
    } catch {
      pluginUpdateAvailable = false;
    }
  }

  let hostAheadOfDict = false;
  if (hostVersion && localDictVersion) {
    try {
      hostAheadOfDict = compareVersions(hostVersion, localDictVersion) > 0;
    } catch {}
  }

  return {
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    stateDir,
    asarPath: targetRes?.asarPath || null,
    hostVersion,
    hostRecoveryState: hostRecovery?.state || 'unknown',
    hostNeedsRecovery: Boolean(hostRecovery?.needsRecovery),
    localDictVersion,
    localPluginVersion,
    upstreamDict,
    upstreamDictError,
    upstreamPlugin,
    upstreamPluginError,
    dictUpdateAvailable,
    dictMatchesHost,
    needsDictSync,
    hostAheadOfDict,
    pluginUpdateAvailable
  };
}

function buildNodeChildEnv() {
  const env = { ...process.env };
  if (isElectronExecutable(process.execPath)) {
    env.ELECTRON_RUN_AS_NODE = '1';
  }
  return env;
}

function runRepoNode(args, options = {}) {
  const nodeExe = resolveExecutionNode();
  const env = { ...process.env };
  if (isElectronExecutable(nodeExe)) {
    env.ELECTRON_RUN_AS_NODE = '1';
  }
  return execFileSync(nodeExe, args, {
    cwd: ROOT_DIR,
    env,
    encoding: 'utf8',
    stdio: options.capture ? 'pipe' : 'inherit',
    windowsHide: true
  });
}

function resolveExecutionNode() {
  const found = findStandaloneNodePath({ platform: process.platform });
  if (found) return found;
  return process.execPath;
}

function appendUpgradeLog(stateDir, entry) {
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    const logPath = path.join(stateDir, 'auto-upgrade.log');
    fs.appendFileSync(logPath, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', 'utf8');
  } catch {}
}

async function applyUpgrade(options = {}) {
  const state = await inspectUpgradeState(options);
  const actions = [];

  if (state.needsDictSync || options.force) {
    const targetTag = options.tag || state.upstreamDict?.tag;
    if (!targetTag) {
      throw new Error(state.upstreamDictError || '无法获取上游词典版本号');
    }
    const rootDictPath = path.join(ROOT_DIR, 'i18n', 'zh-CN.json');
    const srcDictPath = path.join(ROOT_DIR, 'src', 'i18n', 'zh-CN.json');
    const rootBackup = fs.existsSync(rootDictPath) ? fs.readFileSync(rootDictPath, 'utf8') : null;
    const srcBackup = fs.existsSync(srcDictPath) ? fs.readFileSync(srcDictPath, 'utf8') : null;

    try {
      const syncRes = await syncUpstreamDictionary({
        tag: targetTag,
        force: Boolean(options.force)
      });
      actions.push({ step: 'sync_dict', result: syncRes });

      runRepoNode(['--test', 'meter-i18n-upstream.test.js', 'meter-v238-i18n-thinking.test.js'], { capture: true });
      actions.push({ step: 'verify_tests', ok: true });
    } catch (err) {
      if (rootBackup !== null) fs.writeFileSync(rootDictPath, rootBackup, 'utf8');
      if (srcBackup !== null) fs.writeFileSync(srcDictPath, srcBackup, 'utf8');
      appendUpgradeLog(state.stateDir, { event: 'upgrade_failed_reverted', error: err?.message || String(err) });
      throw err;
    }

    if (process.platform === 'darwin') {
      runRepoNode(['cli.js', 'guard:enable', '--live-only']);
      try {
        runRepoNode(['cli.js', 'chinese:enable', '--live']);
      } catch {}
      actions.push({ step: 'refresh_macos_live', ok: true });
    } else if (process.platform === 'win32') {
      runRepoNode(['cli.js', 'chinese:enable']);
      runRepoNode(['cli.js', 'guard:enable']);
      try {
        runRepoNode(['cli.js', 'install']);
        actions.push({ step: 'refresh_windows_disk', ok: true });
      } catch (err) {
        actions.push({ step: 'refresh_windows_disk_deferred', reason: err?.message || 'host_running_or_locked' });
      }
    }
  } else if (process.platform === 'win32' && state.hostNeedsRecovery) {
    try {
      runRepoNode(['cli.js', 'install']);
      actions.push({ step: 'recover_windows_host', ok: true });
    } catch (err) {
      actions.push({ step: 'recover_windows_host_deferred', reason: err?.message || 'host_running_or_locked' });
    }
  }

  const outcome = {
    ok: true,
    state,
    actions
  };
  appendUpgradeLog(state.stateDir, {
    event: actions.length > 0 ? 'upgrade_applied' : 'upgrade_checked_noop',
    hostVersion: state.hostVersion,
    localDictVersion: state.localDictVersion,
    upstreamDictVersion: state.upstreamDict?.version || null,
    actionsCount: actions.length
  });
  return outcome;
}

function getSchedulePaths(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const stateDir = options.stateDir ? path.resolve(String(options.stateDir)) : getStateDir();
  if (platform === 'darwin') {
    const dir = path.join(homeDir, 'Library', 'LaunchAgents');
    return {
      platform,
      kind: 'launchagent',
      label: MAC_LABEL,
      plistPath: path.join(dir, `${MAC_LABEL}.plist`),
      logPath: path.join(stateDir, 'auto-upgrade-launchd.log')
    };
  }
  if (platform === 'win32') {
    return {
      platform,
      kind: 'schtasks',
      taskName: WIN_TASK_NAME,
      vbsPath: path.join(stateDir, 'auto-upgrade-launcher.vbs')
    };
  }
  return { platform, kind: 'unsupported' };
}

function buildMacPlistXml(nodeExe, scriptPath, workingDir, logPath) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(MAC_LABEL)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${escapeXml(nodeExe)}</string>`,
    `    <string>${escapeXml(scriptPath)}</string>`,
    '    <string>--apply</string>',
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${escapeXml(workingDir)}</string>`,
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>StartInterval</key>',
    '  <integer>21600</integer>',
    '  <key>StandardOutPath</key>',
    `  <string>${escapeXml(logPath)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${escapeXml(logPath)}</string>`,
    '</dict>',
    '</plist>',
    ''
  ].join('\n');
}

function enableSchedule(options = {}) {
  const paths = getSchedulePaths(options);
  const nodeExe = resolveExecutionNode();
  const scriptPath = path.resolve(__filename);

  if (paths.kind === 'launchagent') {
    fs.mkdirSync(path.dirname(paths.plistPath), { recursive: true });
    fs.mkdirSync(path.dirname(paths.logPath), { recursive: true });
    const xml = buildMacPlistXml(nodeExe, scriptPath, ROOT_DIR, paths.logPath);
    fs.writeFileSync(paths.plistPath, xml, 'utf8');
    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    if (uid !== null) {
      try {
        execFileSync('launchctl', ['bootout', `gui/${uid}/${MAC_LABEL}`], { stdio: 'ignore' });
      } catch {}
      execFileSync('launchctl', ['bootstrap', `gui/${uid}`, paths.plistPath], { stdio: 'pipe' });
    }
    return { ok: true, enabled: true, ...paths, nodeExe };
  }

  if (paths.kind === 'schtasks') {
    fs.mkdirSync(path.dirname(paths.vbsPath), { recursive: true });
    const envLines = isElectronExecutable(nodeExe)
      ? 'objShell.Environment("PROCESS")("ELECTRON_RUN_AS_NODE") = "1"\r\n'
      : '';
    const vbs = [
      'Set objShell = CreateObject("WScript.Shell")',
      `objShell.CurrentDirectory = "${escapeVbs(ROOT_DIR)}"`,
      `${envLines}cmd = """${escapeVbs(nodeExe)}"" ""${escapeVbs(scriptPath)}"" --apply"`,
      'objShell.Run cmd, 0, False',
      ''
    ].join('\r\n');
    fs.writeFileSync(paths.vbsPath, vbs, 'utf8');
    execFileSync(
      'schtasks',
      ['/Create', '/F', '/TN', WIN_TASK_NAME, '/SC', 'HOURLY', '/MO', '6', '/TR', `wscript.exe "${paths.vbsPath}"`],
      { stdio: 'pipe', windowsHide: true }
    );
    return { ok: true, enabled: true, ...paths, nodeExe };
  }

  return { ok: false, enabled: false, ...paths, error: '当前平台暂未提供自动巡检计划任务注册' };
}

function disableSchedule(options = {}) {
  const paths = getSchedulePaths(options);
  if (paths.kind === 'launchagent') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    if (uid !== null) {
      try {
        execFileSync('launchctl', ['bootout', `gui/${uid}/${MAC_LABEL}`], { stdio: 'ignore' });
      } catch {}
    }
    try {
      if (fs.existsSync(paths.plistPath)) fs.unlinkSync(paths.plistPath);
    } catch {}
    return { ok: true, enabled: false, ...paths };
  }
  if (paths.kind === 'schtasks') {
    try {
      execFileSync('schtasks', ['/Delete', '/F', '/TN', WIN_TASK_NAME], { stdio: 'ignore', windowsHide: true });
    } catch {}
    try {
      if (fs.existsSync(paths.vbsPath)) fs.unlinkSync(paths.vbsPath);
    } catch {}
    return { ok: true, enabled: false, ...paths };
  }
  return { ok: true, enabled: false, ...paths };
}

function getScheduleStatus(options = {}) {
  const paths = getSchedulePaths(options);
  if (paths.kind === 'launchagent') {
    const exists = fs.existsSync(paths.plistPath);
    let loaded = false;
    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    if (uid !== null && exists) {
      try {
        execFileSync('launchctl', ['print', `gui/${uid}/${MAC_LABEL}`], { stdio: 'ignore' });
        loaded = true;
      } catch {
        loaded = false;
      }
    }
    return { ok: true, ...paths, registered: exists, loaded };
  }
  if (paths.kind === 'schtasks') {
    let registered = false;
    try {
      execFileSync('schtasks', ['/Query', '/TN', WIN_TASK_NAME], { stdio: 'ignore', windowsHide: true });
      registered = true;
    } catch {
      registered = false;
    }
    return { ok: true, ...paths, registered, vbsExists: fs.existsSync(paths.vbsPath) };
  }
  return { ok: false, ...paths, registered: false };
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  let mode = 'apply';
  let json = false;
  let force = false;
  let tag = '';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--check' || a === 'status' || a === 'check') mode = 'check';
    else if (a === '--apply' || a === 'run' || a === 'apply') mode = 'apply';
    else if (a === 'schedule:enable') mode = 'schedule:enable';
    else if (a === 'schedule:disable') mode = 'schedule:disable';
    else if (a === 'schedule:status') mode = 'schedule:status';
    else if (a === '--json') json = true;
    else if (a === '--force') force = true;
    else if (a === '--tag' && args[i + 1]) tag = args[++i];
  }
  return { mode, json, force, tag };
}

function printCheckSummary(state) {
  console.log(`本机 Antigravity 版本: ${state.hostVersion || '未检测到'}`);
  console.log(`本地内置词典版本:     v${state.localDictVersion || '未知'} (插件 v${state.localPluginVersion || '未知'})`);
  if (state.upstreamDict) {
    console.log(`上游汉化最新 Release: ${state.upstreamDict.tag} (兼容当前宿主: ${state.dictMatchesHost ? '是' : '否'})`);
  } else {
    console.log(`上游汉化最新 Release: 查询失败 (${state.upstreamDictError || 'offline'})`);
  }
  if (state.upstreamPlugin) {
    console.log(`上游插件最新 Release: ${state.upstreamPlugin.tag}${state.pluginUpdateAvailable ? ' (有新版可更新)' : ' (已同步)'}`);
  }
  if (state.needsDictSync) {
    console.log('检查结论: 发现可匹配的汉化词典新版，可执行 node scripts/auto-upgrade.js --apply 自动升级并热刷新。');
  } else if (state.hostAheadOfDict) {
    console.log('检查结论: 客户端版本已领先当前内置词典，等待上游发布匹配新版后将自动同步。');
  } else {
    console.log('检查结论: 当前词典版本已与本机客户端匹配。');
  }
}

if (require.main === module) {
  const opts = parseCliArgs(process.argv);
  Promise.resolve()
    .then(async () => {
      if (opts.mode === 'schedule:enable') {
        const res = enableSchedule();
        console.log(opts.json ? JSON.stringify(res, null, 2) : `已启用自动检查升级定时任务 (${res.kind}): ${res.plistPath || res.vbsPath}`);
      } else if (opts.mode === 'schedule:disable') {
        const res = disableSchedule();
        console.log(opts.json ? JSON.stringify(res, null, 2) : `已停用自动检查升级定时任务 (${res.kind})`);
      } else if (opts.mode === 'schedule:status') {
        const res = getScheduleStatus();
        console.log(opts.json ? JSON.stringify(res, null, 2) : JSON.stringify(res, null, 2));
      } else if (opts.mode === 'check') {
        const state = await inspectUpgradeState();
        if (opts.json) console.log(JSON.stringify(state, null, 2));
        else printCheckSummary(state);
      } else {
        const out = await applyUpgrade({ force: opts.force, tag: opts.tag });
        if (opts.json) {
          console.log(JSON.stringify(out, null, 2));
        } else if (out.actions.length === 0) {
          printCheckSummary(out.state);
        } else {
          console.log(`自动升级执行完成，已执行动作 ${out.actions.length} 项。`);
        }
      }
    })
    .catch(err => {
      console.error(`自动升级执行失败: ${err && err.message ? err.message : err}`);
      process.exit(1);
    });
}

module.exports = {
  inspectUpgradeState,
  applyUpgrade,
  enableSchedule,
  disableSchedule,
  getScheduleStatus,
  isUpstreamDictCompatibleWithHost
};
