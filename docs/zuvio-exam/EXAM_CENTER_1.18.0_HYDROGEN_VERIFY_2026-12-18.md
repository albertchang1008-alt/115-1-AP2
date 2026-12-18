# 1.18.0 試務中心擴充＋帳號單一視窗：Hydrogen 獨立驗收報告（#100，2026-12-18）

## 給 Claude 的摘要
- 分支 `feature/exam-center`（worktree `.worktrees/exam-center`），基準 `origin/main` `67712f85`，Claude 原頭 `7d45cc31`，Hydrogen 修正提交 `6d84fe92`（＋本報告提交）。
- Mac＋Ubuntu 24.04 非 root（`ubuntu-replay-6d84fe92-1451`）全過：前端 `415/415`、後端 `175/175`、建置與 `version:check` 過、17 份閱讀規範 `17/17`（4864 畫面 0 問題）、`quiz:emulator` 3 階段過、`zuvio-e2e`（14 張）與 `platform-quiz-browser`（57 畫面）過。
- 實測 150 人讀寫表（真實 Firestore Emulator）：正式考 150 人（145 交卷含 1 存檔）`2220R / 1182W`；5 人跨 3 場補考開場＋作答結算 `2127R / 1053W`；開總表 10 次 `10R / 0W`；重建 150×3 `602R / 1W`；匯出 3 班（50×3 各一班）`621R / 3W`（總表、重建與匯出吻合第三節估算；補考自動結算會重寫該場 150 筆 results 須留意）。
- 瀏覽器與匯出：教師 1280 總表／監看／匯出、學生 390 預設／特大／夜間閱讀規範 0 問題、單一視窗 8 情境全過；匯出 `.xlsx`／`.zip` 經 `openpyxl` 與 `unzip -t` 驗證四表／前導 0／中文／防公式注入正常（macOS AppleEvent `-1743` 未獲 GUI 自動化授權，Excel/Numbers 實開留請教師雙擊存證檔）。
- **Hydrogen 自修（4 處）**：①教師結束／自動收卷釋放 `quizLocks`、補考交卷移出 `quizInbox`、`extendStudent` 同步延長鎖；②`platform-quiz.css` 修 `blossom`／`night` 主題按鈕與文字對比（原 1.13–2.77 → 8.58）；③`singleWindow.tsx` 修卸載與 `claimWindow` 失敗監聽競態；④`xlsxWorkbook.ts` 補 ZIP UTF-8 `0x0800` 旗標防中文檔名亂碼，並修補 `platform-quiz-emulator.mjs`（原缺 `email` 與舊期限斷言在 `7d45cc31` 會失敗）。
- **建議 Claude 處理**：①`MakeupMonitor` 缺已答／總題、切出次數、多視窗次數（規格 B.8）；②總表缺考格旁當日點名（規格 A.3）與完成度看板／誠信多視窗欄；③`zuvioImportResults` 未同步更新 `summary_{classId}`；④教師提早結束補考輪時未交卷者 `quizInbox` 仍留至 `deadline`；⑤試題分析表第一欄缺「格式版本」（規格 C.4）及練習交卷類 callable 無後端視窗檢查。
- 證據資料夾：`../課程平台-驗收證據/2026-12-18/exam-center/` 與 `../課程平台-驗收證據/2026-12-18/ubuntu-replay-6d84fe92-1451/`（**截圖與原始輸出保存至 2026-12-25**）。

## 一、環境與全套檢查（Mac＋非 root Ubuntu）
- Mac（Node `v22.23.2`，提交 `6d84fe92`）：
  - `npm run check`：PASS（`npm test` 415/415、`npm run build` ＋ `version:check` 1.18.0 ＋ `check-entry` 88 函式、`npm --prefix functions test` 175/175、`npm run readability:check` 17/17，4864 畫面 0 問題）。
  - `npm run quiz:emulator`：PASS（Phase 1–3 全過）。
  - `node scripts/zuvio-browser-e2e.mjs`：PASS（14 張截圖、`pass: true`）。
  - `node scripts/platform-quiz-browser.mjs`：PASS（57 畫面、`problems: []`）。
- Ubuntu 24.04 x86_64 非 root `runner`（`ubuntu-replay-6d84fe92-1451/summary.txt`）：
  - `00-env`～`12-clean` 全部 13 項 PASS：`06-check-all`（`READABILITY_ALL=1 npm run check`：`415/415`、`175/175`、`17/17` 4864 畫面 0 問題）、`07-readability-hit` PASS、`08-version` PASS、`09-zuvio-e2e` PASS、`10-quiz-emulator` PASS、`11-quiz-browser` PASS、`12-clean` PASS。
- 個人路徑自查：`grep -rnE "/Users/|/private/tmp"` 於本件改動與新增檔皆零命中。
- 分支關係：`codex/learning-events-cost`（`e178f7cf`）經 `git merge-base --is-ancestor e178f7cf 67712f85` 確認已先期併入 `origin/main`，`feature/exam-center` 無未合併衝突點。

## 二、Emulator 實測與 150 人讀寫次數表
1. **原頭提交 `7d45cc31` 實測發現**：`npm run quiz:emulator` 執行失敗（`HttpsError: 名冊缺少學生信箱，無法通知補考`），原因為 `scripts/platform-quiz-emulator.mjs` 舊種子未寫入 `enrollments.email` 欄位，且第 296 行仍斷言補考 `deadline - openedAt === 600000`（1.18.0 已改為開放時段 `windowSeconds` 預設 7200 秒、個人期限依 `startedAt + baseSeconds`）。
2. **新增 1.18.0 Phase 3 真實 Firestore Emulator 驗證（`scripts/platform-quiz-emulator.mjs`）**：
   - 同班 3 場同時開補考（`examCenterMakeup`）＋補考期間開全班第 4 場正式場（`quizSignals` 正常切換，不互斥）。
   - 一人補多份（`SIM010` 自選先補第 2 場）：作答鎖阻擋同時開第 1 場；斷線重整 `quizStart` 續答取回原題序與已存答案；舊視窗 `quizSave` 遭拒絕、新視窗交卷釋放作答鎖、唯一補考者交卷觸發 `closeIfAllDone` 自動結算並移出 `quizInbox`。
   - 個人計時：`deadline - startedAt === 600_000`。
   - 教師中途結束（`quizControl end`）：立即釋放作答鎖，可接續開下一份。
   - 開放時段到期＋`quizExpireDue`：未開始者逾期不能 `quizStart`，已開始未交卷者由 `quizExpireDue` 自動收卷結算並釋放作答鎖。
   - `firestore.rules`：`courses/{c}/quizInbox/{email}` 與 `presence/{uid}` 僅本人可 `get`，他生與教師跨讀、`list` 與客戶端寫入全數被拒。
3. **150 人讀寫次數表**（真實 Firestore Emulator，預熱 `access` 課程／名冊快取後之淨讀寫；原始檔 `rw-150-benchmark.json`）：

| 場景 | 實測 Reads | 實測 Writes | Payload 大小 | 與實作報告第三節估算比對 |
|---|---:|---:|---:|---|
| 150 人一場正式考（145 交卷含 1 存檔＋結算） | 2,220 | 1,182 | — | 含開始／交卷作答鎖（各 +1R/+1W 或 1D）及結算寫入 150 results＋1 份 `summary` |
| 5 人跨 3 場補考：開場（`examCenterMakeup`） | 507 | 27 | — | 每場呼叫 `control()` 重讀 150 人名冊（3×150=450R）＋收件匣 15R/15W＋摘要 3R/3W |
| 5 人跨 3 場補考：作答＋1 存檔＋自動結算 | 1,620 | 1,026 | — | 與第三節差異：3 場各自 `closeIfAllDone -> finish()`，每場重讀 150 sessions 並重寫 150 筆 results（約 450R/150W × 3） |
| 開總表 10 次（`examCenterSummary`） | 10 | 0 | — | 完全符合（固定 1 讀／次） |
| 重建 1 次（150 人 × 3 場，`examCenterRebuild`） | 602 | 1 | — | 吻合估算（150 名冊＋435 results＋15 補考 session 時間＋1 exam＋1 prior） |
| 匯出 3 班（每班 50 人 × 3 場，含分析） | 621 | 3 | 221,802 B | 吻合估算（每班約 50×3＋名冊＋分析＋1 auditLog；3 班合計 217 KB） |
| （補充）單班 150 人 × 3 場匯出（含分析） | 607 | 1 | 193,652 B | 單班 150×3 約 189 KB；推算上限 40 場約 2.5 MB，低於 callable 10 MB 上限 |

## 三、瀏覽器、閱讀規範與單一視窗檢查（合成資料／test 班）
- 檢查腳本產出：`browser-verify-report.json`（所有情境全 PASS）。
- **教師 1280×800**：
  - 成績總表：缺考勾選、補考中、已補考＋時間、全卷空白、只看缺考篩選、重新整理重算、一起開場部分失敗回報均正常（截圖 `teacher-summary-1280.png`）。
  - 補考監看：即時剩餘時間倒數、〔延長 5 分〕、〔結束這一輪並結算〕均正常（截圖 `teacher-monitor-1280.png`）。
  - 班級匯出：一班下載單檔 `.xlsx`、多班下載 `.zip`、日期區間篩選、四張表勾選均正常（截圖 `teacher-export-1280.png`）。
- **學生 390×844（預設／特大／夜間）閱讀規範量測**：
  - 「我的補考」預設＋特大（`minPx: 18 / 23.4`、`issues: 0`，截圖 `student-inbox-390-default.png`、`student-inbox-390-xlarge.png`）。
  - 補考作答預設＋特大（`minPx: 18 / 23.4`、`issues: 0`，截圖 `student-quiz-390-default.png`、`student-quiz-390-xlarge.png`）。
  - 單一視窗遮罩於 `blossom` 預設／特大及 `night` 特大對 `.single-window-mask` 檢查皆 `issues: 0`（截圖 `student-mask-390-default.png`、`student-mask-390-xlarge.png`、`student-mask-390-night.png`）。
- **單一視窗 8 情境**：同瀏覽器雙分頁互相取代與〔改在這裡繼續〕搶回、兩獨立瀏覽器（模擬兩裝置）跨 context 監聽取代、重新整理產生新 `windowId` 且 `windowDisplaced = 0`、QR 簽到頁 `#/attend` 不被遮也不呼叫 `claimWindow`、教師帳號不受管、小考被接管後舊視窗被拒而新視窗續答交卷成功、資訊圖表舊視窗送 `completed` 被後端 `saveLearningBatch` 拒絕而 `answer` 作答事件保留、`features.singleWindow = false` 時行為與 1.17.12 一致（無遮罩、無 `claimWindow`）。

## 四、匯出檔與回歸檢查
- 匯出檔（`C_測試一班_試務匯出_20261218_含個資.xlsx` 與 `C_試務匯出_20261218_含個資.zip`）：
  - `unzip -t` 兩檔壓縮結構均 PASS；修正 `src/xlsxWorkbook.ts` ZIP UTF-8 檔名旗標（`0x0800`）後，多班 `.zip` 內中文檔名解壓正確無亂碼。
  - Python `openpyxl` 實讀四工作表：`成績總表`、`成績明細`、`作答明細`、`試題分析`，學號 `'0012'` 保留前導 0、中文正常、公式注入 `=1+1` 與 `+危險公式名` 皆前加 `'` 轉文字擋下。
  - 限制說明：於本機透過 `osascript` 自動化開啟 Numbers 時遇 macOS `-1743` 未授權自動化權限錯誤，未以 GUI 操作 Excel/Numbers，實際雙擊開啟留待教師確認。
- 回歸：既有單場補考按鈕改走 `quizInbox`（已於 Emulator 與單元測試驗證）；正式場開考／撤回／批次建場、情緒簽到、Zuvio 匯入報表已由 `quiz:emulator`、`zuvio-browser-e2e.mjs` 與 `platform-quiz-browser.mjs` 全數通過驗證。

## 五、自修清單（提交 `6d84fe92 [Antigravity]`）
1. `functions/src/platformQuiz.ts`、`functions/tests/exam-center.test.cjs`：教師手動結束或 `quizExpireDue` 自動收卷時，`finish()` 一併刪除未交卷學生之 `quizLocks`；補考交卷時從 `quizInbox` 移除該場；`extendStudent` 同步延長 `quizLocks.until`。
2. `src/platform-quiz.css`：修正 `.makeup-inbox`、`.single-window-card` 在 `blossom` 預設／`night` 主題下的底色、文字與按鈕對比（原主按鈕白字配 `#0ea5e9` 僅 2.77:1、夜間模式遮罩按鈕 1.13:1 → 改為 `#174d82` 白字 8.58:1 與 `var(--surface)`／`var(--ink)`）。
3. `src/singleWindow.tsx`：加 `mounted`／`active` 清理旗標並依 `claimWindow` 成功才掛 `onSnapshot`，避免元件卸載或初始呼叫失敗時誤判取代或殘留監聽。
4. `src/xlsxWorkbook.ts`、`tests/exam-center.test.ts`：於本地與中央 ZIP 檔頭寫入 UTF-8 旗標 `0x0800`，修正多班匯出 `.zip` 內中文檔名亂碼；補修 `scripts/platform-quiz-emulator.mjs` 並新增 Phase 3。

## 六、偏離規格與建議 Claude 處理項目
1. **補考監看即時表缺少欄位**（規格 B.8）：`ExamCenterTeacher.tsx` 的 `MakeupMonitor` 目前只顯示學號、姓名、狀態、剩餘時間、延長鈕，缺少「已答／總題」、「切出次數」、「多視窗次數」。
2. **總表當日點名與其他頁多視窗欄**（規格 A.3、D.6）：總表缺考格旁未顯示當日點名狀態；完成度看板／作答誠信未顯示 `windowSwitches`。
3. **Zuvio 匯入與總表同步**：`zuvioImportResults` 未同步更新 `examCenter/summary_{classId}`，已建立過總表的班級在匯入新 Zuvio 成績後須手動按〔重新整理〕才會出現。
4. **教師提早結束補考輪的收件匣殘留**：學生交卷時已移出 `quizInbox`；若教師按〔結束這一輪並結算〕而有學生未曾交卷，該生 `quizInbox` 仍會顯示至原 `deadline`（點擊後顯示已結束）。
5. **試題分析表第一欄與練習類視窗檢查**（規格 C.4、D.3）：`buildExportSheets` 的 `試題分析` 首欄為 `場次ID`（無 `格式版本`）；練習交卷類 callable（`submitAttempt` 等）仍僅靠前端遮罩擋下，無後端 `windowIsStale` 檢查。
