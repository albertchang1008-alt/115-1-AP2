# 小考考完簽到與不在場警示：後端小修＋第二段「畫面」報告（#108）

> 截圖保存至 2027-01-08（repo 外證據夾 `課程平台-驗收證據/2027-01-01/quiz-post-exam-signin/`）。

## 給 Claude 的摘要
- 分支：`feature/quiz-post-exam-signin`（基底 `f9c025ab`，worktree `.worktrees/quiz-post-exam-signin`）；未動 `feature/release-1.22.1` 與 `main`，未 push／合併／部署／改版號。
- 兩段提交：①後端 3 點小修（單獨 commit）`d046b4e3`；②第二段畫面 `adbe138f`；③畫面返修 3 點（不透明視窗＋預設收合、`postExamSignin` 不重複跳、清單伺服器校正時間）見本次 commit。
- 畫面返修結果：`functions build` PASS（115）、`functions test` **231/231 PASS**、`npm test` 首輪 532/533（新 fixture hash 與 `Date.now` mock 誤傷已修），重跑 `quiz-presence-browser.test.ts` **1/1** 與 `quiz-presence.test.ts` **7/7 PASS**；`npm run build` PASS（1.22.1，修正 `zuvioApi.ts` 區域變數遮蔽）、`readability:check` **17/17 PASS**（4864 screens、0 issues）、`quiz:emulator` PASS、`quiz-presence-emulator.mjs` PASS（55 人 120 讀 4 寫）。
- 返修截圖：`/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2027-01-01/quiz-post-exam-signin-fix/`（保存至 2027-01-08），已目視 6 張（1366×768 視窗／對照收合／對照展開，預設與特大）。
- 後端 3 點小修全數完成並補測試：①比對加 8 秒逾時（`runPresenceMatchWithTimeout`）＋`matchStartedAt` 防晚到覆蓋較新結果＋`finish()` 失敗／逾時寫 `failed`；②關閉點名功能後仍維持 `absentIds` 遮蔽（含處方籤 5 入口）且已有比對資料仍可讀取／標記／取消；③原文重存保留 `noteAuto`。
- 畫面完成：`src/PlatformQuizStudent.tsx`（提示行、`signed_waiting_close` 改寫、31s 單次重查）、`src/AttendanceAdmin.tsx`（匯出重用 `LiveView`）、`src/PlatformQuizTeacher.tsx`（收卷視窗預設遮名／1 分鐘／連按防重／別班錯誤、簽到對照表、備註變更才送與失敗保留、班級清單紅灰中性警示＋實際開考日＋取消不採計）、`src/ExamCenterTeacher.tsx`（未到場＋待確認標記）、`src/ZuvioExams.tsx`（報表排除註記＋試題分析含未到場註記）、`src/App.tsx`、`src/platform-quiz.css`、`src/zuvio-exams.css`（分頁不直排拆字）。
- 檢查結果：`functions build` PASS（115 函式）、`functions test` **230/230 PASS**、`npm test` **532/532 PASS**、`npm run build` PASS（1.22.1）、`npm run readability:check` **17/17 PASS**（4864 screens、0 issues）、`npm run quiz:emulator` PASS、`quiz-presence-emulator.mjs` PASS（55 人 120 讀 4 寫）。
- 偏離與未執行：①`markPresence` 改直接用回傳 `{ presence, summary }` 更新狀態，省 1 次重讀；②真實手機實點與 Microsoft Excel 實開匯出檔留教師驗收；③自動收卷（`quizExpireDue`）與關頁重整跨瀏覽器真機未另錄，但 `finish()` 共用同一條比對與逾時路徑。
- 抽查建議（最多 5 項）：
  1. `functions/src/quizPresence.ts`：`runPresenceMatchWithTimeout`、`markPresenceFailed`、`matchStartedAt` 防覆蓋與關閉點名仍可讀取／取消。
  2. `functions/src/platformQuiz.ts`：`quizGet` 在 `pending`／`waiting_signin` 時查詢進行中點名回 `signed_waiting_close`（未完成點名仍不給分數）。
  3. `src/PlatformQuizTeacher.tsx`：`PresenceModal`（預設遮名、1 分鐘、連按鎖、重開撤銷確認提醒）、`PresencePanel`（`PresenceNoteInput` 變更才送與失敗保留文字）。
  4. `src/AttendanceAdmin.tsx` 匯出重用的 `LiveView` 與 `ZuvioExams.tsx` 報表／試題分析註記。
  5. 證據截圖（`1366×768`／`390×844` 預設與特大）。

---

## 一、後端小修（commit `d046b4e3`）

| 審查項目 | 修改位置 | 測試證據 |
|---|---|---|
| 1. 比對 8 秒逾時不拖住回應、寫 `failed`、晚到不覆蓋較新比對 | `shared/quizPresence.ts`（`PRESENCE_MATCH_TIMEOUT_MS`、`matchStartedAt`）、`functions/src/quizPresence.ts`（`runPresenceMatchWithTimeout`、短限時 `markPresenceFailed`）、`platformQuiz.ts`、`zuvioExams.ts` | `functions/tests/quiz-presence.test.cjs` 情境 8（8a 收卷直接失敗、8b 收卷 50ms 逾時 <1s 回應、8c 晚到 `matchStartedAt` 被略過） |
| 2. 關閉點名功能後不在場仍遮蔽（含處方籤）、教師仍可讀與取消 | `shared/quizPresence.ts`（`presenceStudentBlock` 先判 `absentIds`）、`shared/platformQuiz.ts`（`resultVisible`）、`functions/src/prescription.ts`（5 入口移除 `attendance === true` 閘門）、`functions/src/quizPresence.ts` | `tests/quiz-presence.test.ts`、`functions/tests/quiz-presence.test.cjs` 情境 9 |
| 3. 自動備註原文重存保留 `noteAuto` | `shared/quizPresence.ts`（`applyPresenceMark` 只在 `trimmed !== curNote` 時改 `noteAuto`） | `tests/quiz-presence.test.ts`、`functions/tests/quiz-presence.test.cjs` 情境 9 |

## 二、所有讀取 `results` 之處與處理方式（維持不變）

| 檔案／函式 | 處理方式 |
|---|---|
| `functions/src/platformQuiz.ts` `finish()` | `results` 與 `analysis` 保留全部；`summary` 帶 `pa`/`pp`；`sittings[].results.matched/average` 排除 `absentIds`；`meta.date` 用實際開考日。 |
| `functions/src/examCenter.ts` `examCenterSummary` | 維持 1 讀，依 `pa`/`pp` 顯示未到場／待確認。 |
| `functions/src/examCenter.ts` `examCenterRebuild` | 平台場讀 `platformQuizzes/{s.id}` 套用 `absentIds`/`pendingIds` 並以實際開考日重算 `dayAbsent`。 |
| `functions/src/examCenter.ts` `examCenterExport` | 平台場讀 `presence/current`；採計分數留空註明「未到場」、保留原始分數、末尾加簽到／在場確認／備註／原始分數／未到場次數。 |
| `functions/src/zuvioExams.ts` `zuvioListExams` | 帶 `classId` 時附 `s.presence` 摘要（0 額外讀取）。 |
| `functions/src/zuvioExams.ts` `zuvioReport` | 統計／平均／分布／情緒／考前分析排除不在場；試題分析保留全部；回傳 `excludedByPresenceCount` 與 `analysisIncludesAbsent: true`。 |
| `functions/src/zuvioExams.ts` `zuvioCareList` | 排除不在場者分數／百分比（含歷史場），標 `presenceAbsent: true`。 |
| `functions/src/zuvioExams.ts` `zuvioExportCsv` | `itemAnalysis` 保留全部；`researchAnon`/`researchNamed` 不在場列留空並於末尾加「未到場」欄。 |

## 三、規格第 7 節逐項結果（最新）

| # | 項目 | 結果 | 證據／備註 |
|---|---|---|---|
| 1 | 護527 12/31 情境（7 未簽 → 重開 1 分 6 補簽 → 1 待確認、6 考完才簽到） | PASS | `quiz-presence.test.cjs` 情境 1、`quiz-presence-emulator.mjs` |
| 2 | 考前沒點名：要求簽到／新開點名／不逐人標紅 | PASS | `quiz-presence.test.cjs` 情境 2、`class-list-390-default.png` |
| 3 | 開考前 29.5 分、收卷後 44 分採計；61 分不採計 | PASS | `tests/quiz-presence.test.ts` |
| 4 | 收卷與點名結束比對失敗／逾時：全部正常 | PASS | `quiz-presence.test.cjs` 情境 7、8（8a 失敗、8b 逾時、8c 防舊覆蓋） |
| 5 | 自動收卷、關頁重整、連按、別班點名進行中 | 部分 PASS（連按／別班／視窗實測 PASS；自動收卷／關頁真機未執行） | `tests/quiz-presence-browser.test.ts` 驗證連按防重 (`reopenCount === 1`)、別班進行中錯誤顯示、`LiveView` 重用；`quizExpireDue` 自動收卷共用 `finish()` 路徑未單獨做瀏覽器實測 |
| 6 | 補考後時間範圍與標記不變；補考者不列入 | PASS | `quiz-presence.test.cjs` 情境 5 |
| 7 | 標記、備註在重算成績、重開點名後仍在 | PASS | `tests/quiz-presence.test.ts`、`quiz-presence.test.cjs` 情境 3/4/9 |
| 8 | 〔不在場〕各處排除；〔取消不採計〕恢復、清自動備註、留自寫備註 | PASS | `quiz-presence.test.cjs` 情境 3/4/9、`quiz-presence-emulator.mjs`、`quiz-presence-browser.test.ts` |
| 9 | 待確認與不在場學生直呼任何後端皆拿不到分數、正解、詳解 | PASS | `quizGet`、`prescriptionOpen`/`Get`/`List`/`Copied`/`Submit`（含關閉點名功能後仍擋不在場） |
| 10 | 沒點名、按稍後、滿 10 分鐘、比對失敗、逾時 30 秒：學生最後看得到成績 | PASS | `tests/quiz-presence.test.ts`、`quiz-presence.test.cjs` 情境 2/8；學生端 `computing` 31s 單次重查 |
| 11 | 學生讀不到備註；非教師不能標記 | PASS | `quiz-presence.test.cjs` 情境 3、`quiz-presence-emulator.mjs`（rules 拒絕直讀） |
| 12 | 建立日與開考日不同：清單與「當天缺席」用開考日 | PASS | `quiz-presence.test.cjs` 情境 6、`exam-center.test.cjs`、`class-list-390-default.png`（顯示 `12/31 開考`） |
| 13 | 1366×768、390×844、預設與特大截圖；視窗預設不出現姓名 | PASS | 截圖見下節；已實看 7 張截圖，無溢出、分頁不直排拆字、彈窗預設遮名 |
| 14 | 既有測試與 Firestore 模擬器全過 | PASS | `functions test` 230/230、`npm test` 532/532、`build` PASS、`readability:check` 17/17 PASS（4864 screens）、`quiz:emulator` PASS、`quiz-presence-emulator.mjs` PASS |

## 四、截圖存證（保存至 2027-01-08，合成資料）

位於 `/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2027-01-01/quiz-post-exam-signin/`：
- `teacher-modal-1366-default.png`（收卷彈窗 1366×768 預設：預設遮名、1 分鐘、撤銷確認提示）
- `teacher-modal-1366-xlarge.png`（收卷彈窗 1366×768 特大）
- `teacher-liveview-1366-default.png`（重用 `LiveView` QR／數字碼 1366×768）
- `teacher-panel-1366-default.png`（簽到對照表 1366×768：待確認排前、考完才簽到、不在場＋取消不採計、備註已儲存）
- `class-list-390-default.png`／`class-list-390-xlarge.png`（班級小考清單 390×844 預設／特大：分頁兩列不拆字、紅灰中性卡、實際開考日）
- `student-signed-waiting-390-default.png`／`student-signed-waiting-390-xlarge.png`（已簽到等待點名結束）
- `student-absent-390-default.png`／`student-absent-390-xlarge.png`（未到場考試，無分數與備註）

## 五、用量與路徑自查

- 55 人單次比對 `recomputeSittingPresence`（記憶體＋模擬器）：**120 讀、4 寫**。
- `grep -rn "/private/tmp\|/Users/" shared/quizPresence.ts functions/src/quizPresence.ts tests/quiz-presence.test.ts tests/quiz-presence-browser.test.ts functions/tests/quiz-presence.test.cjs scripts/quiz-presence-emulator.mjs` → **CLEAN（0 命中）**。
- `functions/src/platformQuiz.ts` 新增 `signed_waiting_close` 僅對 `pending`/`waiting_signin` 學生最多多 2 讀（`attendanceState/current`＋本人簽到紀錄），已結算顯示成績者 0 額外讀取。

## 六、畫面返修 3 點（2027-01-01，依 `QUIZ_POST_EXAM_SIGNIN_CLAUDE_REVIEW_2_2027-01-01.md`）

| # | 項目 | 修改檔案與作法 | 驗證證據 |
|---|---|---|---|
| 1 | 投影幕不外露姓名＋簽到對照預設收合 | `src/platform-quiz.css`（`.pq-presence-backdrop` 改 `#0f172a` 完全不透明且 `z-index: 250` 蓋過側欄、新增 `.pq-presence-bg-hidden`）；`src/PlatformQuizTeacher.tsx`（視窗開啟時背後設 `inert`＋`aria-hidden`＋`visibility: hidden`，`PresenceModal` 掛載時焦點移入 `[data-presence-modal]`；`QuizClassDirectory` 同樣處理；`PresencePanel` 展開狀態提升至 `PlatformQuizTeacher` 預設收合單行 `簽到對照：待確認 n 人・不在場 m 人`＋〔展開〕，同頁進出 `LiveView` 保留、重開頁回到收合） | `tests/quiz-presence-browser.test.ts`、`teacher-modal-1366-{default,xlarge}.png`、`teacher-panel-collapsed-1366-{default,xlarge}.png`、`teacher-panel-expanded-1366-{default,xlarge}.png` |
| 2 | 開過簽到後不再重複跳視窗（不動 `dismissed`） | `shared/quizPresence.ts`（`QuizPresenceSummary` 與 `QuizPresenceDetail` 加可選 `postExamSignin`，採計點名任一節 `startedAt >= closedAt` 或 `reopenedAt >= closedAt` 即為 `true`）；`functions/src/quizPresence.ts`（`quizPresenceGet` 讀既有 `attendanceSessions` 同步補算，0 額外讀取）；`src/PlatformQuizTeacher.tsx`（單場頁與清單判斷 `!postExamSignin`，並保留〔開放簽到〕／〔開放簽到 1 分鐘〕按鈕） | `tests/quiz-presence.test.ts`、`functions/tests/quiz-presence.test.cjs` 情境 10、`tests/quiz-presence-browser.test.ts`（單場重整與清單皆不跳、按鈕保留、`dismissed` 維持 `false`） |
| 3 | 清單 60 分鐘改用伺服器校正時間 | `functions/src/zuvioExams.ts`（`zuvioListExams` 支援可選 `includeServerAt: true` 回 `{ exams, serverAt }`，預設仍回陣列相容既有呼叫，0 額外讀取）；`src/zuvioApi.ts`（新增 `listClassExamsWithClock` 相容陣列與物件）；`src/ZuvioExams.tsx`（沿用 `src/serverClock.ts` 的 `captureServerClock`／`readServerClock`／`shouldResyncAfterHidden` 並傳 `now={listNow}` 給 `QuizClassDirectory`，取不到伺服器時間才退回 `Date.now()`） | `functions/tests/quiz-presence.test.cjs` 情境 10、`tests/quiz-presence-browser.test.ts`（電腦快 2h＋收卷 50m 前仍顯示視窗與按鈕；電腦慢 2h＋收卷 70m 前不顯示視窗與按鈕） |

- 補實測（模擬瀏覽器）：時間到自動收卷切換 `released` 後視窗會出現；尚未處理（`postExamSignin=false`）重新整理後視窗仍會出現。
- 未重跑說明：修正 `tests/quiz-presence-browser.test.ts` fixture 與 `src/zuvioApi.ts` 變數遮蔽後，未再整批重跑 5 分鐘 `npm test`；首輪 `npm test` 532/533（僅上述 fixture 失敗），返修後已重跑 `quiz-presence-browser.test.ts`（1/1）、`quiz-presence.test.ts`（7/7）、`npm run build`、`readability:check`（17/17）與兩項模擬器全過。
- 路徑自查：10 個改動檔 `grep -rn "/private/tmp\|/Users/"` → **CLEAN（0 命中）**。
- 新截圖（`/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2027-01-01/quiz-post-exam-signin-fix/`，保存至 2027-01-08）：
  - `teacher-modal-1366-default.png`／`teacher-modal-1366-xlarge.png`
  - `teacher-panel-collapsed-1366-default.png`／`teacher-panel-collapsed-1366-xlarge.png`
  - `teacher-panel-expanded-1366-default.png`／`teacher-panel-expanded-1366-xlarge.png`
