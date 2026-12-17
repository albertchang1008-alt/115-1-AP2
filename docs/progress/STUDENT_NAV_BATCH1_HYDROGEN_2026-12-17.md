# #98 學生端清單可點、課後改名與版面修正報告（Antigravity / Gemini 4 Hydrogen，2026-12-17）

## 給 Claude 的摘要

- 分支：`feature/student-nav-batch1`（worktree `.worktrees/student-nav`，由 `origin/main` `edd24def` 開出）。
- 修改檔案：`shared/model.ts`、`src/studentRoute.ts`、`src/Student.tsx`、`src/style.css`、`public/guide/index.html`、`scripts/reflection-verify.mjs`、`tests/preview.test.ts`、`tests/unit-category-order.test.ts`、新增 `tests/fixtures/student-nav-batch1.tsx` 與 `tests/student-nav-batch1.test.ts`。
- 實作重點：(1) 題目分類（含「已達標 n 個」內）與學習活動（含選做）整列改按鈕可點、移除空心圓圈、保留已達標／進行中圖示與文字；(2) 鎖定項目維持不可點；(3) 藍色「還沒完成：…」按鈕直開活動；(4) 單元標題走 `defaultTab`，隱藏空階段分頁，舊 `?tab=class` 無活動導回 `defaultTab`；(5) `focus` 進練習置頂展開並收合其餘至「其他主題（n）」、保留 2 秒亮起（修正預覽模式原本未解析 `focus` 的缺口）；(6) 「課後」由共用函式 `studentPhaseLabel` 依純 `html`／混合判定顯示「資訊圖表」或「課後」，後台改「課後（學生端顯示：資訊圖表）」；(7) 修復 320–1024px 預設／特大字級 `.unit-tabs` 換行與 601–850px `.practice-row` 直向排版，無切字與水平捲動。
- 檢查結果（2026-12-17 11:43:09 CST）：前端 `npm test` 403/403 PASS、後端 `functions` 172/172 PASS、`npm run build` PASS、`readability:check` 17/17 PASS（4864 screens, 0 issues）、7 色系對比 ≥4.5:1 與跨 5 寬度×2 字級截圖 PASS。
- 未驗／繞過：未跑 Ubuntu 非 root 重播（依分工交後續驗收）；測試與截圖為本機 fixture，未連正式 Firebase／真實課程資料；未觸及預覽模式以外的教師後台互動截圖。
- 建議 Claude 抽查項目（5 項）：
  1. `shared/model.ts`（`phases.after` 與 `studentPhaseLabel` 判定邏輯）
  2. `src/Student.tsx`（`resolveUnitTab`、`ProgressItem`、`ProgressDetails`、`PracticePanel`）
  3. `src/style.css`（`.progress-item`、`.unit-tabs`、`@media (max-width: 850px)` 與 `600px` `.practice-row`）
  4. `tests/student-nav-batch1.test.ts`（4 項測試涵蓋點選、改名、鎖定、分頁、`focus`、版面寬度）
  5. 截圖證據 `/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-17/student-nav-batch1/`（保存至 2026-12-24）

---

## 一、實作細節與與 #94 重疊說明

1. **清單整列可點與視覺狀態（`src/Student.tsx`、`src/style.css`）**：
   - `ProgressItem` 針對未鎖定項目改為 `<button type="button" className="progress-item ... progress-item-button">`，點擊高度 `min-height: 44px`，具備完整 `aria-label`（主題、狀態、動作）。
   - 分類項目導向 `/unit/<單元>?tab=practice&focus=<分類id>`，右側依達標狀態顯示 `去練習 ›` 或 `再練習 ›`；學習活動（含選做）導向 `/unit/<單元>/activity/<活動id>`，右側顯示 `開啟 ›`。
   - `item.status === 'todo'` 時不再渲染 `<Circle />` / `<CircleDashed />` 空心圓圈；`done`（`CheckCircle2`／`Eye`）與 `partial`（`PartialCircle`）維持圖示與文字雙重提示。`locked` 項目渲染為不可點擊的 `<div>`，無動作提示。
2. **藍色「還沒完成」按鈕與單元標題導覽（`src/Student.tsx`、`src/studentRoute.ts`）**：
   - 統一以 `itemRoute()` 處理：`Summary.next` 或首頁「待辦」指向活動時直接開啟 `/unit/<單元>/activity/<活動id>`；指向分類時導向練習＋`focus`。
   - 單元標題與已考完單元卡不再強帶 `?tab=`；`parseStudentRoute` 不在缺少 `?tab=` 時硬補 `'pre'`，由 `resolveUnitTab()` 確認所選分頁有內容，否則回退 `defaultTab()`。
   - 雲端進度非同步回傳後，若當前路由未指定有內容的分頁（例如冷啟動開啟舊網址 `?tab=class`），會依真實進度重算 `defaultTab`。
3. **空分頁隱藏與 `focus` 練習視圖（`src/Student.tsx`）**：
   - 單元頁「課前／課堂／課後（或資訊圖表）」僅在該階段有活動時顯示；「練習」分頁維持固定顯示。
   - `focusUnitId` 同時支援一般 hash 路由與預覽模式；有 `focus` 時置頂顯示該主題（並在手機自動展開其練習選單，即使屬於已達標也不受手機預設收合隱藏），其餘主題收在「其他主題（n）」按鈕下，點開才列出，並保留 `.focus-pulse` 2 秒亮起效果。手動切換分頁時清除 `focusUnitId`。
4. **「課後」改名「資訊圖表」與使用說明（`shared/model.ts`、`src/Student.tsx`、`public/guide/index.html`、`scripts/reflection-verify.mjs`）**：
   - `shared/model.ts` 新增 `studentPhaseLabel(phase, activities)`：當 `after` 階段至少有一項活動且全部為 `type: 'html'` 時回傳 `'資訊圖表'`，混有 `youtube` / `link` / `reflection` 或為空時回傳 `'課後'`。
   - 套用於單元分頁標題、空白提示與首頁展開「學習活動」分組標題（以完整 `chapter.activities` 判斷）。
   - `phases.after` 改為 `'課後（學生端顯示：資訊圖表）'`，同步更新 `scripts/reflection-verify.mjs`。
   - 調整 `FirstUseTips` 與 `public/guide/index.html` `#step-4` 文字說明。
5. **與 #94（`feature/assignment-upload`）重疊檢查**：
   - `shared/model.ts`：#94 改第 47–72 行（`Activity` 型別擴充），本件改第 445–460 行（`phases` 與 `studentPhaseLabel`），**未改同一段**。
   - `src/Student.tsx`：#94 改 import、`AssignmentPage` 分支與 `ActivityCard`，本件未修改 `ActivityCard` 與活動開啟分支，**未改同一段**。
   - `src/style.css`：#94 新增在檔尾作業樣式，本件改第 970–1090 行與第 1808–1810 行，**未改同一段**。

---

## 二、自修清單

1. **預覽模式 `focus` 與 `defaultTab` 既有缺口**：原 `route()` 在預覽模式不會寫入 `location.hash`，且 `parseStudentRoute` 總是回傳 `tab: 'pre'`，導致預覽模式無法走 `defaultTab` 也無法讀到 `focus`。改以 `tab` optional 與 `focusUnitId` state 統一處理後已一致。
2. **1024px 特大字級練習列寬度**：原 `.practice-row` 右側 `flash` 欄設 `minmax(250px, max-content)`，在 1024px × `1.3` 倍字級下可能推寬超過容器，改為 `minmax(220px, 1.6fr)` 使其內縮換行不溢出。
3. **複習考手機 grid 區域與測試等待**：補上 `id="practice-${unit.id}"` 及 `@media (max-width: 600px)` `.wrong` 區域；`PracticeSection` `aria-label` 補上 `（n）` 供讀屏與測試精確定位。
4. **冷啟動 `getProgress` 後同步 `defaultTab`**：直接從書籤或舊網址 `?tab=class` 進入時，先顯示非空分頁，待雲端進度載入完成後重算一次 `defaultTab`。
5. **Claude 初審補修（2026-12-17 11:20）**：
   - **手機 320–600px 單排等寬分頁與防遮擋**：`.unit-tabs` 於 `@media (max-width: 600px)` 改用 `grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr)`，名稱在上、狀態小字在下、格內自動換行；將 `.student` 的 `<StudentSettings inline />` 移入 `.pageheading` 動作列與「學習紀錄」並排，避免固定浮動鈕遮住右側分頁。
   - **清單動作文字對比 ≥4.5:1**：`.progress-item-action` 淺色系改用 `#1b559a`（實測對比 > 6.5:1），夜間模式改用 `var(--blue)`（`#85bcff`）並補齊 `.progress-unit` 夜間深色底（實測對比 8.9:1）。
   - **「完整測驗・計分」深色字原因確認與修復**：確認為 CSS 樣式 bug（非純假象）：先前提測試點擊後游標剛好停留在 `.practice-full.primary` 位置，觸發 `src/style.css` 原第 1795 行 `button:hover { color: var(--ink) }` 覆寫 `button.primary` 的白字（`button.primary:hover` 僅改背景 `#1a63aa` 未重設文字顏色）。已改為 `button:not(.primary):hover` 並補 `button.primary:hover { color: #fff }`（夜間 `#101923`），並補自動化測試驗證 7 色系對比與主按鈕 `:hover` 白字。

---

## 三、截圖目視檢查與版面結論

- 證據路徑：`/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-17/student-nav-batch1/`（保存至 `2026-12-24`）。
- 檢查範圍：寬 `360、390、640、768、1024` px，各含「預設（`default`）」與「特大（`xlarge`，`1.3x`）」字級之「首頁展開」與「從主題點進練習」共 20 張截圖（自動化測試額外驗證 `320` 與 `850` px）。
- 目視結論（學生能否看懂）：
  - **首頁展開（360–1024px，預設／特大）**：題目分類清楚呈現主題名稱、分數差額或未開始文字與右側藍色「去練習 ›」，進行中項目另有半圓圖示，未開始項目無多餘空心圓圈，學生一眼就能分辨可整列點擊；學習活動清楚分組於「資訊圖表」或「課後」，右側「開啟 ›」明確。
  - **從主題點進練習（360–1024px，預設／特大）**：360/390px 分頁列自動折為兩行、無任何文字截斷或水平捲軸，焦點主題位於最上方且操作選單展開、「其他主題（2）」收合在下方；640/768px 改為直向堆疊（計分完整測驗在上、不計分練習按鈕群在下），無按鈕被切掉；1024px 維持水平雙欄對齊且特大字級可換行不溢出。學生能明確理解哪個是計分完整測驗、哪個是不計分練習。

---

## 四、檢查輸出與環境相容自查

- 路徑硬編碼自查（`grep -rnE "/private/tmp|/Users/|homedir"` 於所有修改／新增檔案）：`CLEAN: no hardcoded local paths`。
- `npm run check`（2026-12-17 11:43:09 CST 最終結果）：
  - `npm test`：403 / 403 PASS（含 `tests/student-nav-batch1.test.ts` 5 / 5 PASS）
  - `npm run build`（`version:check` + `tsc -b` + `vite build`）：PASS（`1.17.11`）
  - `npm --prefix functions test`：172 / 172 PASS
  - `npm run readability:check`：17 / 17 教材 PASS（4864 screens, 0 issues, 0 errors）
- 已重拍並目視確認 `360`、`390` 預設與特大字級練習頁／首頁展開截圖（分頁單排等寬、無浮動設定鈕遮擋、「完整測驗・計分」白字清晰）。
