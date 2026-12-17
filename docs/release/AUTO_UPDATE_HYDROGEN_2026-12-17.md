# #99 學生端安全自動更新實作與審查補修報告

日期：2026-12-17（CST）｜對象：Antigravity（Gemini 4 Hydrogen）｜工作分支：`feature/student-nav-batch1`（worktree `.worktrees/student-nav`）

## 給 Claude 的摘要

1. **結論**：**PASS**。已完成 #99 全部功能與「Claude 審查補修（12/17 12:05）」A–E，最後一次 `npm run check` 全綠（`2026-12-17 12:54:45 CST`）。
2. **異動檔案（僅前端與測試／文件）**：新增 `src/autoUpdate.ts`、`tests/auto-update.test.ts`、`tests/fixtures/auto-update.tsx`、`docs/release/AUTO_UPDATE_HYDROGEN_2026-12-17.md`；修改 `src/UpdateBanner.tsx`、`src/updateActivity.ts`、`src/update-banner.css`、`src/EventBatcher.ts`、`src/LearningBridge.ts`、`src/Student.tsx`、`src/ReflectionPage.tsx`、`src/PlatformQuizStudent.tsx`、`src/Attendance.tsx`、`src/ZuvioMoodCard.tsx`、`public/guide/index.html`、`tests/preview.test.ts`。
3. **驗證數字**：`npm test` **409/409 PASS**（含 `tests/auto-update.test.ts` 6/6、`tests/update-banner.test.ts` 4/4、`tests/update-banner-browser.test.ts` 1/1、`tests/function-costs.test.ts` 30/30）；`npm run build` PASS（`1.17.11`，3.46s）；`functions test` **172/172 PASS**；`readability:check` **17/17（4864 畫面，0 問題）**。
4. **審查補修落實**：(A) 已存進 `localStorage` 的待送紀錄（被拒／他課／他帳號）不卡死更新，僅「只存記憶體 volatile／`setItem` 失敗」才阻擋；更新前最多試送一次，失敗後 20 次 DOM 變動與 `focusout` 皆不再呼叫 `submitAttempt`，僅於切回前景／連線／再進白名單且間隔 ≥60s 才重試；(B) `saveLearningEvents` 回「教材版本已更新」與頁面載入逾 6 小時切回前景皆於白名單安全重載且不顯示「已更新到最新版」；(C) 使用說明已改為「把程式完全關掉」。
5. **抽查建議**：① `src/UpdateBanner.tsx` `pickReloadPlan` 與 60 秒節流狀態機；② `src/EventBatcher.ts` `volatileQueues` + read-back 檢查；③ `src/Student.tsx` `volatileAttemptsRef` 與 `flushPendingAttempts`；④ `src/LearningBridge.ts` + `src/updateActivity.ts` 過期課程與 `useWhitelistedStaleCourse`；⑤ `tests/preview.test.ts` `flushPendingAttempts` 正則配合重構微調。

---

## 一、學生可輸入頁面 `useUpdateProtection` 盤點表

| 元件／頁面 | 位置 | 原先是否有鎖 | 處置與鎖定條件 |
| --- | --- | --- | --- |
| 測驗作答 / 預覽測驗 (`Quiz`) | `src/Student.tsx` | 有 | 維持 `useUpdateProtection(taking)` |
| 抽題練習 (`PracticeSession`) | `src/PracticeModes.tsx` | 有 | 維持 `useUpdateProtection(rows.length > 0 && (!result \|\| busy))` |
| 閃卡 (`Flashcards`) | `src/PracticeModes.tsx` | 有 | 維持 `useUpdateProtection(!!q)` |
| 單元錯題複習 / 綜合練習 | `src/MixedPractice.tsx` + `src/PracticeModes.tsx` | 沿用（勾選即時存 `localStorage`） | 進入作答後沿用 `PracticeSession` / `Flashcards` 的 `useUpdateProtection` |
| 正式評量 (`StudentAssessments`) | `src/Assessments.tsx` | 有 | 維持 `useUpdateProtection(current?.session?.state === 'active' \|\| busy)` |
| 課堂即時互動 (`StudentInteraction`) | `src/ClassroomInteraction.tsx` | 有 | 維持 `useUpdateProtection(state.round?.status === 'open' && !state.submitted)` |
| 開放式反思 (`ReflectionPage`) | `src/ReflectionPage.tsx` | **缺** | **已補**：`useUpdateProtection(!readOnly && (busy \|\| changed.current \|\| Object.values(answers).some((v) => v.length > 0)))` |
| 平台小考 (`QuizRun` / `QuizLinkPage`) | `src/PlatformQuizStudent.tsx` | **缺** | **已補**（置於早退前以守 Hook 順序）：`useUpdateProtection(Boolean(busy \|\| saving \|\| confirming \|\| taking \|\| (view && screen === 'mood')))` |
| 課堂點名 (`AttendPage`、`AttendanceBanner`) | `src/Attendance.tsx` | **缺** | **已補**：`AttendPage` 保護 `state.kind === 'sending' \|\| code.length > 0`；`AttendanceBanner` 置於 `if (!enabled) return null` 前保護 `Boolean(enabled && (busy \|\| code.length > 0))` |
| 課前／課後情緒快篩 (`ZuvioMoodOverlay`) | `src/ZuvioMoodCard.tsx` | **缺** | **已補**：`useUpdateProtection(Boolean(prompt.active && prompt.sittingId && !done))` |
| 教材閱讀 / YouTube (`HtmlMaterial` / `Youtube`) | `src/Player.tsx` | 無文字輸入 | 非白名單頁一律不自動重載；無平台表單輸入，`HtmlMaterial` 由 `EventBatcher` 持久化學習事件 |

---

## 二、白名單、安全檢查與審查補修細節

### 1. 白名單與非白名單行為
- `Student.tsx` 僅在 `!preview && !api.preview && !activityId && !activity && !taking` 時呼叫 `useAutoUpdateWhitelist(true, course.id)`（即僅學生端課程首頁與單元頁四分頁）。
- 測驗、閃卡、錯題、綜合練習、反思、教材閱讀／影片、平台小考、課堂互動、點名頁、登入頁、教師後台、教師預覽模式均為非白名單，永遠不自動重載；教師後台與作答頁維持既有橫幅提示（保護中為「平台已更新，交卷後再載入新版」，非作答中為「平台已更新，點這裡載入新版」）。
- 進白名單頁時觸發 `checker.check()`（沿用 `VERSION_CHECK.throttleMs = 60_000` 節流，不新增 Firestore 讀取）。

### 2. 更新前確認與「只存記憶體 volatile」判定（補修 A）
- **`EventBatcher.ts`**：`persist()` 改以 `localStorage.setItem` + `localStorage.getItem` 讀回比對確認真正寫入；僅當 `queue.length > 0` 且寫入失敗／讀回不符時標記 `isVolatile = true` 並加入 `volatileEventQueues`（`hasVolatileEventBatches()`）。已有確實寫入 `localStorage` 的事件（含離線待送／`held`）不阻擋重載，重載後由既有佇列續送。
- **`Student.tsx`**：`submit()` 與共用 `flushPendingAttempts(silent)` 最多嘗試送出本課程 `pending(uid)` 一次，且永不刪除遭拒紀錄；其他課程 (`a.courseId !== course.id`) 與其他帳號 (`pending-v1:otherUid`) 不送、不刪、不阻擋；唯獨 `enqueue` 寫入 `localStorage` 失敗／讀回缺漏且雲端未接收時記於 `volatileAttemptsRef`，該批尚未寫入本機時回傳 `false` 阻擋重載。
- **`UpdateBanner.tsx`**：
  - 前置檢查：`whitelisted`、`!active`、`!document.hidden`、`navigator.onLine !== false`、`pickReloadPlan()` 可執行、`!hasBlockingUiState(document)`（開著 `dialog[open]` / `[role="dialog"]` / `.modalshade` / `.settings-shade`，或聚焦／非空之文字輸入與 `contenteditable`；不誤擋 `checkbox`／按鈕）。
  - 失敗節流：一旦預先同步回傳 `false`（`syncFailedRef = true` / `autoBlockedRef = true`），`MutationObserver`、`focusout`、`input`、`change` 與一般 `effect` 直接返回，不再呼叫 `submitAttempt`；僅在 `foreground`、`online`、`whitelist-enter` 且距離上次嘗試 `>= 60_000ms` 時重試一次。若 60 秒內已成功確認一次但遭 UI 狀態延後，解開 UI 鎖時直接確認無 volatile 紀錄即可重載，不重複重送。

### 3. 版本控制與雙向保護（含降版還原）
- `src/autoUpdate.ts` 以 `sessionStorage` 記錄 `from->to`（`platform-auto-update-tried`）與剛完成目標版（`platform-auto-update-updated-target`），全部包 `try/catch` 並做寫後讀回檢查；`sessionStorage` 不可用時退回手動橫幅。
- 重載為新（或降版還原）版本且 `consumeAutoUpdatedTarget(VERSION)` 命中時，顯示 3 秒「已更新到最新版」（`role="status"`、`aria-live="polite"`、18px × `--font-scale`）；重載後若仍是舊版不重複重載並顯示手動橫幅。

### 4. 第 8 項／審查補修 B：課程發布後的舊頁面處置
- **現況查證結果**：
  - `functions/src/index.ts:303` (`publishCourse`) 會寫入 `liveSignals/{courseId}_course`，且 `firestore.rules:91-95` 允許修課學生讀取該訊號；但 `src/App.tsx:266-309` 僅在 `teachingConsole || classroomInteraction` 開啟時才訂閱 `liveSignals/course` 並呼叫 `getClassroomCourse`，且 `functions/src/teaching.ts:688` 對兩者皆關閉的課程直接回 `permission-denied`（`getPublished` 亦限教師）。AP2 目前兩者皆關，故已開著的學生分頁不會拿到新版 `course` 與新 `materialVersion`。
- **採用方案（依審查補修 B，不動後端）**：
  1. `LearningBridge.ts` 攔截 `saveLearningEvents` 回傳訊息包含「教材版本已更新」時呼叫 `markCourseMaterialStale(context.courseId)`（即使在關閉頁面 `close()` 的最後 flush 亦能標記）；回到對應課程白名單頁且安全時自動重載 1 次（`useWhitelistedStaleCourse()` 回傳課程 ID 以正確偵測跨課切換），不顯示「已更新到最新版」，同分頁同課程以 `sessionStorage`（`platform-auto-update-stale-courses`）限制最多 1 次。
  2. `UpdateBanner.tsx` 記錄載入時間（`loadedAtRef`），若頁面載入已滿 6 小時（`PAGE_MAX_AGE_MS = 21_600_000`）且曾切往背景後切回前景並位於／回到白名單頁，安全重載 1 次，同樣不顯示「已更新到最新版」，以 `sessionStorage`（`platform-auto-update-aged-at`）限制每 6 小時最多 1 次。
  3. 兩者與 `version` 更新共用 `pickReloadPlan()` 優先順序與各別 `sessionStorage` 次數限制，重載後重設記憶體內狀態，不會與版本更新互相觸發迴圈。
- **後續若欲無重載即時同步新課程（僅記錄選項交 Claude）**：
  - **選項 1（建議，改動極小）**：開放 `getClassroomCourse`（或另開學生可呼之 `getStudentCourse`）供修課學生讀取，並由既有 `liveSignals/course` 觸發，僅在教師真正按「更新到學生端」時產生讀取（平時 0 讀取）。
  - **選項 2（純前端，讀取量高，不採行）**：改為一律聽 `liveSignals/course` 後呼叫 `bootstrap`；每次發布會讓所有在線學生重跑完整 `bootstrap`（寫入 `profiles` + 查 `enrollments`／`roster`／全課程讀取）。

### 5. 使用說明更新（第 9 項 + 補修 C）
- 修改 `public/guide/index.html` `#step-2` 第 25 行（保留原本 5 個 `<li>`）：改為說明回到課程首頁或單元頁會自動載入新版，並將既有錯字「把課序完全關掉」修正為「把程式完全關掉」（全文 `grep` 檢查僅此一處）。

---

## 三、完整檢查與截圖證據

- **最終 `npm run check`（`2026-12-17 12:32:12 CST` ~ `12:54:45 CST`，exit 0）**：
  - `npm test`：**409/409 PASS**（`279878.99ms`；含 `tests/auto-update.test.ts` 6/6、`tests/function-costs.test.ts` 30/30、`tests/preview.test.ts`、`tests/update-banner.test.ts` 4/4、`tests/update-banner-browser.test.ts` 1/1、`tests/guide-react.test.ts` 1/1、`tests/platform-quiz-routes.test.ts`、`tests/student-nav-batch1.test.ts` 5/5）
  - `npm run build`：**PASS**（`version:check` 1.17.11、`tsc -b` + `vite build` 3.46s，1702 modules）
  - `npm --prefix functions test`：**172/172 PASS**（`1503.06ms`）
  - `npm run readability:check`：**17/17 PASS**（4864 screens、0 issues、0 staticIssues、0 errors）
- **Linux/非本機路徑檢查**：`grep -rnE "/private/tmp|/Users/|homedir"` 於全部新增／修改程式與測試檔輸出 `PATH_CHECK_CLEAN`（無寫死本機路徑）。
- **390px 截圖存證**（`/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-17/auto-update/`，保留 7 天至 `2026-12-24`）：
  - `updated-390-default.png`、`updated-390-xlarge.png`：「已更新到最新版」置頂橫幅於 1x／1.3x 字級清晰可讀、無裁切無水平溢位、推開下方頁面不遮擋。
  - `fallback-390-default.png`、`fallback-390-xlarge.png`：「平台已更新，點這裡載入新版」與關閉鈕於 1x／1.3x 皆單行完整呈現、點擊高度 ≥44px、無水平溢位。

## 四、未驗之處

1. 未連接真實線上 Firebase 專案、真實教師按「更新到學生端」跨視窗通知與真實 Chrome / Safari「加到主畫面」獨立 PWA 視窗之實機重載行為（瀏覽器測試以本機 HTTP 伺服器模擬多個 `version` bundle、`localStorage` 配額失敗及偽造時間時鐘完成驗證）。
2. 未於 GitHub Actions Ubuntu Linux 環境實跑本次新增的 Playwright 測試（已以路徑 grep 確認無 `/Users/` 或 `/private/tmp` 寫死且支援系統 Playwright Chromium 回退，待 Claude／CI 於雲端 Linux 實跑）。

## 五、測試穩定性返修（12/17 下午）

- **補丁 commit**：`4684a61d`（於 `649421fd` 之後獨立提交，無改動 `src/`、後端、規則與版號）。
- **異動內容**（`git apply` 套用 `docs/release/student-nav-test-race-fix.patch`，僅 3 檔）：
  1. `tests/student-nav-batch1.test.ts`：先等待「資訊圖表」分頁選取完成再檢查空白頁狀態，避免只換 hash 時讀到前一頁殘留節點。
  2. `tests/auto-update.test.ts`：改以 `waitForCount` 輪詢伺服器實際收到的 `/version.json` 請求次數，消除假時鐘推進與非同步 HTTP 請求間的競態。
  3. `public/guide/index.html` 與 `tests/auto-update.test.ts`：將說明文字改回「把**課序**完全關掉」（「課序」為平台名稱，並非錯字）並同步調整測試斷言。
- **最後一次驗證結果**：
  - `npx tsx --test tests/auto-update.test.ts tests/student-nav-batch1.test.ts` 連續執行 **5 次全數通過**（每次 11/11 PASS，耗時 14.38s–15.10s）。
  - `npm run check`（`2026-12-17 14:59:09 CST` ~ `15:21:48 CST`，exit 0）：`npm test` **409/409 PASS**（`278076.59ms`）、`npm run build` **PASS**（`version:check` `1.17.11`，`vite build` `3.63s`）、`npm --prefix functions test` **172/172 PASS**（`1440.30ms`）、`npm run readability:check` **17/17 PASS**（4864 畫面、0 問題）。
