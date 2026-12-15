# 開發筆記

部署給一般使用者的步驟見 [../README.md](../README.md)。

## 專案結構
```
wrangler.toml            Worker 設定（不含任何個人資料或密鑰）
src/index.ts             OAuthProvider + MCP tools（createMcpHandler，不使用 Durable Object）
src/github-handler.ts    GitHub 登入流程 + 帳號白名單（callback 內，發 token 之前）
src/garmin.ts            API key 換 token、KV 快取、garminGet()
src/utils.ts, src/workers-oauth-utils.ts   Cloudflare 官方範本 (cloudflare/ai remote-mcp-github-oauth)
.dev.vars.example        設定值範本
```

## Garmin API
- 官方文件只寫了換 token：`POST https://personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token`，
  header `Authorization: ApiKey <key>`；token 效期 24 小時、沒有 refresh token。
- 資料 endpoint 官方頁沒寫，是參考 Garmin 官方的 `garmin/connect-personal-api-python`：
  token 回應是**純文字 JWT（不是 JSON）**，到期時間取 JWT 的 `exp`；資料用 `Authorization: Bearer <jwt>`，日期 `YYYY-MM-DD`。
- 回應格式、區間上限、rate limit 都沒有文件。實測：睡眠區間 API 超過 32 天回 HTTP 400（所以 `get_sleep` 以 31 天分段）；
  HRV、每日摘要、活動清單 45 天可行。

## 型別檢查
需要 Node.js 20+。`npm install` 後執行 `npm run type-check`（`wrangler types && tsc --noEmit`）。

## 本機測試（MCP Inspector）
1. 另建一個開發用 GitHub OAuth App：Homepage `http://localhost:8788`，Callback `http://localhost:8788/callback`。
2. 把 `.dev.vars.example` 複製成 `.dev.vars` 並填值，其中 `MCP_RESOURCE=http://localhost:8788/mcp`。
3. `npm run dev`。
4. 另開終端機 `npx @modelcontextprotocol/inspector@latest`，新增 **Streamable HTTP** 伺服器 `http://localhost:8788/mcp`，Connect。

## 自動部署：Cloudflare Workers Builds
第一次部署完成後設定一次：
1. Cloudflare → Workers & Pages → `garmin-mcp` → Settings → Builds → Connect。
2. 授權 Cloudflare 的 GitHub App，只選這個 repo。
3. Production branch `main`；Build command `npm run type-check`；Deploy command `npx wrangler deploy`；Root directory `/`。
   關閉非 `main` 分支的建置。

之後 `git push` 就**直接部署到正式環境**，密鑰會保留。`wrangler.toml` 的 `name` 要和後台 Worker 名稱一致。
repo 沒有提交 `package-lock.json`，若因套件更新而建置失敗再補上；Node 版本問題可設建置環境變數 `NODE_VERSION=22`。

## 疑難排解（實際遇過的問題）

| # | 現象 | 原因 | 解法 |
|---|---|---|---|
| 1 | 官方範本和 `McpAgent` 寫法不一致 | 範本改用 `createMcpHandler` | 跟隨範本，仍是 Streamable HTTP |
| 2 | 部署報 `required secrets have not been set` | Worker 不存在時無法先 `secret put` | `wrangler deploy --secrets-file <檔案>` 一次帶入 |
| 3 | `cookieSecret is required for signing cookies` | `COOKIE_ENCRYPTION_KEY` 為空，或沒重啟 `dev` | 確認 `.dev.vars` 並重啟 `dev` |
| 4 | `Missing access token` | GitHub client id / secret 錯誤 | 用假 `code` 打 `https://github.com/login/oauth/access_token`：回 `bad_verification_code` 代表憑證正確 |
| 5 | 新部署後主機 `curl` 出現 TLS 錯誤 | 子網域憑證未生效或本機網路攔截 | 等幾分鐘或改用瀏覽器確認 |

## 免費方案
Workers Free + KV（每日約 1 次 token 寫入）即可；沒有使用 Durable Object 或自訂網域。
`get_sleep` 單次最多 40 個子請求（1240 天），避免超過免費方案上限。

## Repo 改名或更換後
Cloudflare 的 Git 連線會失效（後台顯示 disconnected）。到 GitHub 的 Cloudflare App 設定授權新 repo，再到 Builds 重新 Connect。
