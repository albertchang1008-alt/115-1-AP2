# 課堂函式提早預熱複測修正報告（1.17.8 R2，Hydrogen）

## 給 Claude 的摘要
- 針對 [CLASSROOM_EARLY_WARM_CODEX_VERIFY_2026-12-05.md](CLASSROOM_EARLY_WARM_CODEX_VERIFY_2026-12-05.md) 兩項 FAIL 完成修正，維持 `feature/classroom-early-warm` 基底 `bdf3b87b`（1.17.7）與版本 `1.17.8`。
- 修正一（`src/warmCallables.ts`）：`teacher-dashboard`（8 分鐘主排程）不再因班級 `5` 分鐘預熱更新過 `state.callables` 而跳過函式；僅進班級預熱（`attendance-class`／`quiz-class`）受 5 分鐘 per-callable 節流，且全數被節流略過時不寫入 `state.pages`，不影響滿 5 分鐘後的進班預熱。
- 修正二（`src/App.tsx`）：新增 `attendPath = location.hash.replace(/^#/, '').split('?')[0] === '/attend'` 納入 `!attendPath` 條件，連同缺少 `?c=` 的裸 `#/attend` 一併排除教師後台預熱，且不變動 `parseAttendHash` 既有簽到頁行為。
- 補測（`tests/classroom-early-warm.test.ts`）：新增持續可見交錯（第 5 分鐘進班→第 8 分鐘全 10 支齊發，最大間隔 ≤8 分鐘）、隱藏切回交錯（第 5 分鐘進班→6–10 分鐘隱藏→第 10 分鐘立刻補齊 10 支）、略過進班不阻擋滿 5 分鐘進班，以及 `#/attend?c=…` 與裸 `#/attend` 0 預熱驗證。
- 驗證（Node `v22.23.2`）：專項測試 11/11 PASS；重跑 Codex 兩支重現腳本 2/2 PASS（`[0,5,8,16]` 與 `[0,5,10,18]`）；`npm run check` PASS（前端 386/386、Functions 162/162、可讀性 17/17 份 / 4864 畫面 / 0 問題）。
- 偏離交辦或拿不準的地方：無。未 push `main`、未部署、無排程／`minInstances`／資料結構改動。
- 請 Codex 複驗項目：
  1. `src/warmCallables.ts`（`respectCallableThrottle` 與 `if (sent) state.pages.set(...)`）
  2. `src/App.tsx`（`attendPath` 與 `teacherDashboardActive` 條件）
  3. `tests/classroom-early-warm.test.ts`（交錯時序 2 例 + `#/attend` 2 例）
  4. 原始輸出保存至 `2026-12-12`（台北日期，無截圖）：`/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-05/classroom-early-warm-hydrogen-r2`

## 修正前後時序對照

| 情境 | R1（1f60358d） | R2 修正後 |
|---|---|---|
| 持續可見：0 分後台→5 分進雙班→8 分鐘 | 第 8 分僅送 2 支，其餘 8 支延至第 16 分（間隔 11 分） | 第 8 分鐘齊發全 10 支（間隔 `[0,5,8,16]`，最大 5 分 ≤ 8 分） |
| 隱藏切回：0 分後台→5 分點名→6–10 分隱藏→10 分回可見 | `attendanceStart` 延至第 18 分（間隔 13 分） | 第 10 分回可見立刻補齊全 10 支（`[0,5,10,18]`） |
| 裸 `#/attend`（無 `?c=`）已登入教師 | `parseAttendHash` 回 `null`，誤觸發預熱 | `attendPath` 為 `true`，0 次預熱 |
| 0 分後台→0:30 進班→5:00 再進班 | 0:30 誤寫 `pages` 使 5:00 被多擋 30 秒 | 0:30 全略過不寫 `pages`，5:00 準時進班預熱 |

## 原始驗證證據（Node v22.23.2）
- `npx tsx --test tests/classroom-early-warm.test.ts`：11/11 PASS（`targeted.log`）。
- 重跑 Codex 兩支重現腳本（`codex-repro-recheck.log`）：
  - `interleaved-warmup.mjs`：PASS（第 8、16 分皆齊發 10 支）
  - `visibility-interleaved-warmup.mjs`：PASS（`attendanceStartWarmMinutes: [0, 5, 10, 18]`）
- `npm run check`（`npm-check.log`、`npm-check.done` `EXIT=0`）：
  - `npm test`：386/386 PASS（0 fail, 0 skipped）
  - `npm run build`：`版本一致：1.17.8`、`tsc -b && vite build` PASS（3.96s）
  - `npm --prefix functions test`：162/162 PASS（0 fail）
  - `npm run readability:check`：17/17 份 PASS（4864 screens, 0 issues, 0 errors）
- Ubuntu 路徑自查：`grep -nE '/private/tmp|/Users/|/var/folders/' src/warmCallables.ts src/App.tsx tests/classroom-early-warm.test.ts` 0 筆命中；Playwright 支援 `CHROME_PATH`。
- 原始輸出資料夾（無截圖，保存至 2026-12-12）：`/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-05/classroom-early-warm-hydrogen-r2`
