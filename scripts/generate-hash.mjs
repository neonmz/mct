/**
 * Moe-Counter 主题资源的 SW 分片清单生成器。
 *
 * 先写子清单 `_hash.<n>`（每行 `<path> <md5 前 8 位>[,pragma[,pragma...]]`，每片最多
 * MAX_ENTRIES_PER_MANIFEST 条），再写索引清单 `_hash`：只登记各子清单的
 * `/mct/_hash.<n> <hash>,manifest=/mct/` 条目，由主站 SW 通过 manifest pragma
 * 动态注册并合并（scope 限定在 `/mct/` 下，不影响主站其它路径的 manifestOnly 判定）。
 *
 * 设计要点：
 * - 所有路径统一带 `/mct/` 前缀（本仓库部署在主站的 `/mct/` 下），
 *   相对主站根解析，与 SW 收到的请求 URL 对齐。
 * - `<theme>/` 下的字符图与 meta.json 标记 `noprefetch,group=<theme>`：
 *   install 阶段不预下载整套字符图，前台请求到同主题任一资源后，SW 用后台
 *   额度补齐该组其余成员（group 语义）。
 * - sprite.webp 只标 `noprefetch`、不带 group：组合模式才按需请求整张雪碧图，
 *   不参与同主题的联动预取（否则等于变相把整套字符图提前拉下来）。
 * - 根目录的 `themes.json` 等不加 pragma，保持正常预取。
 * - 清单自身（`_hash*` / `sw.js`）与点文件（`.nojekyll` 等）不写入清单。
 *
 * 用法：
 *   node scripts/generate-hash.mjs --out public
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** 清单索引文件名 */
const MANIFEST_FILE = '_hash';
/** 本仓库产物在主站的挂载路径（所有清单条目统一带此前缀） */
const URL_BASE = '/mct';
/** 子清单的 scope（manifest pragma 参数） */
const MANIFEST_SCOPE = `${URL_BASE}/`;
/** 单个子清单的最大条目数；超过后切分到 _hash.<n> */
const MAX_ENTRIES_PER_MANIFEST = 500;
/** 雪碧图文件名（build.mjs 同款，不带 group 标识） */
const SPRITE_FILE = 'sprite.webp';

/**
 * 解析命令行参数。
 * @returns {{ out: string }} 参数
 */
function parseArgs() {
  const argv = process.argv.slice(2);
  const options = { out: 'public' };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--out' && value) {
      options.out = path.resolve(value);
      i++;
    } else if (key === '--help' || key === '-h') {
      console.log('用法: node scripts/generate-hash.mjs [--out public]');
      process.exit(0);
    }
  }
  return options;
}

/** 清单本体 / SW 自身不进清单（与参考实现一致） */
function isManifestFile(name) {
  const base = name.split(/[\\/]/).pop() || '';
  return (
    base === MANIFEST_FILE ||
    /^_hash[-.][\w-]+$/.test(base) || // 多清单模式：_hash-posts / _hash.foo
    base === 'sw.js'
  );
}

/**
 * 递归收集文件相对路径（POSIX 风格、稳定排序），跳过点文件与清单本体。
 * @param {string} dir 目录
 * @param {string} prefix 相对前缀
 * @returns {Promise<string[]>} 相对路径列表
 */
async function collectFiles(dir, prefix = '') {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(abs, rel)));
    } else if (entry.isFile() && !isManifestFile(rel)) {
      files.push(rel.split(path.sep).join('/'));
    }
  }
  return files.sort();
}

/**
 * 生成分片清单（索引 `_hash` + 子清单 `_hash.<n>`）。
 * @param {string} outDir 产物目录（默认 public）
 * @returns {Promise<{ count: number, grouped: number, manifests: number }>} 统计
 */
export async function generateHash(outDir = 'public') {
  const files = await collectFiles(outDir);
  let grouped = 0;

  const lines = await Promise.all(
    files.map(async (rel) => {
      const buf = await fs.readFile(path.join(outDir, rel));
      const hash = createHash('md5').update(buf).digest('hex').slice(0, 8);
      // 主题目录下的文件：<theme>/<file> → 同主题一组；雪碧图例外，只标 noprefetch
      const segments = rel.split('/');
      let pragma = '';
      if (segments.length > 1) {
        if (segments[segments.length - 1] === SPRITE_FILE) {
          pragma = ',noprefetch';
        } else {
          grouped++;
          pragma = `,noprefetch,group=${segments[0].replace(/[,\s]+/g, '-')}`;
        }
      }
      return `${URL_BASE}/${rel} ${hash}${pragma}`;
    }),
  );

  // 清理上一次生成遗留的子清单（_hash.<n>）
  for (const name of await fs.readdir(outDir)) {
    if (/^_hash\.\d+$/.test(name)) {
      await fs.rm(path.join(outDir, name), { force: true });
    }
  }

  // 先写子清单，再写索引清单（_hash 只登记子清单的 hash + manifest pragma）
  const chunks = [];
  for (let i = 0; i < lines.length; i += MAX_ENTRIES_PER_MANIFEST) {
    chunks.push(lines.slice(i, i + MAX_ENTRIES_PER_MANIFEST));
  }
  if (!chunks.length) chunks.push([]);

  const indexLines = [];
  for (let i = 0; i < chunks.length; i++) {
    const name = `${MANIFEST_FILE}.${i}`;
    const content = chunks[i].join('\n');
    await fs.writeFile(path.join(outDir, name), content, 'utf8');
    const hash = createHash('md5').update(content).digest('hex').slice(0, 8);
    indexLines.push(`${URL_BASE}/${name} ${hash},manifest=${MANIFEST_SCOPE}`);
  }
  await fs.writeFile(path.join(outDir, MANIFEST_FILE), indexLines.join('\n'), 'utf8');
  return { count: files.length, grouped, manifests: chunks.length };
}

async function main() {
  const options = parseArgs();
  const { count, grouped, manifests } = await generateHash(options.out);
  console.log(
    `完成：${URL_BASE}/_hash 索引（${manifests} 个子清单），${count} 个条目（${grouped} 个按主题分组）→ ${options.out}`,
  );
}

// 作为模块被 build.mjs 导入时不执行 CLI；直接运行时才解析参数。
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
