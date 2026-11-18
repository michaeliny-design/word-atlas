# 部署 / Deployment

`npm run build` 生成纯静态站点 `dist/`，可以放到任何静态托管（Nginx、Cloudflare Pages、Vercel、GitHub Pages）。

## 当前生产架构

域名已 ICP 备案，生产域名 `word.xwz-ai.top` 走国内直连，不再经过 Cloudflare 隧道：

| 项 | 配置 |
| --- | --- |
| 源站 | 火山引擎 ECS `101.96.240.132`，Node 服务监听 `127.0.0.1:8080` |
| 入口 | nginx 监听 80 / 443，80 全部 301 跳 HTTPS |
| 证书 | Let's Encrypt（`/etc/letsencrypt/live/word.xwz-ai.top/`），certbot.timer 自动续期 |
| DNS | 火山引擎云解析（NS：`ns1/ns2.volcengine-dns.com`），注册商为新网数码 |
| 灾备 | 老服务器 `222.186.56.69`，IP 直连 `:51160` / nginx `:51161`，Cloudflare 隧道已停用 |

nginx 反向代理配置位于 `/etc/nginx/sites-enabled/word-atlas`。除 DNS 解析外，`sw.js`、`index.html`、`atlas/index.json` 必须回源校验；带内容哈希的 `assets/`、插画、音频可以长缓存。

备案合规：站点底部必须展示 ICP 备案号并链到 `beian.miit.gov.cn`。号码在 [`src/config.ts`](../src/config.ts) 的 `ICP_NUMBER` 填写，留空则不渲染该行；公安备案号填 `PUBLIC_SECURITY_NUMBER`。

## 子路径

```bash
ATLAS_BASE=/words/ npm run build
```

## Nginx 示例

`index.html`、`sw.js` 和 `atlas/index.json` 必须每次回源校验（它们决定加载哪一版带哈希的资源）；只有带哈希的
`assets/`、`atlas/`（图片、音频、分块词条）才可以长期缓存。注意 `atlas/index.json` 要放在 `atlas/` 规则之前，
精确匹配优先。

```nginx
location = /words/index.html {
    alias /var/www/word-atlas/index.html;
    add_header Cache-Control "no-cache";
}
location = /words/sw.js {
    alias /var/www/word-atlas/sw.js;
    add_header Cache-Control "no-cache";
}
location = /words/atlas/index.json {
    alias /var/www/word-atlas/atlas/index.json;
    add_header Cache-Control "no-cache";
}
location ^~ /words/assets/ {
    alias /var/www/word-atlas/assets/;
    add_header Cache-Control "public, max-age=31536000, immutable";
}
location ^~ /words/atlas/ {
    alias /var/www/word-atlas/atlas/;
    add_header Cache-Control "public, max-age=31536000, immutable";
    try_files $uri =404;
}
location ^~ /words/ {
    alias /var/www/word-atlas/;
    try_files $uri $uri/ /words/index.html;
    add_header Cache-Control "no-cache";
}
```

入口文件与 `atlas/index.json` 不能长期缓存：重新部署后，浏览器仍会使用旧的 `index.html`，它指向的带哈希资源已被删除，页面就打不开了。只有带内容哈希的 `/assets/*` 适合 `immutable` 长缓存；其余文件按需调整。

## GitHub Pages

仓库带有 `.github/workflows/pages.yml`。在仓库 Settings → Pages 选择 “GitHub Actions”，然后手动运行 “Deploy to GitHub Pages”。

## 体积

插画与音频合计约数百 MB。建议在 CDN 后部署，或按需只发布 `thumb/` 和部分音频。
