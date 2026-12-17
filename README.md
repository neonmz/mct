# moe-counter-theme

[Moe-Counter](https://github.com/journey-ad/Moe-Counter) 的主题资源镜像。**本仓库不提交图片**：GitHub Actions 每次从上游浅克隆 `assets/theme`，动态构建产物并发布到 GitHub Pages。

产物结构：

```
public/
  themes.json            # 主题清单（客户端 random / 主题选择器用）
  <theme>/0.gif …        # 原始字符图（独立模式按 URL 直取，保留动图）
  <theme>/sprite.webp    # 全部字符合并成一张无损 WebP 雪碧图（组合模式）
  <theme>/meta.json      # 只含必要信息：字符尺寸 + 雪碧图裁切矩形
  _hash                  # SW 索引清单：只登记子清单 "/mct/_hash.<n> <hash>,manifest=/mct/"
  _hash.0 …              # 子清单：每片最多 500 条，每行 "/mct/<path> <md5前8位>[,pragma...]"
```

主题目录下的字符图与 meta.json 标记为 `noprefetch,group=<theme>`：不随 install
全量预下载，请求到同主题任一资源后由 SW 后台补齐该组其余成员；sprite.webp 只标
`noprefetch`、不带 group（组合模式按需求整体请求，不参与联动预取）。清单条目统一
带 `/mct/` 前缀，与主站 Service Worker 收到的 URL 对齐。清单按每片最多 500 条切分到
`_hash.<n>`，`_hash` 作为索引清单只登记各子清单的 hash（`manifest=/mct/`），由主站 SW
动态注册并按父条目 hash 变化刷新。

## 本地构建

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/journey-ad/Moe-Counter .upstream
git -C .upstream sparse-checkout set assets/theme
npm install
npm run build
```