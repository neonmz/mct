/**
 * Moe-Counter 主题资源构建。
 *
 * 输入：Moe-Counter 源仓库里的 `assets/theme`（CI 里由 Actions 浅克隆拉下来）。
 * 输出：可直接静态托管的目录（默认 `public/`）——
 *
 *   public/
 *     themes.json                 # 主题清单（客户端 random / 主题选择器用）
 *     <theme>/0.gif …             # 原始字符图（独立模式按 URL 直取）
 *     <theme>/sprite.webp         # 该主题全部字符合并成的雪碧图（组合模式）
 *     <theme>/meta.json           # 必要信息：字符尺寸 + 雪碧图裁切矩形
 *
 * 设计取舍：
 * - **不把图片塞进 JS**：客户端只拿尺寸元数据，图片全部按 URL 请求，可被浏览器/CDN 缓存；
 * - **雪碧图用无损 WebP**：像素画放大不糊，透明通道保留；`mode="sprite"` 时一次请求取完整套字符；
 * - 元数据里没有任何像素数据，`meta.json` 只有几 KB，且与雪碧图同批产出，不会和图片漂移。
 *
 * 用法：
 *   node scripts/build.mjs --src .upstream/assets/theme --out public
 *   node scripts/build.mjs --src .upstream/assets/theme --out public --source journey-ad/Moe-Counter@1a2b3c4
 *   node scripts/build.mjs --src .upstream/assets/theme --out public --no-sprites
 */
import fs from 'node:fs/promises';
import path from 'node:path';

/** 支持的字符图后缀 */
const SUPPORTED_EXT = new Set(['.gif', '.png', '.webp']);
/** 雪碧图文件名 */
const SPRITE_FILE = 'sprite.webp';
/** 元数据文件名 */
const META_FILE = 'meta.json';

/**
 * 解析命令行参数。
 * @returns {{ src: string, out: string, source: string, sprites: boolean }} 参数
 */
function parseArgs() {
  const argv = process.argv.slice(2);
  const options = { src: '', out: 'public', source: '', sprites: true };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--src' && value) {
      options.src = path.resolve(value);
      i++;
    } else if (key === '--out' && value) {
      options.out = path.resolve(value);
      i++;
    } else if (key === '--source' && value) {
      options.source = value;
      i++;
    } else if (key === '--no-sprites') {
      options.sprites = false;
    }
  }
  if (!options.src) throw new Error('缺少 --src（Moe-Counter 的 assets/theme 目录）');
  return options;
}

/**
 * 读 GIF 尺寸（Logical Screen Descriptor）。
 * @param {Buffer} buffer 文件内容
 * @returns {{ width: number, height: number }|null} 尺寸
 */
function readGifSize(buffer) {
  if (buffer.length < 10 || buffer.toString('ascii', 0, 3) !== 'GIF') return null;
  return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
}

/**
 * 读 PNG 尺寸（IHDR）。
 * @param {Buffer} buffer 文件内容
 * @returns {{ width: number, height: number }|null} 尺寸
 */
function readPngSize(buffer) {
  if (buffer.length < 24 || buffer.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/**
 * 读 WebP 尺寸（VP8 / VP8L / VP8X）。
 * @param {Buffer} buffer 文件内容
 * @returns {{ width: number, height: number }|null} 尺寸
 */
function readWebpSize(buffer) {
  if (buffer.length < 30) return null;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = buffer.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') {
    return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    return {
      width: 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16)),
      height: 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16)),
    };
  }
  return null;
}

/**
 * 按后缀读尺寸。
 * @param {Buffer} buffer 文件内容
 * @param {string} ext 后缀
 * @returns {{ width: number, height: number }|null} 尺寸
 */
function readSize(buffer, ext) {
  if (ext === '.gif') return readGifSize(buffer);
  if (ext === '.png') return readPngSize(buffer);
  if (ext === '.webp') return readWebpSize(buffer);
  return null;
}

/**
 * 字符排序：`_start` → 数字 → `_end`（同时决定雪碧图排列顺序）。
 * @param {string} a 字符
 * @param {string} b 字符
 * @returns {number} 排序值
 */
function compareChar(a, b) {
  const rank = (char) => (char === '_start' ? -1 : char === '_end' ? 1 : Number(char));
  return rank(a) - rank(b);
}

/**
 * 横向拼接布局（左上对齐）。
 * @param {Array<{ char: string, width: number, height: number }>} chars 字符资源
 * @returns {{ width: number, height: number, rects: Record<string, number[]> }} 布局
 */
function layoutSprite(chars) {
  const rects = {};
  let x = 0;
  let height = 0;
  for (const char of chars) {
    rects[char.char] = [x, 0, char.width, char.height];
    x += char.width;
    height = Math.max(height, char.height);
  }
  return { width: x, height, rects };
}

/**
 * 合成雪碧图（无损 WebP）。
 * @param {Function} sharp sharp 实例
 * @param {string} dir 输出主题目录
 * @param {Array<{ char: string, file: string }>} chars 字符资源
 * @param {{ width: number, height: number, rects: Record<string, number[]> }} layout 布局
 * @returns {Promise<void>} 完成信号
 */
async function writeSprite(sharp, dir, chars, layout) {
  const composite = chars.map((char) => ({
    input: path.join(dir, char.file),
    left: layout.rects[char.char][0],
    top: 0,
  }));
  await sharp({
    create: {
      width: layout.width,
      height: layout.height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(composite)
    .webp({ lossless: true, effort: 6 })
    .toFile(path.join(dir, SPRITE_FILE));
}

/**
 * 加载 sharp（缺失时只跳过雪碧图）。
 * @returns {Promise<Function|null>} sharp 或 null
 */
async function loadSharp() {
  try {
    const mod = await import('sharp');
    return mod.default ?? mod;
  } catch {
    return null;
  }
}

/**
 * 主流程。
 * @returns {Promise<void>} 完成信号
 */
async function main() {
  const options = parseArgs();
  const sharp = options.sprites ? await loadSharp() : null;
  if (options.sprites && !sharp) {
    console.warn('未找到 sharp，跳过雪碧图生成（仅产出 meta.json；客户端会退回独立模式）');
  }

  await fs.rm(options.out, { recursive: true, force: true });
  await fs.mkdir(options.out, { recursive: true });
  // GitHub Pages 默认走 Jekyll，点文件让它跳过（否则会忽略下划线开头的路径）
  await fs.writeFile(path.join(options.out, '.nojekyll'), '');

  const dirents = await fs.readdir(options.src, { withFileTypes: true });
  const themeDirs = dirents
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const themes = [];
  let spriteCount = 0;
  for (const theme of themeDirs) {
    const srcDir = path.join(options.src, theme);
    const outDir = path.join(options.out, theme);
    const files = (await fs.readdir(srcDir))
      .filter((file) => SUPPORTED_EXT.has(path.extname(file).toLowerCase()) && file !== SPRITE_FILE)
      .sort(compareChar);
    if (!files.length) {
      console.warn(`跳过空主题：${theme}`);
      continue;
    }

    await fs.mkdir(outDir, { recursive: true });
    const chars = [];
    for (const file of files) {
      const ext = path.extname(file).toLowerCase();
      const buffer = await fs.readFile(path.join(srcDir, file));
      const size = readSize(buffer, ext);
      if (!size || !size.width || !size.height) {
        console.warn(`跳过无法解析尺寸的图片：${theme}/${file}`);
        continue;
      }
      await fs.writeFile(path.join(outDir, file), buffer);
      chars.push({ char: path.parse(file).name, file, width: size.width, height: size.height });
    }
    if (!chars.length) continue;
    chars.sort((a, b) => compareChar(a.char, b.char));

    const layout = layoutSprite(chars);
    let sprite = null;
    if (sharp) {
      try {
        await writeSprite(sharp, outDir, chars, layout);
        sprite = { file: SPRITE_FILE, width: layout.width, height: layout.height, rects: layout.rects };
        spriteCount++;
      } catch (e) {
        console.warn(`雪碧图生成失败：${theme}（${e.message}）`);
      }
    }

    const meta = {
      theme,
      chars: Object.fromEntries(chars.map(({ char, file, width, height }) => [char, { file, width, height }])),
      sprite,
    };
    await fs.writeFile(path.join(outDir, META_FILE), JSON.stringify(meta), 'utf8');
    themes.push(theme);
  }

  await fs.writeFile(
    path.join(options.out, 'themes.json'),
    JSON.stringify({ source: options.source || null, themes }),
    'utf8',
  );
  console.log(`完成：${themes.length} 个主题，${spriteCount} 张雪碧图 → ${options.out}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
