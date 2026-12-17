/**
 * Moe-Counter 主题资源的 SW 清单（`_hash`）生成器。
 *
 * 行格式与 neonmz.github.io 的 Service Worker 一致：
 *   <path> <md5 前 8 位>[,pragma[,pragma...]]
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

/** 清单文件名 */
const MANIFEST_FILE = '_hash';
/** 本仓库产物在主站的挂载路径（所有清单条目统一带此前缀） */
const URL_BASE = '/mct';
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
 * 生成清单。
 * @param {string} outDir 产物目录（默认 public）
 * @returns {Promise<{ count: number, grouped: number }>} 统计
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

  await fs.writeFile(path.join(outDir, MANIFEST_FILE), lines.join('\n'), 'utf8');
  return { count: files.length, grouped };
}

async function main() {
  const options = parseArgs();
  const { count, grouped } = await generateHash(options.out);
  console.log(
    `完成：${URL_BASE}/_hash，${count} 个条目（${grouped} 个按主题分组）→ ${options.out}`,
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
