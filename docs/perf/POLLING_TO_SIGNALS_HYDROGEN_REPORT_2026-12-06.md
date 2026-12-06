# 給 Claude 的摘要（#79 學生端輪詢改即時信號 1.17.9，2026-12-06）
- **分支與版本**：自 `origin/main`（`314f638d`）開 `feature/polling-to-signals`（worktree `.worktrees/polling-to-signals`），版本同步為 `1.17.9`；未 push `main`、未合併、未部署。
- **改動範圍**：新增 `courses/{courseId}/liveSignals/{mood|course|assessments}` 三份只含狀態／版本／時間戳之小信號；更新 [firestore.rules](firestore.rules)、後端寫入（[liveSignals.ts](functions/src/liveSignals.ts)、[zuvioExams.ts](functions/src/zuvioExams.ts)、[assessments.ts](functions/src/assessments.ts)、[index.ts](functions/src/index.ts)）、前端監聽與背景暫停（[liveSignals.ts](src/liveSignals.ts)、[useVisibleInterval.ts](src/useVisibleInterval.ts)、[App.tsx](src/App.tsx)、[Assessments.tsx](src/Assessments.tsx)、[ClassroomInteraction.tsx](src/ClassroomInteraction.tsx) 等）。
- **做不到／繞過／未驗之處（誠實列報）**：
  1. **未驗**：未於正式環境／真實測試班實測（依限只用本機 Emulator 與合成資料）；未跑 Ubuntu 非 root 重播。
  2. **測試覆蓋邊界**：`App.tsx` 的 `course` 信號 `useEffect` 與 `focus` 60 秒節流未另拆出獨立 React mount Playwright 案例，改由編譯型別檢查＋Emulator `setUnitVisibility`→`onSnapshot`→`getClassroomCourse` 鏈路驗證；Emulator 30 位學生為 Node 內 30 組 `@firebase/rules-unit-testing` 真實 `onSnapshot` 連線，非 30 個瀏覽器分頁。
  3. **修正過程紀錄**：撰寫測試期間 `live-signals.test.cjs` 與 `polling-to-signals.test.ts` 各修過 1 次測試夾具後全過；`firestore.rules` 於 Emulator 實測修正 `'teacher' in token` 防護與 `exists()` 檢查（共第 3 輪全過）。
- **驗證與量測結果**：`npm run check` 全過（`npm test` 389/389、`build` 1.17.9 PASS、`functions test` 165/165、`readability:check` 17/17 4864 screens PASS）；`polling:emulator` PASS（規則全數通過；30 人 30 分鐘定時輪詢 `18,000 → 0 次`、`1,200 → 0 次/人·小時`，含教師操作觸發共 `150` 次；三種情境最大延遲 `68–167 ms` ≤ 3000 ms）；`grep` 無寫死 `/Users` 或 `/private/tmp`。
- **部署注意**：部署順序須**後端＋規則先、前端後**，且**必須勾選 `deploy_rules`**；舊前端在過渡期仍可正常呼叫原有 callable。
- **請 Codex 審查抽查（5 項）**：
  1. [firestore.rules](firestore.rules) L49–79（`isCourseTeacher` / `isCourseStudent`、`list, write: if false`、不存在文件拒非名冊）
  2. [functions/src/zuvioExams.ts](functions/src/zuvioExams.ts)、[functions/src/assessments.ts](functions/src/assessments.ts)、[functions/src/index.ts](functions/src/index.ts)（交易內先讀後寫、不含學生資料、未發布草稿不誤觸發）
  3. [src/App.tsx](src/App.tsx)、[src/Assessments.tsx](src/Assessments.tsx)、[src/ClassroomInteraction.tsx](src/ClassroomInteraction.tsx)（移除 5s/15s 輪詢、`focus` ≥60s 節流、`getMoodLive` 與保留計時器皆在 `document.hidden` 暫停）
  4. [scripts/polling-to-signals-emulator.mjs](scripts/polling-to-signals-emulator.mjs) 與證據 `課程平台-驗收證據/2026-12-06/polling-to-signals/emulator-result.json`
  5. [functions/tests/live-signals.test.cjs](functions/tests/live-signals.test.cjs) 與 [tests/polling-to-signals.test.ts](tests/polling-to-signals.test.ts)

---

## 一、輪詢改即時信號對照表

| 目標位置 | 改前機制 | 改後機制（1.17.9） |
|---|---|---|
| `src/App.tsx` `StudentMoodGate` | `zuvioGetActiveMood` 每 5 秒輪詢＋`focus`（無背景暫停） | `onSnapshot` 監聽 `courses/{id}/liveSignals/mood`；`active: false` 或不同班不呼叫；`active: true` 才呼叫 1 次（首次缺檔最多查 1 次） |
| `src/App.tsx` 課程更新 | `getClassroomCourse` 每 15 秒輪詢＋`focus`（無背景暫停） | `onSnapshot` 監聽 `courses/{id}/liveSignals/course`；版本遞增才呼叫 1 次；`focus` 節流 `>= 60 秒` 且隱藏時略過 |
| `src/Assessments.tsx` `StudentAssessments` | `getAssessments` 每 15 秒輪詢 | 初次載入 1 次＋`onSnapshot` 監聽 `courses/{id}/liveSignals/assessments` 版本遞增才重抓；1 秒倒數用 `useVisibleInterval` |
| `src/ClassroomInteraction.tsx` `TeacherZuvioMoodPanel` | `getMoodLive` 2.5／8 秒輪詢（無背景暫停） | 加入 `document.hidden` 暫停與 `visibilitychange` 恢復立即查詢 |
| `src/Attendance.tsx`（`attendanceCurrent`） | 已有 `document.hidden` 暫停 | 維持原輪詢；本地 1 秒 `tick` 改用 `useVisibleInterval` |
| 其餘 UI 倒數計時器（`PlatformQuizStudent`/`Teacher`、`ReflectionPage`、`Student`、`useInteractionClock`） | 無背景暫停之 `setInterval` | 統一於 `document.hidden` 暫停、切回可見立即校時刷新 |

## 二、信號設計與相容性

1. **集合與欄位**：`courses/{courseId}/liveSignals/{signalId}`（`signalId ∈ {'mood', 'course', 'assessments'}`）。
   - `mood`：`{ active, sittingId, examId, classIds, closesAt, version, updatedAt }`（不含作答、成績與學生名單）。
   - `course`：`{ version, updatedAt }`（`saveCourse` 僅於課程已發布且 `features` 變更時寫入；草稿存檔不誤觸發全班重抓）。
   - `assessments`：`{ version, updatedAt, lastExamId, lastState }`。
2. **安全規則（[firestore.rules](firestore.rules)）**：
   - `allow get`：僅限該課程 `teacherIds` 內教師或名冊啟用且隸屬已發布班級之驗證 Google 帳號學生（`rosterVersion == 2 && !archived`）；文件尚未建立前亦拒絕非名冊／未登入存取。
   - `allow list, write: if false;`：禁止任何前端列舉與寫入。
3. **部署順序與舊版相容**：
   - **後端（Functions ＋ `deploy_rules`）須先上線**，再上線前端（Pages）；現有 `zuvioGetActiveMood`、`getClassroomCourse`、`getAssessments` 接口不變，過渡期間舊版學生端仍可用原輪詢運作。

## 三、30 位合成學生 30 分鐘情境量測與測試證據

證據檔案：`/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-06/polling-to-signals/emulator-result.json`（保存至 `2026-12-13`）。

| 指標（30 位學生開頁 30 分鐘） | 改前（5s/15s 定時輪詢） | 改後（Emulator `onSnapshot` 實測） |
|---|---|---|
| `zuvioGetActiveMood` 叫用數 | `10,800` 次（720/人·小時） | `30` 次（僅快篩開啟時各取 1 次） |
| `getClassroomCourse` 叫用數 | `3,600` 次（240/人·小時） | `30` 次（僅課程更新推播時各取 1 次） |
| `getAssessments` 叫用數 | `3,600` 次（240/人·小時） | `90` 次（初始 30 ＋ `prepare` 30 ＋ `open` 30） |
| 合計函式叫用數 | **`18,000` 次**（1,200/人·小時） | **`150` 次**（事件觸發；降幅 **99.17%**） |
| 學生端**定時**叫用頻率 | `1,200` 次／人·小時 | **`0` 次／人·小時**（目標 `<= 5`） |

### 即時推播延遲（30 位學生全部完成更新最大耗時）
- 開啟情緒快篩（`zuvioOpenMood`）：**`167 ms`**（目標 `<= 3000 ms`）
- 關閉情緒快篩（`zuvioCloseMood`）：**`68 ms`**（無額外 Function 叫用）
- 課程更新（`setUnitVisibility`）：**`100 ms`**
- 測驗開放（`controlAssessment: open`）：**`130 ms`**
- 跨平台路徑檢查：`grep -rn "/Users\|/private/tmp"` 於 `src/`、`functions/src/`、`shared/liveSignals.ts`、`scripts/polling-to-signals-emulator.mjs`、`tests/polling-to-signals.test.ts`、`functions/tests/live-signals.test.cjs` 皆無命中。
