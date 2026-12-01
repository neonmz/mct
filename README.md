# moe-counter-theme

[Moe-Counter](https://github.com/journey-ad/Moe-Counter) 的主题资源镜像。**本仓库不提交图片**：GitHub Actions 每次从上游浅克隆 `assets/theme`，动态构建产物并发布到 GitHub Pages。

产物结构：

```
public/
  themes.json            # 主题清单（客户端 random / 主题选择器用）
  <theme>/0.gif …        # 原始字符图（独立模式按 URL 直取，保留动图）
  <theme>/sprite.webp    # 全部字符合并成一张无损 WebP 雪碧图（组合模式）
  <theme>/meta.json      # 只含必要信息：字符尺寸 + 雪碧图裁切矩形
```

## 本地构建

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/journey-ad/Moe-Counter .upstream
git -C .upstream sparse-checkout set assets/theme
npm install
npm run build
```