# 試務中心小考流程改版修補報告（Hydrogen）

## 給 Claude 的摘要
- **狀態**：PASS（Claude 2026-12-08 覆核 3 項阻擋與第 4 項待公告畫面均已修補並通過全套驗證）
- **分支 / 提交**：`feature/platform-quiz-workflow`＠`e4d7dec6`（基準 `origin/main` `314f638d`；前置 `9a9efea3`）
- **修補實作**：① `src/ZuvioExams.tsx` 與 `src/PlatformQuizStudent.tsx` 以後端回傳 `answerMode` 還原場次、未判定前 0 次平台 API、缺 `examId` 舊連結由班級／全部考卷列表找回、不存在顯示「找不到這場小考」＋返回；② `functions/src/zuvioExams.ts` 交易內保護並清理過期 `previews`、交易寫入預覽、`confirm` 缺卷／缺場保護、支援可注入 `{ now }` 時鐘；③ `zuvioCreateSittingBatch` 冪等收據複查考卷＋未封存＋場次與 `platformQuizzes` 存在性，`zuvioDeleteExam` 交易內刪除 `batchRequests` 子集合；④ `src/PlatformQuizTeacher.tsx` `prepared` 只顯示「預覽學生等待畫面」與作答時長，`announced` 才顯示複製連結與投影 QR，`open` 後才顯示實際截止
- **測試結果**：`npm run check` PASS（`tests`: 390/390、`functions`: 167/167、`readability:check`: 17/17 份 PASS、`build` 1.17.8 通過）；`platform-quiz-emulator` PASS（含時鐘過期、預覽vs刪除併發、刪卷刪場批次冪等、無缺索引）；`platform-quiz-browser` PASS（57 畫面、problems=0、lifecycle 6 項=0 殘留）；`tsx --test tests/platform-quiz-routes.test.ts tests/platform-quiz-workflow-ui.test.ts` PASS（2/2，390 預設＋特大皆無溢出）
- **跨平台檢查**：`grep -rnE '/Users/|/private/tmp/'` 修改／新增檔 0 hits；單欄位查詢無需新增 `firestore.indexes.json` 複合索引
- **未驗項目**：非 root Ubuntu Linux GitHub Actions 環境實跑（待 push／PR 時由雲端跑；本機以跨平台 grep + Firebase Firestore Emulator 驗證）
- **抽查建議（5 項）**：
  1. `src/ZuvioExams.tsx`：URL 還原效果、`warmCallables` 閘門、缺 `examId` 找不到時之降級與返回路徑
  2. `functions/src/zuvioExams.ts`：`zuvioDeleteSitting`／`zuvioDeleteExam`／`zuvioImportResults` 交易邊界與 `deps.now` 注入
  3. `functions/src/zuvioExams.ts`：`zuvioCreateSittingBatch` 冪等檢查與 `zuvioDeleteExam` 清理 `batchRequests` 子集合
  4. `src/PlatformQuizTeacher.tsx`：`prepared`／`announced`／`open` 三階段可見欄位與 `QrOverlay` 條件掛載
  5. `tests/platform-quiz-routes.test.ts` 與 `scripts/platform-quiz-emulator.mjs`：覆蓋併發、時鐘過期與 0 次平台 API 斷言

---

## 1. 各項修補與設計說明

### ① 路由恢復與身分判定前 0 次誤打 API（阻擋 1）
- [src/ZuvioExams.tsx](file:///Users/HHC/Documents/ChatGPT/%E8%AA%B2%E7%A8%8B%E5%B9%B3%E5%8F%B01.0/.worktrees/platform-quiz-workflow/src/ZuvioExams.tsx)：
  - 當 URL hash 帶 `sittingId` 還原且尚無 `activeSitting.row` 時，先由 `api.getExam(examId)`（有 `examId`）或依序 `api.listClassExams(classId)`、`api.listExams(true)`（無 `examId` 舊連結）找回場次與考卷。
  - `resolvingActiveSitting` 期間顯示「讀取場次…」，未取回明確 `answerMode === 'platform'` 前不掛載 `PlatformQuizTeacher`；找不到或請求失敗時顯示「找不到這場小考」並提供返回（「← 班級列表」／「← 小考列表」）與「重新檢查」按鈕。
  - `showingZuvioClassRow` 同時涵蓋 `classes` 與 `exams` 兩個分頁（不再限定只在 `classes` 分頁）。
  - `warmCallables(..., 'quiz-class', ...)` 改為在進入非平台場次／解析中或該班無任何平台考卷時不執行，確保舊 Zuvio 場次 0 次平台小考 API（包含 `:warm`）。
- [src/PlatformQuizStudent.tsx](file:///Users/HHC/Documents/ChatGPT/%E8%AA%B2%E7%A8%8B%E5%B9%B0%E5%8F%B01.0/.worktrees/platform-quiz-workflow/src/PlatformQuizStudent.tsx)：
  - `QuizLinkPage` 在 `!signedIn && loading` 時顯示「正在確認登入身分…」，避免教師身分載入途中閃現學生登入畫面或觸發學生端 API。

### ② Zuvio 匯入預覽交易保護與過期清理（阻擋 2）
- [functions/src/zuvioExams.ts](file:///Users/HHC/Documents/ChatGPT/%E8%AA%B2%E7%A8%8B%E5%B9%B0%E5%B9%B3%E5%8F%B01.0/.worktrees/platform-quiz-workflow/functions/src/zuvioExams.ts)：
  - `createZuvioHandlers` 新增可選第 4 參數 `deps: { now?: () => number } = {}`（`nowMs = () => (deps.now ? deps.now() : Date.now())`），保留原 3 參數簽名向下相容。
  - `zuvioImportResults` 預覽建立（`confirm !== true`）改在 Firestore 交易內寫入 `previews/{previewId}`：交易內重讀 `examRef`，驗證考卷存在、未封存、非 `platform`、場次仍在且 `baseRevision` 未變，徹底消滅「預覽寫檔 vs 刪場／刪卷」競態。
  - `zuvioImportResults` 匯入確認（`confirm === true`）在交易內檢查 `if (!es.exists) fail('找不到考卷，成績無法匯入')` 與 `if (!cur) fail('找不到場次，成績無法匯入')`，取代原本 `es.data()!` 的空指標崩潰。
  - `zuvioDeleteSitting` 在交易內查詢 `ref.collection('previews').where('sittingId', '==', sittingId)`：若存在未過期預覽（`!((doc.data()?.expiresAt ?? 0) < now)`），拒絕並回傳 `'有進行中的成績匯入預覽，請完成匯入或等預覽失效後再刪除'`；已過期預覽於同一交易內刪除。
  - `zuvioDeleteExam` 在交易內讀取 `ref.collection('previews')`（全考卷），同樣拒絕未過期預覽並於同一交易刪除已過期預覽。
- **索引確認**：`previews.where('sittingId', '==', sittingId)` 僅使用單欄位等值條件，`previews` 與 `batchRequests` 整集合掃描亦無複合條件；Firestore Emulator 實跑通過，無須於 `firestore.indexes.json` 新增複合索引。

### ③ 批次建場冪等路徑與 `batchRequests` 清理策略（阻擋 3）
- `zuvioCreateSittingBatch` 命中同 `requestId` 收據時，在交易內驗證：
  1. `stored.payloadSha === payloadSha`（不一致回 `'批次請求識別碼已被使用'`）。
  2. `!stored.invalidated`、考卷文件存在（`s.exists`）、未封存（`!s.data()?.archived`）。
  3. 收據內所有 `stored.sittings` 仍存在於 `currentExam.sittings`；若 `answerMode === 'platform'`，並以 `tx.get` 逐一驗證 `courses/{courseId}/platformQuizzes/{sittingId}` 控制文件仍存在。任一不成立即拒絕 `'這批場次已被刪除或考卷已不存在，請重新建立'`。
- **`batchRequests` 清理選擇（刪除整卷即清除子集合）**：
  - `zuvioDeleteExam` 選擇在**同一交易內直接刪除** `ref.collection('batchRequests')` 全數文件，而非寫入 `invalidated: true`：原因是考卷本體將被刪除，清除其子集合可避免在已不存在的考卷路徑下留存孤兒文件（並減少後續管理負擔）；同時 `zuvioCreateSittingBatch` 亦防禦性檢查 `stored.invalidated` 與考卷／場次存在性，確保單場刪除（`zuvioDeleteSitting` 不需改動 `batchRequests`）或整卷刪除後重送 `requestId` 皆一致拒絕。

### ④ 待公告與公告後畫面階段分離
- [src/PlatformQuizTeacher.tsx](file:///Users/HHC/Documents/ChatGPT/%E8%AA%B2%E7%A8%8B%E5%B9%B0%E5%8F%B01.0/.worktrees/platform-quiz-workflow/src/PlatformQuizTeacher.tsx)：
  - `state === 'prepared'`：只顯示「公告給學生」、作答限時編輯／`作答時長：...` 與「預覽學生等待畫面」，不顯示「現在開放將於…」、不顯示「複製學生連結」與「投影 QR」。
  - `state === 'announced'`：顯示「開放作答」、「撤回公告」、`作答時長：...（開放作答後顯示實際截止）`、「複製學生連結」與「投影 QR」，`QrOverlay` 亦僅於 `state === 'announced' && bigQr` 掛載。
  - `state === 'open'`：進入監考畫面後才顯示實際截止時間（`剩餘・...截止`）。

---

## 2. 驗證結果（均於最後一次改檔後重新執行）

| 檢查項目 | 指令 | 結果 | 關鍵數據 |
|---|---|---|---|
| 完整檢查套件 | `npm run check` | PASS | 前端 test **390/390**、functions test **167/167**、`build`（`1.17.8`、`tsc -b`、`vite build`）通過、`readability:check` **17/17 份教材 PASS** |
| Firestore Emulator 專項 | `firebase emulators:exec --only firestore --project demo-platform-quiz "node scripts/platform-quiz-emulator.mjs"` | PASS | `PASS phase-2 emulator checks: 3-class batch, add classes, withdraw, delete race, test isolation, archive restore`；含時鐘注入預覽過期、預覽vs刪場併發、刪場刪卷批次冪等，無缺少索引錯誤 |
| 瀏覽器矩陣與生命週期 | `QUIZ_CLOSE_WINDOW_MS=200 node scripts/platform-quiz-browser.mjs --out ...` | PASS | `measuredScreens: 57`、`problems: []`、`lifecycle` 6 項檢核（`newCalls=0`、`newSubscriptions=0`、`active=0`） |
| 路由與工作流 UI 專項 | `npx tsx --test tests/platform-quiz-routes.test.ts tests/platform-quiz-workflow-ui.test.ts` | PASS | **2/2** 通過；含 teacher auth loading、4 組合 0 次平台 API（含 `:warm`）、缺 `examId` 還原與不存在場次返回、`prepared`/`announced`/`open` 階段欄位、390 預設與特大（`--font-scale: 1.3`）無溢出 |
| 硬編碼路徑自查 | `grep -rnE '/Users/\|/private/tmp/' ...` | PASS | 8 個修補／測試檔案 **0 hits** |

---

## 3. 變更檔案與證據位置

- **修改檔案（7 檔）**：
  - `functions/src/zuvioExams.ts`
  - `functions/tests/zuvio-exams.test.cjs`
  - `scripts/platform-quiz-emulator.mjs`
  - `src/PlatformQuizStudent.tsx`
  - `src/PlatformQuizTeacher.tsx`
  - `src/ZuvioExams.tsx`
  - `tests/platform-quiz-routes.test.ts`
- **本機未追蹤檔說明**：worktree 內另有既有的 `docs/zuvio-exam/PLATFORM_QUIZ_WORKFLOW_CODEX_VERIFY_2026-12-07.md`（Codex 前置驗證紀錄），本次未觸動亦未納入提交。
- **原始證據位置（保存至 `2026-12-15`）**：
  - `/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-08/platform-quiz-workflow-fix/`
    - `npm-check.log`、`emulator.log`、`browser.log`、`tsx-specs.log`
    - `browser/`（`summary.json` 與 7 張截圖存證）
    - `routes/`（`prepare-390-default.png`、`prepare-390-xlarge.png`、`student-error-390-default.png`、`student-error-390-xlarge.png`）
