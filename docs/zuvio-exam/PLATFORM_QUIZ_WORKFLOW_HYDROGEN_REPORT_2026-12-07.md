# 試務中心小考流程改版 Hydrogen 實作報告（2026-12-07）

## 給 Claude 的摘要

- 分支 `feature/platform-quiz-workflow`（worktree `.worktrees/platform-quiz-workflow`），基準 `origin/main` `@ 314f638d`（1.17.8）。
- 第一段提交 `62e6c5e4`：教師點學生連結改顯示分流入口並核對權限不跳首頁、考卷場次列直入控制頁、依課程／場次重整恢復及返回原入口、分秒限時編輯與未儲存提示、分開唯讀預覽／複製連結／投影 QR、學生登入前後與錯班／未公告／撤回／結束狀態。
- 第二段提交 `8c9feb12`：同卷複選班級批次建場（原子交易、逐班覆寫、`requestId` 冪等、停在 `prepared`）、追加可使用班級（驗證發布名單、次單元可見與測試班隔離，保留原建卷冪等契約）、撤回公告（僅清該場訊號）、未使用場次／考卷硬刪與競態防護、已封存篩選還原與舊報表開啟。
- 檢查 PASS：`npm run check`（`npm test` 390/390、`functions` 165/165、入口 81 支、`readability:check` 17/17 份 4,864 畫面 0 錯）、Emulator 整合 PASS、`platform-quiz-browser.mjs` 57/57（6/6 lifecycle）、路由＋UI＋390px 預設／特大檢查 PASS。個人／macOS 暫存路徑 grep 為 0。
- 偏離／待裁定：無偏離；已開放場次作廢、成績排除與跨班正解公布時點依交辦保留現行行為，列後文待教師裁定。#79（`822a6e88`）尚未併入，共用 4 檔整合點見第四節。
- 抽查項目：① [App.tsx](file:///Users/HHC/Documents/ChatGPT/課程平台1.0/.worktrees/platform-quiz-workflow/src/App.tsx) 教師／學生深連結分流與重整定址；② [PlatformQuizTeacher.tsx](file:///Users/HHC/Documents/ChatGPT/課程平台1.0/.worktrees/platform-quiz-workflow/src/PlatformQuizTeacher.tsx) 分秒編輯、撤回公告與學生入口三鈕；③ [zuvioExams.ts](file:///Users/HHC/Documents/ChatGPT/課程平台1.0/.worktrees/platform-quiz-workflow/functions/src/zuvioExams.ts) `zuvioCreateSittingBatch`／`zuvioAddExamClasses`／`zuvioDeleteSitting`／`zuvioDeleteExam`；④ [platformQuiz.ts](file:///Users/HHC/Documents/ChatGPT/課程平台1.0/.worktrees/platform-quiz-workflow/functions/src/platformQuiz.ts) `withdraw` 與 `quizGet` 狀態錯誤；⑤ 證據截圖 `課程平台-驗收證據/2026-12-07/platform-quiz-workflow/`（保存至 2026-12-14）。

---

## 一、提交與差異範圍

- Worktree：`.worktrees/platform-quiz-workflow`
- 分支：`feature/platform-quiz-workflow`
- 基準：`origin/main` `@ 314f638d`
- 第一段提交：`62e6c5e4` — `Fix platform quiz teacher routing, reload state, and pre-open controls [Antigravity]`
- 第二段提交：`8c9feb12` — `Add batch sittings, class expansion, withdraw, and unused cleanup [Antigravity]`

變更檔案（相對於 `314f638d` 共 17 檔，`+2167 / -162`）：
- 共用與路由：`shared/platformQuiz.ts`
- 前端：`src/App.tsx`、`src/PlatformQuizTeacher.tsx`、`src/PlatformQuizStudent.tsx`、`src/ZuvioExams.tsx`、`src/zuvioApi.ts`、`src/platform-quiz.css`、`src/zuvio-exams.css`
- 後端：`functions/src/platformQuiz.ts`、`functions/src/zuvioExams.ts`、`functions/src/index.ts`、`functions/scripts/check-entry.cjs`
- 測試與腳本：`tests/platform-quiz.test.ts`、`tests/platform-quiz-routes.test.ts`、`tests/platform-quiz-workflow-ui.test.ts`、`functions/tests/zuvio-exams.test.cjs`、`scripts/platform-quiz-emulator.mjs`

## 二、實作重點

### 第一段｜入口及開考流程（`62e6c5e4`）
1. **教師誤開學生網址與重整定址**：`App.tsx` 新增教師版 `quizRoute` 分支導向 `QuizTeacherLinkPage`（呼叫 `quizTeacherGet` 核對教師授權與場次，提供「返回本場管理」與「回到教師後台」）；`hashTab()` 忽略 `?` 後參數，確保 `#zuvio?...` 不會掉回教學總覽，`boot()` 同時識別 `parseQuizHash` 與 `parseTeacherQuizHash` 恢復 `courseId`。
2. **雙向入口與返回定位**：`ZuvioExams.tsx` 平台模式分頁標籤統一為「考卷與場次」，場次列提供「管理本班場次」直入 `PlatformQuizTeacher`，`backOrigin` 區分 `classes`／`exams`／`link`，重整後依 URL 參數恢復對應課程、分頁與場次控制頁。
3. **學生入口分離與預覽**：`PlatformQuizTeacher.tsx` 移除開考前直接導向學生路由的 `<a href={url}>進入小考</a>`，改為分開的「預覽學生等待畫面」（唯讀 `QuizStudentCard` 不呼叫學生作答 API）、「複製學生連結」及「投影 QR」（大 QR + 場次狀態／限時＋複製鈕，無誤導連結）。
4. **首屏與限時**：開考頁首屏顯示班級、考卷、場次、狀態、題數與應考人數；限時以分／秒編輯與呈現（例 `990` 秒顯示 `16 分 30 秒`），未儲存時於欄位旁顯示提示並鎖定公告／開放鈕；應考名冊保持 `<details>` 折疊。
5. **學生端各狀態**：`PlatformQuizStudent.tsx` 與 `platformQuiz.ts` 區分 `prepared`（未公告）、`withdrawnAt`（公告已撤回）、`announced`（等待老師開放）、`open`（開始作答）、`released`/`closing`（小考已結束）及錯班／未入名冊（帳號或班級不符，含「切換帳號」與「回到課程／首頁」）；遇撤回或未開放錯誤時清除過期 `view`，不殘留舊候考畫面。

### 第二段｜同卷多班與誤建清理（`8c9feb12`）
1. **同卷多班批次建場**：`zuvioCreateSittingBatch` 在單一交易先驗證全部班級（屬於考卷且在發布名單、無重複班、平台模式測試／正式分離、`rosterVersion === 2`、總場次 ≤ 30、限時合法）再寫入，任一失敗零寫入；以 `requestId` 記錄於 `batchRequests` 子集合確保重送冪等；每班獨立場次 ID、停在 `prepared`、依新建場次數更新 `zuvioMeta/usage`。UI 提供全選、預設日期／限時套用及逐班覆寫預覽。
2. **追加可使用班級**：`zuvioAddExamClasses` 驗證新班級在發布名單、平台考卷不可混用測試班與正式班、逐一比對考卷所含次單元對新增班級是否可見（錯誤明列班級與次單元），保留原有 `items`／`score`／`sittings` 及 `contentSha256` 原建立請求冪等契約，不重複計入出題次數。
3. **撤回公告**：`quizControl` 新增 `action: 'withdraw'`（限 `state === 'announced' && round === 0`），退回 `prepared` 並寫入 `withdrawnAt`，僅在 `quizSignals/{courseId}_{classId}.sittingId === ref.id` 時刪除訊號，不誤清其他班或同班新場次。
4. **未使用場次與考卷清理**：`zuvioDeleteSitting` 與 `zuvioDeleteExam` 先查無 `results`／`analysis`／`prep`／`previews`／`moods`／`sessions`／`events`，交易內再覆核最新狀態為 `prepared` 且無 `quizSignals` 指向後才硬刪，同時清理 `platformQuizzes` 及其 `monitor`/`private` 子文件、扣減 `zuvioMeta/usage` 計數並於 `zuvioCleanupLog` 留最小操作摘要（不含題目原文或學生個資）。UI 確認框明列受影響場次與班級。
5. **封存篩選與還原**：`Exams` 改呼叫 `listExams(true)` 並提供「進行中／已封存」切換、單卷封存／還原與「查看本卷報表」，已封存考卷仍可開啟明細與歷史報表。

## 三、測試與驗證結果（全為合成資料）

1. `npm run check`（[npm-check.log](file:///Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-07/platform-quiz-workflow/npm-check.log)）：
   - `functions` build + `check-entry.cjs`：81 個後端入口載入通過
   - `npm test`（`tests/*.test.ts`）：**390 / 390 PASS**
   - `npm run build`（`version:check` + `tsc -b` + `vite build`）：**PASS**（`1.17.8`）
   - `npm --prefix functions test`（`functions/tests/*.test.cjs`）：**165 / 165 PASS**（含 `zuvio-exams.test.cjs` 11/11，覆蓋三班批次、原子失敗、冪等重送、追加班級、撤回、刪除競態與封存還原）
   - `npm run readability:check`：**17 / 17 份 PASS**（4,864 畫面，issues 0、staticIssues 0、errors 0）
2. Firestore Emulator 實跑（`firebase emulators:exec --only firestore --project demo-platform-quiz "node scripts/platform-quiz-emulator.mjs"`，[emulator.log](file:///Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-07/platform-quiz-workflow/emulator.log)）：**PASS**（54 人並發、第二段三班建場、追加班級與原建卷重送冪等、撤回公告訊號清除、刪除與公告競態、測試班隔離與使用統計、封存還原與報表讀回）。
3. 瀏覽器專項與閱讀規範（[browser.log](file:///Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-07/platform-quiz-workflow/browser.log)）：
   - `QUIZ_CLOSE_WINDOW_MS=200 node scripts/platform-quiz-browser.mjs`：**57 / 57 畫面 PASS**（0 problems）、**6 / 6 lifecycle PASS**
   - `tests/platform-quiz-routes.test.ts`（390px 預設＋1.3x 特大字級與 ≥44px 按鈕檢查）：**PASS**
   - `tests/platform-quiz-workflow-ui.test.ts`（第二段 UI 與 Zuvio 匯入回歸）：**PASS**
4. Ubuntu 非 root 與路徑自查：本次新增／修改檔案執行 `grep -rnE '/Users/|/private/tmp/'` 結果為 **0 筆命中**（`NO_HARDCODED_PATHS`）；所有瀏覽器測試使用 `CHROME_PATH` fallback 與 `http` 本機暫時埠。

## 四、#79 整合盤點（`feature/polling-to-signals` @ `822a6e88`，目前 `停-等Codex`）

尚未併入 `origin/main`（`314f638d`）。兩案共用 4 支檔案，後續合併整合點如下：
1. `src/App.tsx`：#79 將課堂／情緒／點名輪詢改為 `watchLiveSignal`；本案僅修改 `parseTeacherQuizHash`、`boot()` 課程復原、`quizRoute` 教師分流及課程切換清參數，無訊號訂閱衝突，合併時需保留兩處改動。
2. `src/PlatformQuizTeacher.tsx`：#79 將 `setInterval` 改為 `useVisibleInterval`；本案未改其監看邏輯，僅擴充開考前 UI、分秒編輯與 `withdraw`，合併時在開考前倒數繼續套用 `useVisibleInterval` 即可。
3. `src/PlatformQuizStudent.tsx`：#79 同樣將 `setInterval` 改為 `useVisibleInterval`；本案修改 `QuizRun` 錯誤復原與 `QuizLinkPage` 帳號提示，兩處無邏輯重疊。
4. `functions/src/zuvioExams.ts`：#79 在 `zuvioArchiveExam` 與情緒開關內同步寫入 `liveSignalRef(..., 'mood')`；本案新增 `zuvioCreateSittingBatch`、`zuvioAddExamClasses`、`zuvioDeleteSitting`、`zuvioDeleteExam`，未改動 `zuvioArchiveExam` 與情緒函式，可直接並存。

## 五、待教師裁定政策事項（交 Claude 彙整）

1. **已開放／已有作答場次的作廢與成績排除**：目前保留既有行為（無場次作廢按鈕，已結束場次維持現有成績計算與報表彙總）。需裁定：① 作廢後是否標記 `voided` 並從一般成績／匯出／全班統計排除、僅留稽核紀錄；② 誤建但已有少數學生點入未交卷時，是否允許受控作廢而非硬刪。
2. **同卷跨班答案公布時點**：現行 `finish()` 只要單班場次結束並結算即對該生開放分數與正解／解析。若同卷分多日／多班施考，建議由教師裁定是否採「本人成績照常立即公布，正解與解析延至同卷所有已排定正式場次全數收卷後才開放」，以及若第一班已公布正解後才「追加可使用班級」時應如何處理（例如提示「本卷已公布正解，建議複製新卷」或對新班另控）。

## 六、原始證據位置

- `/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-07/platform-quiz-workflow/`（保存至 **2026-12-14**）：
  - `npm-check.log`、`emulator.log`、`browser.log`
  - `browser/`（`student-390-default.png`、`student-390-xlarge.png`、`teacher-monitor-390.png`、`teacher-crowd-390.png`、`teacher-crowd-1280.png`、`teacher-crowd-1920.png`、`teacher-qr-1920.png`、`summary.json`）
  - `routes/`（`student-error-390-default.png`、`student-error-390-xlarge.png`）
