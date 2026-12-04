# 課堂函式提早預熱報告（1.17.8，Hydrogen）

## 給 Claude 的摘要
- 依佇列 #78 方案 1 實作教師後台提早預熱：從 `codex/quiz-raw-score-distribution`＠`bdf3b87b`（1.17.7）開立 `feature/classroom-early-warm` 並升版 `1.17.8`。
- 改動檔案：`src/warmCallables.ts`、`src/App.tsx`、`tests/classroom-early-warm.test.ts`、`docs/perf/CLASSROOM_EARLY_WARM_HYDROGEN_REPORT_2026-12-04.md` 及 `1.17.8` 版本同步檔（12 檔）。
- 自我檢查：Node v22.23.2 執行 `npm run check` 全數通過（`npm test` 382/382 PASS；`npm run build` / `version:check` 1.17.8 PASS；`functions test` 162/162 PASS；`readability:check` 17/17 份 PASS，4864 screens，0 issues）。
- Ubuntu 路徑自查：`grep -rn "/private/tmp\|/Users"` 檢查修改與新增程式檔共 0 筆命中。
- 偏離交辦或拿不準的地方：無。
- 請 Codex 驗收抽查項目：
  1. `src/warmCallables.ts`（10 支函式清單、per-api/per-callable 5/8 分鐘節流與 `visibilityState` 暫停/補發）
  2. `src/App.tsx`（`teacherDashboardActive` 判斷與 `useEffect` 依賴陣列）
  3. `src/AttendanceAdmin.tsx` 與 `src/ZuvioExams.tsx`（保留進班 5 分鐘預熱）
  4. `tests/classroom-early-warm.test.ts`（2 組單元測試 + 4 組 Playwright 假時鐘整合測試）
  5. `git diff bdf3b87b..HEAD` 與 `npm run check` 重跑結果

## 實作與改檔說明
1. `src/warmCallables.ts`：
   - 定義 `CLASSROOM_WARM_CALLABLES`（點名 4 支：`attendanceSessions`、`attendanceStart`、`attendanceLive`、`attendanceCheckIn`；試務中心 6 支：`zuvioListExams`、`quizTeacherGet`、`quizControl`、`quizGet`、`quizStart`、`quizSave`）。
   - 將預熱紀錄改為 `WeakMap<api, { callables, pages }>`，讓不同 `api` 實例互相隔離，同時讓後台提早預熱與進班級預熱共享每支函式最近一次預熱時間（5 分鐘內進班不重複送出）。
   - 新增 `startClassroomWarmup(api)`：`CLASS_WARM_INTERVAL_MS = 5 * 60_000`、`TEACHER_WARM_INTERVAL_MS = 8 * 60_000`，依 `document.visibilityState` 控制計時器。
2. `src/App.tsx`：
   - 以 `attendRoute = !api.preview && !!parseAttendHash(location.hash)` 與 `teacherDashboardActive = Boolean(profile?.teacher && !api.preview && !preview && !attendRoute)` 確認處於正式教師後台。
   - 於 `useEffect(..., [api, teacherDashboardActive, profile?.uid])` 啟動 `startClassroomWarmup(api)`；學生（`!profile.teacher`）、操作示例（`api.preview`）、預覽前台（`preview`）、未登入（`!profile`）與 `#/attend` 簽到頁均不預熱。
   - 切換後台分頁籤或切換課程不觸發 `useEffect` 重跑。
3. `src/AttendanceAdmin.tsx`、`src/ZuvioExams.tsx`：
   - 保留現有進班級時的 `warmCallables(api, 'attendance-class', ...)` 與 `warmCallables(platformApi, 'quiz-class', ...)`（預設 5 分鐘節流）。
4. `tests/classroom-early-warm.test.ts`：
   - 單元測試（Node `t.mock.timers` + mock `document`）：10 支函式清單與 `{ warm: true }` payload、預覽不預熱、進班 5 分鐘節流不重複、可見 8 分鐘週期、8 分鐘內不重複、隱藏暫停、回可見未滿 8 分鐘不觸發並於第 8 分鐘補齊、回可見逾 8 分鐘立即補發、停止清理監聽器。
   - Playwright 整合測試（假時鐘掛載真實 `<App>`）：教師載入即預熱 10 支、切分頁（點名→進班→試務中心→進班→課程與教材）不重複、8 分鐘重熱、隱藏暫停與回可見補發、短時間切換不觸發、進入「預覽前台」暫停與返回補發，以及學生／操作示例／未登入皆 0 次預熱。

## 預熱時序說明
1. 教師登入並完成 `bootstrap` 載入後台時（且非預覽、非 `#/attend`）：
   - 若分頁可見（`document.visibilityState !== 'hidden'`），立即對 10 支函式各送 1 次 `{ warm: true }`，並設定 8 分鐘後再檢。
   - 若載入當下分頁隱藏，先掛上 `visibilitychange` 監聽器等待切回可見才送首次預熱。
2. 後台保持開啟且可見：每滿 8 分鐘重熱 1 次（10 支各 1 次 `{ warm: true }`）。
3. 分頁轉為隱藏或進入「預覽前台」：清除計時器停止送出預熱。
4. 分頁回到可見或結束「預覽前台」：
   - 若距上次預熱未滿 8 分鐘，不立即送出，改排程剩餘時間 `8 分鐘 - elapsed`。
   - 若距上次預熱已滿或超過 8 分鐘，立刻補熱 1 次並重設 8 分鐘計時。
5. 進班級現有預熱：後台開起 5 分鐘內進入點名班級或小考班級時，因該批函式剛於後台預熱過，5 分鐘節流直接略過不重複發請求；若距離上次預熱已逾 5 分鐘則照常觸發並更新時間戳記。

## 每位教師每小時增加呼叫數估計
- 穩態持續可見：每 8 分鐘 1 輪 × 10 支 = `60 / 8 × 10 = 75` 次/小時；首小時含初始 1 輪共 `8 × 10 = 80` 次（`0, 8, 16, 24, 32, 40, 48, 56` 分）。
- 扣除原進班級已會觸發的首次預熱（點名 3 支 + 試務中心 5 支 = 8 支），首小時淨增約 **72 次**、之後每小時約 **75 次**（若中途切離分頁或關閉後台則降為 0）。
- 後端 `functions/src/callable.ts` 偵測 `request.data.warm === true` 後直接回 `{ ok: true }`，不查 Firestore、不跑業務邏輯，僅維持 Cloud Run 實例存活。

## 檢查與測試紀錄
- `npm run version:check`：`版本一致：1.17.8`
- `npx tsx --test tests/classroom-early-warm.test.ts`：7/7 PASS
- `npm run check`（Node v22.23.2）：
  - `npm test`：382/382 PASS（0 fail, 0 skipped）
  - `npm run build`：`tsc -b && vite build` PASS（3.93s）
  - `npm --prefix functions test`：162/162 PASS（0 fail）
  - `npm run readability:check`：17/17 份 PASS（4864 screens, 0 issues, 0 errors）
- 未寫死個人或 macOS 路徑檢查：`grep -rn "/private/tmp\|/Users" src/warmCallables.ts src/App.tsx tests/classroom-early-warm.test.ts` 無命中。

## 部署步驟（含 1.17.7）
1. Codex 驗收 `feature/classroom-early-warm`（基於 `codex/quiz-raw-score-distribution`＠`bdf3b87b` 的 1.17.7，往上提交 `1.17.8`）PASS 後，將本列狀態改為 `停-等教師`。
2. 教師核准後，由教師把 `feature/classroom-early-warm` 整合（快轉或合併）至 `main`（將同時帶入 `1.17.7` 與 `1.17.8`），再執行 `handoff.md` 部署指令（`npm run check` → 備份 → 部署 Functions → push `main` 觸發 GitHub Pages）。
3. 部署上線後，由 Claude 以內建瀏覽器實測「開後台後立即進班級」冷啟動消除效果。
