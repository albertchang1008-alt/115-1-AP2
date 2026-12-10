# 學生端輪詢改即時信號修補報告（Hydrogen）

## 給 Claude 的摘要
- **狀態**：PASS（Codex 2026-12-08 審查四項 FAIL 均已修補並通過全套驗證；保留 AP2 `getClassroomCourse` 旗標修正）
- **分支 / 提交**：`feature/polling-to-signals`＠`1c6726ab`（基準 `314f638d`；接續 `822a6e88` ＋ Codex 本機修改）
- **修補實作**：① `src/App.tsx` 快篩增加 `closesAt` 前景計時自動關閉＋請求 `epoch` 擋下關閉後舊回應；② `firestore.rules` 依 `rosterVersion` 分流支援有效 V1 `roster/{email}`（停用／他班／未列／封存均拒），`src/liveSignals.ts` 終止錯誤僅轉發一次且停止後續值並於三使用端傳入 `onError`；③ `shared/features.ts`＋`functions/src/index.ts` `saveCourse` 改以正規化 `courseFeaturesEqual` 比對；④ `src/App.tsx` `course` 信號 `needRefetch` 迴圈避免 v2 進行中遺失 v3
- **待裁定**：教師 `PlatformQuizTeacher` `events` 監聽維持現行「隱藏立即取消、回可見重訂」合約，10 秒寬限待 Claude 裁定
- **驗證結果**：`npm run check` PASS（`tests`: 393/393、`functions`: 166/166、`build` 1.17.9、`readability:check`: 17/17 份 PASS）；`npm run polling:emulator` PASS（含有效／無效 V1 名冊與 Firestore map 逆序草稿、30 人最大延遲 `77–181 ms`、定時輪詢 `0` 次/人·時）；跨平台 `grep` 0 hits
- **未驗項目**：非 root Ubuntu Linux GitHub Actions 環境實跑（待雲端重播）
- **抽查建議（5 項）**：
  1. `src/App.tsx`：`StudentMoodGate` `closesAt` 前景 `setTimeout` 與 `epoch` 競態防護
  2. `firestore.rules`：`courseStudentMatchV1` / `courseStudentMatchV2` 與 `src/liveSignals.ts` 錯誤終止處理
  3. `shared/features.ts` `courseFeaturesEqual` 與 `functions/src/index.ts` `saveCourse` 草稿比對
  4. `src/App.tsx`：`course` 信號 `needRefetch` 迴圈與保留之 `classroomCourseEnabled` 旗標閘門
  5. `scripts/polling-to-signals-emulator.mjs` 與 `tests/polling-to-signals.test.ts` 新增回歸案例

---

## 1. 審查擋點修補明細

1. **快篩自然到期與舊回應競態（[src/App.tsx](file:///Users/HHC/Documents/ChatGPT/%E8%AA%B2%E7%A8%8B%E5%B9%B3%E5%8F%B01.0/.worktrees/polling-to-signals/src/App.tsx)）**
   - `StudentMoodGate` 新增 `useEffect` 依 `prompt.closesAt - Date.now()` 排程 `setTimeout`（上限 `2_147_000_000` ms），到期時自動 `setPrompt(null)`，不依賴 `visibilitychange` 或教師再送關閉信號。
   - `load()` 以遞增 `epoch` 標記請求世代；收到關閉、不同班、過期或錯誤信號時遞增 `epoch` 並重置 `fetchedKeyRef`，延遲抵達的 `zuvioGetActiveMood` 回應若世代不符或已過 `closesAt` 即捨棄，不重開對話框。
2. **V1 名冊相容與監聽錯誤處理（[firestore.rules](file:///Users/HHC/Documents/ChatGPT/%E8%AA%B2%E7%A8%8B%E5%B9%B3%E5%B9%B01.0/.worktrees/polling-to-signals/firestore.rules)、[src/liveSignals.ts](file:///Users/HHC/Documents/ChatGPT/%E8%AA%B2%E7%A8%8B%E5%B9%B3%E5%8F%B01.0/.worktrees/polling-to-signals/src/liveSignals.ts)、[src/App.tsx](file:///Users/HHC/Documents/ChatGPT/%E8%AA%B2%E7%A8%8B%E5%B9%B3%E5%8F%B01.0/.worktrees/polling-to-signals/src/App.tsx)、[src/Assessments.tsx](file:///Users/HHC/Documents/ChatGPT/%E8%AA%B2%E7%A8%8B%E5%B9%B3%E5%8F%B01.0/.worktrees/polling-to-signals/src/Assessments.tsx)）**
   - `firestore.rules` 改以 `courseStudentMatch` 依 `'rosterVersion' in course && course.rosterVersion == 2` 分流至 `courseStudentMatchV2`（`enrollments/{courseId}__{email}`）或 `courseStudentMatchV1`（`roster/{email}`），對齊 `functions/src/index.ts` `access()` 語意（未封存、已發布、`enabled == true`、`classId in course.published.classIds`）。
   - `watchLiveSignal` 於收到錯誤後將訂閱標記為已終止並只轉發一次 `onError`；`App`（`course` 與 `StudentMoodGate`）及 `StudentAssessments` 均傳入 `onError` 安全收斂（`StudentMoodGate` 並清除過期／殘留對話框），不改為定時輪詢。
3. **草稿儲存誤發信號（[shared/features.ts](file:///Users/HHC/Documents/ChatGPT/%E8%AA%B2%E7%A8%8B%E5%B9%B3%E5%8F%B01.0/.worktrees/polling-to-signals/shared/features.ts)、[functions/src/index.ts](file:///Users/HHC/Documents/ChatGPT/%E8%AA%B2%E7%A8%8B%E5%B9%B3%E5%8F%B01.0/.worktrees/polling-to-signals/functions/src/index.ts)）**
   - 新增 `courseFeaturesEqual` 比較經 `normalizeCourseFeatures` 正規化後的全部旗標與 `readabilityOverlayExclusions` 陣列，取代原 `JSON.stringify` 字串比較；`saveCourse` 以 `courseFeaturesFromRecord(old.data()!)` 與 `nextFeatures` 比對，消除 Firestore map 鍵排序與省略預設旗標造成的誤觸發。
4. **連續課程信號漏刷新（[src/App.tsx](file:///Users/HHC/Documents/ChatGPT/%E8%AA%B2%E7%A8%8B%E5%B9%B3%E5%8F%B01.0/.worktrees/polling-to-signals/src/App.tsx)）**
   - `refresh()` 新增 `needRefetch` 旗標與 `do ... while (alive && needRefetch)` 迴圈：前次 `getClassroomCourse` 請求未完成時若新版本信號（或 `focus`）抵達，先設 `needRefetch = true`，前次完成後自動補抓一次以套用最新狀態；全程保留 Codex 的 `classroomCourseEnabled`（`teachingConsole || classroomInteraction`）旗標檢查。

---

## 2. 驗證與證據

- `npm run check`：**PASS**
  - 前端 `npm test`：**393/393**（`skipped: 0`、`fail: 0`），含 `tests/polling-to-signals.test.ts` **7/7**（新增快篩到期＋舊回應防護、連續課程信號 `v2→v3` 補抓、`watchLiveSignal` 終止錯誤處理，並保留 AP2 入口回歸）
  - 建置：`1.17.9` 版本一致、`tsc -b` + `vite build` 通過
  - 後端 `functions test`：**166/166**（`skipped: 0`、`fail: 0`），含 `functions/tests/live-signals.test.cjs` **4/4**（新增鍵序不同＋省略預設旗標之 `saveCourse` 回歸）
  - 可讀性 `readability:check`：**17/17 份教材 PASS**
- `npm run polling:emulator`：**PASS**
  - 規則驗證通過：含有效 V1 名冊（三種信號皆 `assertSucceeds`）、無效 V1 名冊（停用／他班／未列）與封存 V1 課程（皆 `assertFails`）
  - Emulator 實測實作 Firestore map 逆序鍵＋省略預設欄位之已發布課程 `saveCourse` 不誤發 `course` 信號
  - 30 位學生最大延遲：`moodOpenMaxMs: 181`、`moodCloseMaxMs: 77`、`courseUpdateMaxMs: 107`、`assOpenMaxMs: 132`；定時輪詢：`0` 次/人·時，事件觸發合計 `150` 次
- 跨平台路徑檢查：`grep -rnE '/Users/|/private/tmp/'` 於本次修改／測試 9 個檔案 **0 hits**
- **原始證據位置（保存至 `2026-12-15`）**：
  - `/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-08/polling-to-signals-fix/`（`npm-check.log`、`emulator.log`）
- **未納入提交的本機檔**：worktree 內既有 `docs/perf/POLLING_TO_SIGNALS_CODEX_REVIEW_2026-12-08.md`（Codex 審查報告）維持原狀。
