# Garmin MCP（唯讀）

讓 Claude（claude.ai）讀取**你自己的** Garmin Connect 資料：活動、睡眠、HRV、每日摘要。
它是一個部署在你自己 Cloudflare 帳號上的小服務（remote MCP server），只有你指定的 GitHub 帳號能登入，沒有任何寫入功能。

這份文件假設你**目前只有 Garmin 帳號**，從零開始做到能在 claude.ai 使用。

> 開發、本機測試與踩過的坑，見 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

## 開始之前

| 需要 | 費用 | 用途 |
|---|---|---|
| Garmin 帳號（能建立 Personal API key） | 免費 | 資料來源 |
| GitHub 帳號 | 免費 | 登入驗證 |
| Cloudflare 帳號 | 免費方案即可 | 執行這個服務 |
| Node.js 22 | 免費 | 在你的電腦執行部署指令 |
| claude.ai 帳號（方案需支援 custom connector） | 依方案 | 使用端 |

請先確認第一項：登入 Garmin Connect 網頁版，打開 <https://connect.garmin.com/app/settings/personalApiToken>。
如果這個頁面無法建立 key，後面就不用做了。

> 說明：以下指令是跨平台的 Node.js 指令。作者實際部署時是在 Linux 虛擬機裡執行，**Windows 上直接執行這條路線沒有實測過**。

## 步驟 1：註冊帳號、安裝工具

1. GitHub：<https://github.com/signup>
2. Cloudflare：<https://dash.cloudflare.com/sign-up>，記得收信完成 email 驗證。
3. 安裝 Node.js 22：<https://nodejs.org>（下載 LTS 安裝檔，全部用預設值）。

安裝完**重新開一個終端機**。Windows 請用「命令提示字元」（cmd），可以避開 PowerShell 禁止執行指令碼的問題。確認版本：

```
node -v
```

## 步驟 2：下載程式

在本專案的 GitHub 頁面按 **Code → Download ZIP**，解壓縮。用終端機進入那個資料夾（裡面看得到 `wrangler.toml`），然後：

```
npm install
```

## 步驟 3：登入 Cloudflare

```
npx wrangler login
```

瀏覽器會打開 Cloudflare 授權頁，按 Allow。

## 步驟 4：決定你的網址

Cloudflare 後台 → **Workers & Pages**，找到你的 `workers.dev` 子網域（第一次使用會要你取一個名稱）。
假設子網域是 `myname`，你的服務網址就會是：

```
https://garmin-mcp.myname.workers.dev
```

下面所有 `<子網域>` 都換成你自己的。

## 步驟 5：建立 GitHub OAuth App

GitHub → 右上角頭像 → **Settings** → 左側最下面 **Developer settings** → **OAuth Apps** → **New OAuth App**

| 欄位 | 值 |
|---|---|
| Application name | `Garmin MCP` |
| Homepage URL | `https://garmin-mcp.<子網域>.workers.dev` |
| Authorization callback URL | `https://garmin-mcp.<子網域>.workers.dev/callback` |

建好後複製 **Client ID**，再按 **Generate a new client secret** 複製 secret（只顯示一次）。
要建的是 **OAuth App**，不是 GitHub App。

## 步驟 6：建立 Garmin API key

到 <https://connect.garmin.com/app/settings/personalApiToken> 建立 key 並立刻複製（只顯示一次）。
建立時要選有效期（30 / 90 / 180 天或 1 年），到期後要換新的。

## 步驟 7：填設定並部署

1. 把 `.dev.vars.example` 複製一份，命名為 `.dev.vars.deploy`。
2. 先產生一串隨機字串：
   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
3. 用記事本填入六個值（等號兩邊不要有空格，不要加引號）：

   | 名稱 | 填什麼 |
   |---|---|
   | `GITHUB_CLIENT_ID` | 步驟 5 的 Client ID |
   | `GITHUB_CLIENT_SECRET` | 步驟 5 的 secret |
   | `COOKIE_ENCRYPTION_KEY` | 剛產生的隨機字串 |
   | `GARMIN_API_KEY` | 步驟 6 的 key |
   | `ALLOWED_GITHUB_LOGIN` | 你的 GitHub 帳號名稱（不是 email） |
   | `MCP_RESOURCE` | `https://garmin-mcp.<子網域>.workers.dev/mcp` |

4. 部署：
   ```
   npx wrangler deploy --secrets-file .dev.vars.deploy
   ```
   過程中如果詢問是否建立 KV namespace，選是。
5. 部署成功後**刪掉 `.dev.vars.deploy`**。它含有你的密鑰，值已經存到 Cloudflare 了。

## 步驟 8：確認服務正常

用瀏覽器打開 `https://garmin-mcp.<子網域>.workers.dev/mcp`。看到空白頁或 401（未授權）就是正常的。
新的子網域憑證可能要等幾分鐘才生效。

## 步驟 9：加到 claude.ai

1. claude.ai 網頁版 → **Settings → Connectors → Add custom connector**（位置可能依方案與版本而不同）。
2. 名稱 `Garmin`，URL `https://garmin-mcp.<子網域>.workers.dev/mcp`。OAuth Client ID / Secret **留空**。
3. 按 **Connect** → GitHub 登入 → **Approve**。
4. 開新對話，啟用 Garmin 的工具，試試：「幫我看昨天的每日摘要」。

## 能查什麼

共 27 個唯讀工具,涵蓋 Garmin Personal API 的查詢功能(只有下載活動原始檔沒有做)。

| 類別 | Tools |
|---|---|
| 活動 | `get_activities`、`get_activity_detail`、`get_activity_workouts`、`get_activity_types`、`get_wellness_activities` |
| 睡眠與恢復 | `get_sleep`、`get_sleep_detail`、`get_hrv`、`get_hrv_detail`、`get_body_battery`、`get_stress`、`get_spo2` |
| 每日健康 | `get_daily_summary`、`get_day_summary`、`get_steps`、`get_hydration`、`get_heart_rate` |
| 體能與身體 | `get_vo2max`、`get_fitness_age`、`get_heart_rate_zones`、`get_weight_summary`、`get_weight_entries`、`get_weight_goals` |
| 飲食、週期、設定 | `get_nutrition_log`、`get_menstrual_summary`、`get_menstrual_day`、`get_user_settings` |

睡眠、步數、壓力、飲水、Body Battery、體重紀錄超過 Garmin 單次上限時會自動分段查詢。每日摘要單次最多 1 年。
區間越長回傳量越大,很快會用掉對話額度,建議一次查一個月。沒有記錄的項目(例如體重、飲食)會回傳空值。

## 維護

**Garmin key 到期**（Garmin 會在到期前寄信）：建新 key，然後在專案資料夾執行

```
npx wrangler secret put GARMIN_API_KEY
npx wrangler kv key delete --binding OAUTH_KV --remote garmin:access_token
```

**更新程式**：下載新版 ZIP，但**沿用你原本資料夾裡的 `wrangler.toml`**（部署時可能寫入了你的 KV id），再執行 `npm install` 和 `npx wrangler deploy`。密鑰會保留，不用重填。

**停用**：在 claude.ai 移除 connector，到 Cloudflare 刪除 `garmin-mcp` Worker，到 Garmin 刪除 API key。

## 常見問題

| 現象 | 解法 |
|---|---|
| `npm` 報「系統上已停用指令碼執行」 | 改用「命令提示字元」(cmd) 執行 |
| 部署報 `required secrets have not been set` | `.dev.vars.deploy` 少填了值，或指令沒加 `--secrets-file` |
| 部署報 KV 缺少 `id` | 執行 `npx wrangler kv namespace create OAUTH_KV`，把印出的 id 加到 `wrangler.toml` 的 `[[kv_namespaces]]` 下：`id = "..."` |
| 登入後 `Missing access token` | GitHub client id / secret 填錯。重新產生 secret，再執行 `npx wrangler secret put GITHUB_CLIENT_SECRET` |
| 登入後 `Forbidden: this GitHub account is not allowed` | `ALLOWED_GITHUB_LOGIN` 和你登入的 GitHub 帳號名稱不一致 |
| claude.ai 連線後 token 無效 | `MCP_RESOURCE` 要和 connector 的網址完全一樣（含 `/mcp`） |
| `Garmin rejected the API key` | key 過期或撤銷了，見「維護」 |
| GitHub 登入頁報 callback / redirect_uri 錯誤 | 步驟 5 的 callback URL 和實際網址不一致 |

## 安全注意事項

- 密鑰只存在 Cloudflare，不要寫進程式碼、不要貼到聊天或 issue 裡。
- 這個服務能讀到你的健康、位置、飲食、生理週期與個人設定資料，只把 `ALLOWED_GITHUB_LOGIN` 設成你自己，並為 GitHub 帳號開啟兩步驟驗證。
- Garmin Personal API 僅供個人讀取自己的資料。

## 授權

MIT License,見 [LICENSE](LICENSE)。部分程式來自 Cloudflare 的 `cloudflare/ai` 範本(MIT)。
本專案與 Garmin 無關,也未經 Garmin 認可。
