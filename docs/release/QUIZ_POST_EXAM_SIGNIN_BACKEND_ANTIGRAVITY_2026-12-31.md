# 小考考完簽到與不在場警示：第一段「後端」報告（#108）

## 給 Claude 的摘要
- 分支：`feature/quiz-post-exam-signin`（基底 `f9c025ab`，worktree `.worktrees/quiz-post-exam-signin`）；未動 `feature/release-1.22.1` 與 `main`，未 push／合併／部署／改版號。
- 新增：`shared/quizPresence.ts`、`functions/src/quizPresence.ts`、`tests/quiz-presence.test.ts`、`functions/tests/quiz-presence.test.cjs`、`scripts/quiz-presence-emulator.mjs`。
- 修改：`shared/platformQuiz.ts`、`shared/examCenter.ts`、`shared/zuvioExt.ts`、`functions/src/platformQuiz.ts`、`functions/src/attendance.ts`、`functions/src/examCenter.ts`、`functions/src/zuvioExams.ts`、`functions/src/prescription.ts`、`functions/src/index.ts`、`functions/scripts/check-entry.cjs`、`functions/tests/exam-center.test.cjs`、`src/ExamCenterTeacher.tsx`（僅補 1 行型別窄化）。
- 檢查結果：`npm --prefix functions run build` PASS（115 函式）、`functions/tests/quiz-presence.test.cjs` 7/7 PASS（全量 227/227）、`npm test` 531/531 PASS、`npm run build` PASS、`quiz-presence-emulator.mjs` PASS、`npm run quiz:emulator` PASS。
- 55 人單次比對實測：**120 讀、4 寫**（記憶體與 Firestore 模擬器皆同）。
- 偏離與未做：①本段僅做後端，畫面（#4 節 UI、#7.13 截圖、#7.5 連按／視窗）為「未執行」；②`src/ExamCenterTeacher.tsx` 加 1 行 `if (v.kind === 'presence_absent')` 讓 `tsc -b` 通過；③`attendance.ts` 沒有獨立「曠課已取消」狀態，沿用 `status === 'present'`（`via === 'teacher'` 計為已簽到）；④既有 `exam-center.test.cjs:181` 改用實際開考日對齊規格「當天缺席」修復。
- 抽查建議（最多 5 項）：
  1. `shared/quizPresence.ts`：`computePresenceMatch`、`presenceStudentBlock`、`applyPresenceMark` 的時間範圍與備註清除規則。
  2. `functions/src/quizPresence.ts`：`recomputeSittingPresence`（交易保護教師標記＋凍結時間窗）與 `quizPresenceMark`（`auditLog`＋重算 `results` 摘要）。
  3. `functions/src/prescription.ts`：已開立處方籤在教師改標〔不在場〕後的阻擋（`prescriptionOpen`／`Get`／`List`／`Copied`／`Submit`）。
  4. `functions/src/platformQuiz.ts`：`finish()` 內 `round === 0` 初始化 `computing`、交易外比對失敗轉 `failed`、補考不覆寫時間窗與不列入未到場者。
  5. `functions/src/examCenter.ts` 與 `functions/src/zuvioExams.ts`：統計排除不在場但試題分析保留、`dayAbsent` 改用實際開考日。

---

## 一、所有讀取 `results` 之處與處理方式

| 檔案／函式 | 原本行為 | 本次處理 |
|---|---|---|
| `functions/src/platformQuiz.ts` `finish()` | 結算時寫入 `results`、更新 `summary`、`sittings[].results`、`analysis` | `results` 與 `analysis` **保留全部作答者**（原始分數永久保留、試題分析不排除）；`summary` 帶入 `absentIds`/`pendingIds`（`pa`/`pp`）；`sittings[].results.matched/average` 排除 `absentIds`；`meta.date` 改用 `actualExamDate()`。 |
| `functions/src/examCenter.ts` `examCenterSummary` | 讀 1 份 `summary_{classId}` | 維持 1 讀；由 `finish()`、`quizPresenceMark`、`examCenterRebuild` 維持 `pa`/`pp` 旗標與實際開考日。 |
| `functions/src/examCenter.ts` `examCenterRebuild` | 讀各場 `results` 重建 `summary` 與 `dayAbsent`（原用建立日 `s.date`） | 平台場多讀 1 份 `platformQuizzes/{s.id}` 取得 `presence`；`applySittingResults` 寫入 `pa`/`pp`；`meta.date` 與 `dayAbsent` 改用 `actualExamDate(openedAt, s.date)`。 |
| `functions/src/examCenter.ts` `examCenterExport` | 讀各場 `results` 產出匯出資料 | 平台場多讀 1 份 `presence/current`；`ExportResult` 帶 `rawScore`、`presenceAbsent`、`signinStatus`、`presenceMark`、`presenceNote`；`buildExportSheets` 採計分數留空並註明「未到場」、不計入平均與缺考次數、末尾新增「未到場次數／原始分數／簽到／在場確認／備註」。 |
| `functions/src/examCenter.ts` `syncSitting` | Zuvio 場次匯入／刪除同步摘要 | 僅 Zuvio 場次呼叫，不受影響。 |
| `functions/src/zuvioExams.ts` `zuvioListExams` | 回傳場次列表與 `s.results` 摘要 | 帶 `classId` 時一併回傳 `s.presence` 摘要（0 額外讀取）。 |
| `functions/src/zuvioExams.ts` `zuvioReport` | 讀各場 `results` 計算報表、分布、情緒、考前分析與試題分析 | 平台場讀 `platformQuizzes/{s.id}` 取 `absentIds`：`examReport`/`compareSittings`/`platformScoreDistribution`/`moodPairs`/`preExamRows` **排除不在場**；`ensureSittingAnalysis`/`analyzeExam` **保留全部**；回傳 `excludedByPresenceCount` 與 `analysisIncludesAbsent: true`。 |
| `functions/src/zuvioExams.ts` `zuvioCareList` | 讀目標場與歷史場 `results` 產關心名單 | 排除不在場者的 `score`／`percentage`／`hasWrongInExam`（含歷史場），並帶 `presenceAbsent: true`。 |
| `functions/src/zuvioExams.ts` `zuvioExportCsv` | `itemAnalysis` 與 `researchAnon`/`researchNamed` | `itemAnalysis` 保留全部；`researchAnon`/`researchNamed` 將不在場者 `score`/`percentage`/`correct`/`answers` 設為空並標 `presenceAbsent: true`（`researchCsv` 僅在有不在場列時於末尾加「未到場」欄，相容舊測試）。 |
| `functions/src/zuvioExams.ts` `zuvioDeleteSitting`／`zuvioDeleteExam` | 僅以 `limit(1)` 檢查是否有成績 | 無需改動。 |

另：`functions/src/completionBoard.ts` 中的 `run.results` 為完成度看板批次結果，與小考 `results` 無關。

## 二、規格第 7 節逐項結果

| # | 項目 | 結果 | 證據／備註 |
|---|---|---|---|
| 1 | 護527 12/31 情境（7 人未簽 → 重開 1 分鐘 6 人補簽 → 1 人待確認、6 人考完才簽到） | PASS | `functions/tests/quiz-presence.test.cjs` 情境 1、`scripts/quiz-presence-emulator.mjs` |
| 2 | 考前沒點名：要求簽到／新開點名／不逐人標紅 | PASS（後端） | `quiz-presence.test.cjs` 情境 2（`no_attendance` + `waiting_signin`；畫面提示未執行） |
| 3 | 開考前 29.5 分、收卷後 44 分採計；61 分不採計 | PASS | `tests/quiz-presence.test.ts` 時間邊界測試 |
| 4 | 比對失敗或逾時：收卷、批改、公布、點名結束正常 | PASS | `quiz-presence.test.cjs` 情境 7（注入失敗不影響點名結束）、`tests/quiz-presence.test.ts`（`computing` > 30s 與 `failed` 正常顯示）；`finish()` 內 try/catch 並盡力寫 `failed` |
| 5 | 自動收卷、關頁重整、連按、別班點名進行中 | 未執行 | 屬第二段前端互動驗收 |
| 6 | 補考後時間範圍與標記不變；補考者不列入 | PASS | `quiz-presence.test.cjs` 情境 5（補考覆寫 `openedAt`/`closedAt` 仍用 round 0 作答時間）、`resolveFrozenWindow`、`filter(s => s.round === 0)` |
| 7 | 標記、備註在重算成績、重開點名後仍在 | PASS | `tests/quiz-presence.test.ts`（保留標記與備註＋`lateSignedAfterMark`）、`quiz-presence.test.cjs` 情境 3/4（`examCenterRebuild` 不覆蓋） |
| 8 | 〔不在場〕總表／平均／完成人數／匯出／報表皆不採計；〔取消不採計〕恢復、自動備註清除、自寫備註保留 | PASS | `quiz-presence.test.cjs` 情境 3/4、`tests/quiz-presence.test.ts`、`quiz-presence-emulator.mjs` |
| 9 | 待確認與不在場學生直呼任何後端皆拿不到分數、正解、詳解 | PASS | 驗證 `quizGet`、`prescriptionOpen`、`prescriptionGet`、`prescriptionList`（含已開立處方籤改標不在場後即時阻擋）；`quizImage` 共用 `sessionView` |
| 10 | 沒點名、按稍後、滿 10 分鐘、比對失敗、逾時 30 秒：學生最後看得到成績 | PASS | `tests/quiz-presence.test.ts` 與 `quiz-presence.test.cjs` 情境 2 |
| 11 | 學生讀不到備註；非教師不能標記 | PASS | `quiz-presence.test.cjs` 情境 3（`JSON.stringify` 無備註、非教師拒收）、`quiz-presence-emulator.mjs`（`firestore.rules` 學生／教師／陌生人皆拒直讀 `presence/current`） |
| 12 | 建立日與開考日不同：清單與「當天缺席」用開考日 | PASS（後端） | `quiz-presence.test.cjs` 情境 6、`exam-center.test.cjs`；清單 UI 顯示留第二段 |
| 13 | 1366×768、390×844、預設與特大截圖 | 未執行 | 屬第二段畫面階段 |
| 14 | 既有小考／點名／補考／匯出測試全過；Firestore 模擬器實跑 | PASS | `npm test` 531/531、`functions test` 227/227（`quiz-presence.test.cjs` 7/7）、`npm run build` PASS、`quiz-presence-emulator.mjs` PASS、`npm run quiz:emulator` PASS |

## 三、實測讀寫數與路徑自查

- **55 人單次比對 `recomputeSittingPresence`**：
  - 記憶體 DB（`quiz-presence.test.cjs`）：`reads: 120, writes: 4`
  - Firestore 模擬器（`quiz-presence-emulator.mjs`）：`reads: 120, writes: 4`
  - 符合規格第 6 節預估（55 人約 60～120 讀取）。
- **macOS／個人路徑檢查**：`grep -rn "/private/tmp\|/Users/" shared/quizPresence.ts functions/src/quizPresence.ts tests/quiz-presence.test.ts functions/tests/quiz-presence.test.cjs` → **CLEAN（0 命中）**。
- **Firestore 索引**：查詢均沿用既有索引（`attendance` 單欄 `date`、`platformQuizzes` 既有複合索引 `(classId ASC, releasedAt DESC)`），模擬器實跑零缺索引錯誤；不需修改 `firestore.indexes.json` 或 `firestore.rules`。

## 四、給第二段（畫面）的後端介面契約

- `quizPresenceGet({ courseId, sittingId })` → `{ enabled, presence: QuizPresenceDetail | null, summary: QuizPresenceSummary | null, attendanceSessions: PresenceAttendanceMeta[], serverAt }`（缺結果／舊場次／失敗／卡住會自動補算一次；舊場次 `legacy: true`）。
- `quizPresenceMark({ courseId, sittingId, studentIds, mark?, note? })` → `{ presence, summary, changed }`。
  - 按〔不在場〕省略 `note` 即自動填「教師現場點名未到」（`noteAuto: true`），已有備註不覆蓋。
  - 按〔取消不採計〕送 `mark: 'present'` 且**省略 `note`**，自動備註會一併清除，自寫備註保留。
  - 備註離開欄位即存送 `{ studentIds: [id], note }`（`mark` 省略，≤200 字）。
- `quizPresenceDismiss({ courseId, sittingId })` → `{ ok: true }`。
- `QuizStudentView` 新增：`presenceBlock`（`'computing' | 'waiting_signin' | 'pending' | 'absent'`）、`presenceMessage`、`postExamSigninHint`（僅點名開啟且 `round === 0` 已交卷時為 `true`）。
- `zuvioListExams`（有帶 `classId`）每場帶 `presence?: QuizPresenceSummary`。
- `quizTeacherGet` 每筆 `scores` 含 `presenceAbsent?: true`。
- `CellView` 新增 `{ kind: 'presence_absent', rawScore, blank }`，並在 `done`／`makeup` 可帶 `pendingSignin?: true`。
