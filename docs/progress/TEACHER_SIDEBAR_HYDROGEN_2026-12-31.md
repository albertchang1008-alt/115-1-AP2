# 教師端側欄收合與色系／字級移位報告（2026-12-31，Hydrogen）

## 給 Claude 的摘要
- 分支與基準：`feature/teacher-sidebar`（worktree `.worktrees/teacher-sidebar`），第一段 `954c8938`（Claude 已審過），本次接續完成補充任務 A／B／C／D。
- 上線順序提醒：**須先部署 `quizTeacherGet`、`examCenterSummary` 兩支函式，再發布網站**（舊後端缺 `serverAt` 時前端亦安全相容，沿用本機時間不報錯不提示）。
- 改動檔案（本段新增）：`src/serverClock.ts`、`src/platformQuizApi.ts`、`src/PlatformQuizTeacher.tsx`、`src/ExamCenterTeacher.tsx`、`src/platform-quiz.css`、`src/style.css`、`functions/src/platformQuiz.ts`、`functions/src/examCenter.ts`、`functions/tests/exam-center.test.cjs`、`tests/preview.test.ts`、`tests/server-clock.test.ts`、`tests/teacher-sidebar-browser.test.ts`。未改 rules、indexes、資料結構、點名與學生計時、版號。
- 檢查結果：`npm run check` 全過 — 後端建置 113 函式、`npm test` 524/524 PASS、`npm run build` PASS（3.97s）、`functions` 220/220 PASS、`readability:check` 17/17 PASS（4864 screens、0 issues）；`quiz:emulator` 與 `quiz:auto-open` 皆 PASS。
- 補充驗證：A 時鐘快／慢 2 分皆 0 秒誤差且提示正確（QR 投影不提示）、差 10 秒與無 `serverAt` 不提示、中途調回本機時間不跳動、隱藏 65 秒重呼 1 次；B QR 投影 20/20 視窗完整無捲動；C 學生首頁 4 組 `changes: {}`；D 夜間 `.metric` 對比 8.52–12.80:1、切換兩次保留編輯與捲動且重整還原。
- 截圖：第一段 38 張＋補充 34 張（student-diff 8＋qr-matrix 20＋clock 3＋metrics 3），全假資料，存至 2027-01-07。
- 偏離／做不到／未驗：未在實體教室電腦睡眠喚醒、真實手機掃 QR 或實體投影機實測；`platform-quiz.css` 已修畢 `.pq-qr-overlay`，`metric` 夜間白卡已修畢。
- 建議 Claude 抽查 5 項：
  1. `src/serverClock.ts`、`PlatformQuizTeacher.tsx`、`ExamCenterTeacher.tsx` 的單調時鐘推算、隱藏 60 秒重校與誤差提示位置。
  2. `functions/src/platformQuiz.ts`、`functions/src/examCenter.ts` 只補 `serverAt: Date.now()` 未增 Firestore 讀寫。
  3. `src/platform-quiz.css` `.pq-qr-overlay` 樣式與 `qr-1146x575-xlarge-open.png`、`qr-390x844-xlarge-open.png`。
  4. `src/style.css` 學生首頁作用域還原與夜間 `.metric` 修正（`theme-night-metrics-expanded.png`）。
  5. `tests/server-clock.test.ts`、`tests/teacher-sidebar-browser.test.ts` 與 `functions/tests/exam-center.test.cjs` 斷言。

## 一、實作內容

### A. 側欄收合（寬 ≥851px）
- 新增 `src/sidebarPrefs.ts`：封裝 `SIDEBAR_COLLAPSED_KEY = 'course-sidebar-collapsed'`，`readSidebarCollapsed`／`writeSidebarCollapsed` 全包 `try/catch`，預設展開（`false`），`localStorage` 不可用時仍可於本次頁面手動切換。
- `src/App.tsx`：
  - 新增 `.sidebar-head` 包裝 `.brand` 與 `.sidebar-collapse`（展開在「課序」右側，收起時透過 `flex-direction: column-reverse` 置於窄欄最上方，維持同一個 `<button>` DOM 以保留鍵盤焦點）。點擊區 `≥44×44px`，具 `aria-expanded` 與 `aria-label`。
  - 收起寬 64px，只顯示圖示；目前頁面保留底色與左側色條（含 `.sidebar-settings.active`）。
  - 提示採 `<div className="sidebar-tooltip" role="tooltip">` 固定定位渲染在 `<nav>` 外層（`z-index: 65`，高於側欄 20、低於小考 QR 70 與更新橫幅 1000），滑鼠懸停與鍵盤焦點皆即時顯示，不會被 `nav` 的 `overflow-y: auto` 裁切；捲動清單、`resize` 或按 `Escape` 即清除。
  - `平台設定`、`切換帳號`、`登出` 保持 `flex: 0 0 auto` 留在底部，不會被擠出畫面。姓名與版本號放進「師」頭像的提示（收起時 `tabIndex={0}` + `role="img"` + `aria-label`）。
  - 圖示全不重複（16/16 唯一）：`classroom`→`MessagesSquare`、`attendance`→`UserCheck`、`progress`→`LockOpen`、`zuvio`→`ClipboardList`、`diagnostics`→`Stethoscope`、`research`→`FlaskConical`。
  - 切換收合僅切換 `.app.sidebar-collapsed` 類別，不更動 `<main>` 或各分頁 `key`，未儲存編輯與捲動位置完全保留。
- `src/style.css`：
  - `.app` 定義 `--sidebar-width`（244px；`≤1150px` 為 215px；`≥851px` 且收合為 64px），`.sidebar` 寬度與 `.app > main` 左邊距共用此變數，無寬度動畫。
  - 所有收合樣式嚴格限定在 `@media (min-width: 851px)` 內；`≤850px` 抽屜維持 215px 完整名稱並隱藏收合鍵與提示，不受 `localStorage` 影響。

### B. 色系／字級移進 `.topbar`
- `src/App.tsx`：將 `<div className="prefs-bar"><ThemePicker /><FontSizePicker /></div>` 移入 `.topbar > .top-actions` 內，隨頁面捲走。
- `src/style.css`：
  - 移除 `.prefs-bar` 的 `position: fixed; z-index: 130`，改為彈性可換行排版。
  - 移除原本避讓固定偏好列的 `padding-right: 460px`、`html:has(.prefs-bar) { scroll-padding-top: 80px; }` 及手機版 `padding-top: 72px; min-height: 145px;`。
  - `.topbar` 改 `height: auto; min-height: 76px; flex-wrap: wrap;` 並用 `var(--surface)` 作底色，picker 與 `<select>` 設 `min-width: 0; max-width: 100%` 防止 390px 特大字級溢出。
  - 學生端 `.prefs-bar.student-guide-prefs`（`position: static; flex-wrap: wrap; margin-bottom: 18px;`）維持原狀未動。
- `src/update-banner.css`：移除已不再需要的 `html[data-platform-update] .prefs-bar`；保留 `html[data-platform-update] .sidebar { top: var(--platform-update-height); }`。
- `tests/preview.test.ts`：更新原本斷言教師端 `.prefs-bar` 為固定定位的測試，改驗證其位於 `.topbar` 內且非 `position: fixed`、可換行。

## 二、驗證結果

### 自動測試與建置
- `npm run check`（`CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`）：exit 0
  - `functions` build：113 個函式載入通過
  - `npm test`：518 pass / 0 fail（含新增 `tests/teacher-sidebar.test.ts` 5 項與更新後的 `tests/preview.test.ts`）
  - `npm run build`：`version:check` + `tsc -b` + `vite build` 通過（`built in 4.01s`）
  - `npm --prefix functions test`：220 pass / 0 fail
  - `npm run readability:check`：17/17 PASS（`screens: 4864`, `issues: 0`, `staticIssues: 0`, `errors: 0`）
- macOS／個人路徑自查：`grep -rn "/private/tmp\|/Users" tests/teacher-sidebar.test.ts tests/preview.test.ts src/sidebarPrefs.ts src/App.tsx src/style.css src/update-banner.css` → `CLEAN`（0 命中）。

### 實機截圖與教師操作性檢視（38 張，假資料）
證據資料夾：`/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-31/teacher-sidebar/`（保存至 2027-01-07）。

| 類別 | 截圖／項目 | 結果與觀察 |
|---|---|---|
| 後台寬度×字級×狀態 | `admin-{1440,1146,851,850,390}-{default,xlarge}-{expanded,collapsed}.png`（20 張） | 全數無水平溢出、`prefs-bar` 皆在 `.topbar` 內、零重疊。≥851px 收合鍵 ≥44×44px，展開寬 244/215px、收起 64px，底部按鈕未擠出。 |
| 抽屜隔離 | `admin-850-drawer-open-with-collapsed-pref.png` | `localStorage` 設收合時，850px 抽屜仍顯示 215px 完整名稱，無收合鍵。 |
| 七種色系 | `theme-{ocean,forest,violet,blossom,blossom-rose,blossom-violet,night}.png`、`theme-night-collapsed.png`（8 張） | 各色系側欄、收合鍵、頂端列色系／字級對比清楚；夜間模式 `.topbar` 改用 `var(--surface)` 深色底自然融合。 |
| 提示與保留狀態 | `tooltip-hover-nav-collapsed.png`、`tooltip-focus-avatar-collapsed.png` | 懸停「題庫管理」與鍵盤聚焦「師」頭像皆清楚浮出，未被 `nav` 裁切；`CourseEditor` 未儲存課名與 `scrollY=420` 切換前後一致，重整正確還原，`localStorage` 丟錯仍可手動切換；捲動後 `.topbar` 正確隨頁捲走。 |
| 更新橫幅 | `update-banner-{expanded,collapsed}.png` | 橫幅出現時側欄整體下移，`elementFromPoint` 命中 `.sidebar-collapse`，未遮擋。 |
| 點名投影（1366×768） | `proj-attendance-1366-{expanded,collapsed,fullscreen}.png` | 展開 `--proj=0.5685`（寬 1046px）→ 收起 `--proj=0.6663`（寬 1226px），切換不中斷點名；按〔全螢幕〕原生進入全螢幕（`--proj=0.7420`），側欄與頂端列完全隱藏。非全螢幕收起時因等比例放大，最底列按鈕略低於 768px 需捲動。 |
| 小考 QR（1366×768） | `proj-quiz-qr-1366-{announced,open}.png` | 候考〔投影 QR〕與開放中〔放大 QR〕皆滿足 `overlayZ=70`、`prefsPos=static`、`sidebarZ=20`、`blockedBy: []`，色系／字級與側欄皆不遮擋。**但發現既有排版缺陷**：見下方「未修既有問題」。 |

教師操作性結論：側欄收合與頂端列色系／字級在桌機與手機皆直覺順暢、點擊目標明確、無浮動遮擋；提示文字清楚。點名投影展開／收起／全螢幕皆可順利操作。

## 三、自修清單
1. `.topbar` 底色原為寫死 `#fff`，於夜間模式會與深色側欄反差刺眼；改用 `var(--surface)`（淺色系維持 `#fff`，夜間為 `#1d2b38`），並補夜間 `.breadcrumb` 文字色為 `var(--ink)`。
2. `.sidebar-settings.active` 補 `box-shadow: inset 3px 0 #72afd8;`，讓收合為窄圖示欄時「平台設定」選中態與其他頁籤一致。
3. `.sidebar-bottom` 加 `flex: 0 0 auto` 與 `.sidebar-identity` `min-width: 0; flex: 1; overflow-wrap: anywhere`，避免較長姓名或特大字級將 `切換帳號`／`登出` 擠出側欄。

## 四、誠實列出未修既有問題／未驗之處
1. **已於下方「五、補充任務」修畢**：原報告列出的 `.pq-qr-overlay` 折行裁切與夜間模式 `.metric` 白卡兩項皆已修正並驗證通過。
2. **未驗之處**：真實 iPhone／Android 手機與實體教室投影機操作（含實掃 QR）、正式登入環境實際 Firestore 讀寫、實體電腦睡眠喚醒下的 `visibilitychange`、Ubuntu 非 root 環境重播（本機為 macOS；本次未寫死個人路徑）。

## 五、補充任務（2026-12-31：A 時鐘校正／B QR 裁切／C 學生首頁比對／D 夜間白卡與實測）

> **上線部署順序**：**須先部署 `quizTeacherGet`、`examCenterSummary` 兩支後端函式，再發布網站。** 若網站先上線，舊後端沒有 `serverAt` 時前端會安全沿用本機時間，不出錯也不顯示誤差提示。

### A. 教師端時鐘校正
- **後端**：`functions/src/platformQuiz.ts`（`quizTeacherGet` 兩個 `return` 分支）與 `functions/src/examCenter.ts`（`examCenterSummary`）於回傳前加 `serverAt: Date.now()`。不新增任何 Firestore 讀寫、不改權限或其他欄位。
- **共用校正模組** `src/serverClock.ts`：
  - `captureServerClock`／`readServerClock`：以 `serverAt + Math.max(0, performance.now() - monoAt)` 推算伺服器時間，考試中途電腦自動對時不會跳動。
  - `clockWarningText`：誤差 `≥30` 秒時回傳「這台電腦的時間快（慢）約 ○ 分 ○ 秒，平台已自動校正，以畫面倒數為準。」；`<30` 秒或無 `serverAt` 時回傳空字串。
  - `shouldResyncAfterHidden`：同時比較 `performance.now()` 與 `Date.now()` 經過時間，任一 `≥60` 秒即觸發重讀（兼顧電腦睡眠時 `performance.now()` 可能停住）。
- **前端接入**：
  - `src/PlatformQuizTeacher.tsx`：`read()` 擷取 `serverAt`，所有使用 `now` 之處（自動開放倒數與 `due`、剩餘時間、QR 投影倒數、`scheduleValid` 與 `min`、學生預覽、已離開秒數）皆改用校正時間；警告只顯示在單場頁，不出現在 `QrOverlay`。
  - `src/ExamCenterTeacher.tsx`：`ExamCenterSummary` 擷取 `examCenterSummary` 的 `serverAt`（補考監看存在且隱藏 `≥60` 秒回來時重讀一次且保留 `picked`），傳入 `MakeupMonitor` 計算剩餘時間並顯示誤差警告；`ExamCenterExport` 的匯出檔時間未動。
  - `src/platformQuizApi.ts`：`QuizTeacherView` 型別補 `serverAt?: number`。
- **實測結果**（`followup/followup-metrics.json`）：
  - 快 2 分（開放中）：教師 `300s`、QR `300s`、學生對照 `300s`（誤差 0s），顯示快約 2 分 0 秒提示，`QrOverlay` 內警告數 `0`。
  - 考試中途將 `Date.now()` 調慢 2 分鐘：2.2 秒後倒數 `300 → 298`（未跳動）。
  - 模擬隱藏 65 秒回來：`quizTeacherGet` 呼叫次數 `1 → 2`（重校 1 次）。
  - 慢 2 分（候考）：顯示慢約 2 分 0 秒提示，自動開放倒數正確。
  - 差 10 秒：警告數 `0`。無 `serverAt`：警告數 `0`、0 JS 錯誤。
  - 補考監看（快 2 分）：顯示 `4 分 00 秒`（`240s`）與預期 `240s` 一致並顯示警告。

### B. 小考 QR 投影（`src/platform-quiz.css`）
- 只改 `.pq-qr-overlay` 相關樣式：改採 CSS Grid（寬螢幕並排 `minmax(0, auto) minmax(260px, 1fr)`，`≤1023px` 上下堆疊），`img` 依視窗等比例縮小並保留 `padding: clamp(8px, 1.4vh, 14px)` 白色留白（`padLeft ≥ 8px`），`overflow: hidden`。
- 實測 **20/20 全數通過**（`1920×1080`、`1440×900`、`1366×768`、`1146×575`、`390×844` × `default`／`xlarge` × `announced`／`open`）：QR、倒數、網址、〔關閉（Esc）〕皆完整在視窗內且無捲動。截圖存於 `followup/qr-matrix/`，並已親眼檢視 `1920×1080`、`1366×768`、`1146×575`、`390×844` 關鍵圖。

### C. 學生首頁比對（`origin/main` vs `feature/teacher-sidebar`）
- 初次比對抓到 2 項外溢差異：① `html:has(.prefs-bar)` 移除後 `scroll-padding-top` 從 `80px` 變 `auto`；② `.prefs-bar` 的 `align-items: center` 與 picker 的 `max-width`/`min-width`/`white-space` 影響到學生首頁 `1280px` 高度（`43→41px`、`50→46px`）。
- 修正：將新增規則全部限定在 `.topbar` 內，並補回 `html:has(.prefs-bar.student-guide-prefs) { scroll-padding-top: 80px; }`。
- 複驗結果：`390×844`／`1280×800` × `default`／`xlarge` 四組皆為 `changes: {}`（零差異）。截圖存於 `student-diff/`。

### D. 夜間 `.metric` 卡片與切換側欄實機測試
- `src/style.css`：`.metric` 底色改 `var(--surface)`，夜間模式補 `.metric > span` 為 `var(--muted)`。實測底色 `rgb(29, 43, 56)`（`#1d2b38`），對比度 `span` 8.52:1、`strong` 12.80:1、`small` 8.52:1；晴空粉外觀不變。截圖：`followup/theme-night-metrics-{expanded,collapsed}.png`、`followup/theme-blossom-metrics-check.png`。
- 新增 `tests/teacher-sidebar-browser.test.ts`：於真實 Chromium 進入「課程與教材」輸入未儲存文字並捲動，切換側欄兩次（收合→展開）確認文字與 `scrollY` 皆保留，再收合重整確認還原收合狀態，並驗證夜間 `.metric` 底色非白底。

### 補充驗證結果
- `npm run check`（`CHROME_PATH`）：exit 0 — 後端建置 113 函式、`npm test` 524/524 PASS、`npm run build` PASS（3.97s）、`functions` 220/220 PASS（含 `quizTeacherGet` 與 `examCenterSummary` 的 `serverAt` 斷言）、`readability:check` 17/17 PASS（4864 screens、0 issues）。
- `npm run quiz:emulator`：exit 0 PASS。
- `npm run quiz:auto-open`：exit 0 PASS。
- macOS／個人路徑自查（含新增與修改檔）：`CLEAN`（0 命中）。
- 截圖總計保存至 2027-01-07（`/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-31/teacher-sidebar/`）。
