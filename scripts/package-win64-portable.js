'use strict';

/**
 * Windows x64 便携部署包构建脚本 (scripts/package-win64-portable.js)
 * 说明：
 *   - 在 macOS / Linux / Windows 本地生成含 win64-setup.bat 与自动匹配升级脚本的 Win64 ZIP 压缩包；
 *   - 不依赖本地 .NET 编译器；缺失 scripts/cli-window-helper.exe 时运行时自动降级标准 cmd.exe。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { crc32, deflateRawSync } = require('zlib');

const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(ROOT_DIR, 'dist', 'win64');

function readCommonFilesFromReleasePackager() {
  const src = fs.readFileSync(path.join(__dirname, 'package-release.js'), 'utf8');
  const match = src.match(/const COMMON_FILES = \[([\s\S]*?)\];/);
  if (!match) throw new Error('未能从 scripts/package-release.js 解析 COMMON_FILES 清单');
  return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
}

function readPackageVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  return String(pkg.version || '1.0.4').trim();
}

function readDictVersion() {
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'i18n', 'zh-CN.json'), 'utf8'));
  return String(dict?.meta?.upstreamReleaseVersion || '2.38.0').trim();
}

function buildWin64Readme(version, dictVersion) {
  return [
    'Antigravity Context Viewer & 简体中文汉化包 (Windows x64 便携部署版)',
    `插件版本: v${version} | 内置汉化词典: v${dictVersion}`,
    '',
    '一、快速安装（推荐）',
    '1. 先将本压缩包完整解压到一个固定目录（不要直接在压缩包内双击运行，也不要放到临时目录后删除）。',
    '2. 完全退出正在运行的 Antigravity 桌面客户端。',
    '3. 双击运行 win64-setup.bat，按顺序自动完成：',
    '   - 注入上下文看板与简体中文补丁',
    '   - 开启简体中文界面配置 (chinese:enable)',
    '   - 启用宿主更新静默恢复守护与登录自启 (guard:enable)',
    '   - 注册每 6 小时自动检查并同步匹配汉化新版的计划任务 (auto-upgrade)',
    '',
    '二、关于 Antigravity 客户端自动更新',
    '- 第一层守护：guard:enable 会常驻监测官方 app.asar，一旦 Antigravity 自动更新覆盖文件，会在安全时机自动备份新版并重新注入面板与汉化。',
    '- 第二层升级：Windows 计划任务 AntigravityContextMeterAutoUpgrade 每 6 小时核对本地客户端版本与上游汉化版本，匹配到新版后自动同步词典、校验并刷新挂载。',
    '- 手动检查/立即升级：在解压目录执行 node scripts/auto-upgrade.js --check 或 node scripts/auto-upgrade.js --apply。',
    '',
    '三、说明与可选组件',
    '- 本便携包在非 Windows 构建机生成时未内置 scripts/cli-window-helper.exe，插件弹窗唤起 CLI 时会自动使用标准 cmd.exe 控制台，核心面板、汉化与守护功能不受影响。',
    '- 如需该窗口置顶小助手，可在 Windows 本机用系统自带 .NET 编译：',
    '  C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe /nologo /target:exe /platform:anycpu /optimize+ /out:scripts\\cli-window-helper.exe scripts\\cli-window-helper.cs',
    '',
    '四、无损卸载还原',
    '- 双击运行 uninstall.bat，或依次运行：',
    '  node scripts/auto-upgrade.js schedule:disable',
    '  node cli.js guard:disable',
    '  node cli.js restore',
    ''
  ].join('\r\n');
}

function normalizeEntryBuffer(relPath, rawBuf) {
  const isBinaryAsset = /\.(?:exe|png|jpe?g|webp|ico|gif|pdf|zip|woff2?|ttf|otf|wasm)$/i.test(relPath);
  if (isBinaryAsset) return rawBuf;
  const lf = rawBuf.toString('utf8').replace(/\r\n/g, '\n');
  const normalized = relPath.endsWith('.bat') || relPath === 'WIN64_README.txt'
    ? lf.replace(/\n/g, '\r\n')
    : lf;
  return Buffer.from(normalized, 'utf8');
}

function createPortableZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let localOffset = 0;
  const dosDate = ((2020 - 1980) << 9) | (1 << 5) | 1;

  const sorted = entries.slice().sort((a, b) => a.name.localeCompare(b.name));
  for (const item of sorted) {
    const raw = normalizeEntryBuffer(item.name, item.buffer);
    const nameBuf = Buffer.from(item.name, 'utf8');
    const packed = deflateRawSync(raw, { level: 6 });

    const fields = Buffer.alloc(26);
    fields.writeUInt16LE(20, 0);
    fields.writeUInt16LE(0x0800, 2);
    fields.writeUInt16LE(8, 4);
    fields.writeUInt16LE(dosDate, 8);
    fields.writeUInt32LE(crc32(raw), 10);
    fields.writeUInt32LE(packed.length, 14);
    fields.writeUInt32LE(raw.length, 18);
    fields.writeUInt16LE(nameBuf.length, 22);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    fields.copy(local, 4);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(0x0314, 4);
    fields.copy(central, 6);
    const mode = item.name.endsWith('.sh') ? 0o100755 : 0o100644;
    central.writeUInt32LE(mode * 65536, 38);
    central.writeUInt32LE(localOffset, 42);

    localChunks.push(local, nameBuf, packed);
    centralChunks.push(central, nameBuf);
    localOffset += local.length + nameBuf.length + packed.length;
  }

  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localChunks, ...centralChunks, end]);
}

function buildWin64PortablePackage(options = {}) {
  const outDir = options.outDir ? path.resolve(options.outDir) : DEFAULT_OUT_DIR;
  const version = readPackageVersion();
  const dictVersion = readDictVersion();
  const commonFiles = readCommonFilesFromReleasePackager();
  const extraFiles = [
    'install.bat',
    'uninstall.bat',
    'win64-setup.bat',
    'scripts/sync-i18n-upstream.js',
    'scripts/auto-upgrade.js',
    'scripts/cli-window-helper.cs'
  ];

  const uniqueFiles = Array.from(new Set([...commonFiles, ...extraFiles]));
  const entries = [];
  for (const rel of uniqueFiles) {
    const abs = path.join(ROOT_DIR, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`缺少 Win64 打包必需文件: ${rel}`);
    }
    entries.push({ name: rel, buffer: fs.readFileSync(abs) });
  }
  entries.push({
    name: 'WIN64_README.txt',
    buffer: Buffer.from(buildWin64Readme(version, dictVersion), 'utf8')
  });

  const zipName = `antigravity-context-viewer_${version}_zh${dictVersion.replace(/\./g, '')}_windows_amd64_portable.zip`;
  const zipPath = path.join(outDir, zipName);
  fs.mkdirSync(outDir, { recursive: true });
  const archive = createPortableZip(entries);
  fs.writeFileSync(zipPath, archive);
  const sha256 = crypto.createHash('sha256').update(archive).digest('hex');
  const checksumPath = path.join(outDir, 'checksums.txt');
  fs.writeFileSync(checksumPath, `${sha256}  ${zipName}\n`, 'utf8');

  return {
    zipName,
    zipPath,
    checksumPath,
    sha256,
    size: archive.length,
    entryCount: entries.length,
    version,
    dictVersion
  };
}

if (require.main === module) {
  try {
    const res = buildWin64PortablePackage();
    console.log(`已生成 Win64 便携安装包: ${res.zipPath}`);
    console.log(`文件大小: ${res.size} 字节 | 条目数: ${res.entryCount} | SHA-256: ${res.sha256}`);
  } catch (err) {
    console.error(`Win64 便携包构建失败: ${err && err.message ? err.message : err}`);
    process.exit(1);
  }
}

module.exports = {
  buildWin64PortablePackage
};
