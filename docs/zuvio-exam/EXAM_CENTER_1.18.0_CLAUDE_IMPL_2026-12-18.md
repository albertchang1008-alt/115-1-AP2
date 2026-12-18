# 1.18.0 試務中心擴充＋帳號單一視窗：Claude 實作報告（#100，2026-12-18）

## 給 Hydrogen 的摘要
- 分支 `feature/exam-center`（worktree `.worktrees/exam-center`），基準 origin/main `67712f85`（1.17.12）；提交 `1b42f48d`→`d8807a53`（5 個）。
- 規格：repo 根目錄 `ANTIGRAVITY_TASK_exam-center-makeup-export-singlewindow_hydrogen_2026-12-18.md`（已改為實作規格）。
- 雲端 Linux（非 root、精簡檔案樹）結果：functions 167 項中 166 過（唯一失敗 `classroom.test.cjs` 為基準即失敗）；根目錄 392 項失敗 47 項，**失敗清單與基準逐字相同**（缺 public/materials、materials-src 與外部網路所致），新增 6 項全過。
- 新增測試：`functions/tests/exam-center.test.cjs`（3 項，記憶體 Firestore）、`tests/exam-center.test.ts`（6 項）。
- **未跑**：Firestore Emulator（雲端無法下載 emulator jar）、瀏覽器截圖、閱讀規範自動檢查、150 人讀寫次數表 → 請 Hydrogen 在 Mac 補做。
- 偏離與未做：見第四節（6 項）。
- 最想被抽查：①補考輪不寫班級訊號後，學生首頁 QuizEntry 與既有單場補考按鈕的行為；②個人計時與 quizExpireDue 收卷；③作答鎖在斷線／逾時情境；④單一視窗遮罩在兩裝置；⑤匯出 Excel 用 Excel／Numbers 開啟。

## 一、後端
- `functions/src/platformQuiz.ts`
  - 補考輪（round>0）：**不寫、不檢查班級訊號**；**個人計時**＝min(開始, 開放時段結束)＋baseSeconds＋個人延長；`deadline`＝開放時段結束，`finalDeadline`＝deadline＋baseSeconds＋最長延長。`makeup` 動作新增 `windowSeconds`（預設 7200，600–21600）。
  - 指派補考時寫**收件匣** `courses/{c}/quizInbox/{小寫email}` 與**成績摘要**的補考中。
  - **作答鎖** `courses/{c}/quizLocks/{學號}`：`quizStart` 交易內檢查；交卷／逾時自動交卷時釋放（只在 submit 時才多讀鎖）；`until` 為安全到期。
  - 補考輪全部交卷後 `closeIfAllDone` 立即結算。
  - `finish()`：寫 `courses/{c}/examCenter/summary_{班}`（每班一份）；成績列新增 `startedAt／submittedAt／leaves（切出次數）／multiWindow`；逾時收卷時間取個人截止。
  - `control()` 抽出共用；新增 callable `examCenterMakeup`（依場次逐場開，回傳每場成敗）。
  - 監看摘要新增 `baseSeconds`、每人 `startedAt`（補考監看算剩餘時間）。
- `functions/src/examCenter.ts`：`examCenterSummary`（讀 1 份）、`examCenterRebuild`（從各場 results 重建並寫入名冊姓名）、`examCenterExport`（每班一次、寫 auditLog）。
- 帳號單一視窗（`features.singleWindow`，預設關）：`claimWindow`、`windowDisplaced`（index.ts）；`quizStart／quizSave` 比對 session.window；`saveLearningBatch` 舊視窗的 `completed` 不採計、其他事件照收；`firestore.rules` 開放學生讀自己的 `presence/{uid}` 與 `quizInbox/{email}`。

## 二、前端
- 試務中心新分頁「成績總表與補考」「班級匯出」（`src/ExamCenterTeacher.tsx`，掛在 `ZuvioExams.tsx`）；路由 `#zuvio?sub=summary|export`。
- 學生「我的補考」（`src/ExamCenterStudent.tsx`，首頁 QuizEntry 上方，即時監聽收件匣）。
- 遮罩 `src/singleWindow.tsx`（App 外框；點名簽到頁與教師不掛）；`Player.tsx`、`PlatformQuizStudent.tsx` 設定情境；`LearningBridge.ts`、`platformQuizApi.ts` 寫入時帶視窗登記。
- `src/xlsxWorkbook.ts` 新增多工作表 Excel 與 zip。課程設定新增開關「帳號單一視窗」。

## 三、費用（設計）
- 總表 1 讀／次；重建約 學生×場次 讀（按鈕才觸發）；匯出每班約 學生×場次 讀＋每場 1–2 讀。
- 收件匣：指派時每人 1 讀 1 寫；學生首頁 1 份監聽。作答鎖：開始 +1 讀 1 寫、交卷 +1 讀 1 刪；平常存答案不多讀。
- 單一視窗：開頁 1 次呼叫＋1 寫；監聽只在換視窗時讀；後端比對併入原交易，不多讀。
- 新 callable 未加入預熱、未設 minInstances。

## 四、偏離規格／未做（請 Hydrogen 判斷是否要補）
1. **行為改變**：既有「單場補考」按鈕開的補考輪也改走收件匣，學生不再從首頁全班小考提示進入，而是「我的補考」。
2. 練習交卷類 callable **未做**後端視窗比對（只靠遮罩）；小考與資訊圖表完成有後端把關。
3. 完成度看板／作答誠信頁的「多視窗」欄**未做**（資料已寫入 `progress.windowSwitches`）；小考監看即時表未顯示多視窗（成績明細與匯出有）。
4. 總表缺考格旁的「當日點名」**未做**。
5. 切出次數只有 1.18.0 之後結算的場次才有；舊場次匯出為空白。
6. 視窗登記的 since 未簽章（學生可偽造較新的時間）；風險低，暫不處理。
