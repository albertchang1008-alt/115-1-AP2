# 教師端側欄收合與色系／字級移位報告（2026-12-31，Hydrogen／Helium 返修二）

## 給 Claude 的摘要
- 分支與接續：`feature/teacher-sidebar`（worktree `.worktrees/teacher-sidebar`），接續 `954c8938`、`51e60c37`、`fd8efc39`，本次由 Helium 完成返修二兩項補強。
- 上線順序提醒：**須先部署 `quizTeacherGet`、`examCenterSummary` 兩支函式，再發布網站**（後端在返修／返修二未再更動）。
- 返修二改動檔案：`src/PlatformQuizTeacher.tsx`、`tests/platform-quiz-inline-qr.test.ts`。未動後端、學生端、點名、版號。
- **測試執行狀態（依教師 12:30 指示）**：本次 **未執行** `npm run check`、`npm test`、`npm run build`、emulator 與整套瀏覽器檢查；新增測試案例已寫入 `tests/platform-quiz-inline-qr.test.ts`，留待 Claude 看完程式後一併執行。**不可視為已通過。**
- 獨立截圖驗證（`fix2/`，未跑測試套件）：34 人假資料、18 人作答中、只點一下 QR 不手動捲動 — `1366×768`（`scrollY=228`）與 `1366×650`（`scrollY=302`）皆完整顯示標題列、400×400 QR、`點一下縮回`、倒數、現在時間、人數、需要注意與 **全部 18 顆遮名學生按鈕（`clippedChips: 0`、`overflowPx: 0`）**。
- 截圖存於 `課程平台-驗收證據/2026-12-31/teacher-sidebar/fix2/`（保存至 2027-01-07）。
- 建議 Claude 抽查 4 項：
  1. `src/PlatformQuizTeacher.tsx`：`qrZoomState = { key: sittingKey, on }` 與 `qrAllowed = state === 'announced' || state === 'open'`（確保 `announced → open` 逐次 render 皆維持放大與遮名，零真名閃現；換場次、撤回、結束、公布立即收合）。
  2. `src/PlatformQuizTeacher.tsx`：`zoomQr`／`unzoomQr` 的捲動保存、避開 `.platform-update-banner` 定位捲動（`behavior: 'auto'`）與還原邏輯（`announced → open` 不再捲動）。
  3. `tests/platform-quiz-inline-qr.test.ts` 新增的第 4–6 段測試（自動開放／手動開放 `MutationObserver` 零真名、換場次／結束縮回、捲動與還原）。
  4. `fix2/zoomed-1366x768.png` 與 `fix2/zoomed-1366x650.png`。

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

## 六、返修（2026-12-31 11:36 教師定案版，Helium）

### 實作項目（A–F）
- **A. QR 原地放大（開放中）**：移除〔放大 QR〕獨立按鈕，改由 `InlineQrButton` 將 100px QR 本身做成按鈕（`aria-expanded`、「放大 QR／縮小 QR」），下方小字「點一下放大／點一下縮回」。放大後移至右側獨立欄 `.pq-qr-pane`，左側保留剩餘時間、進度、需要注意與作答中。尺寸採 `clamp(400px, 52vh, 640px)`（1366×768 為 **400px**，1920×1080 為 **562px**）；`≤1023px` 時 QR 自成一列、寬度不超出畫面（390×844 為 328px）。四周留白由 3 格改為 **4 格**（`qr.createDataURL(scale, scale * 4)`，放大用 `scale=10`）。離開該場或 `state` 改變時重設回平常，不存 localStorage。
- **B. 候考（已公告、未開放）**：移除〔投影 QR〕，改放同款 `InlineQrButton`（待公告 `prepared` 時仍不顯示）；自動開放時間、倒數、作答時長與〔複製學生連結〕皆保留。
- **C. 放大時自動遮名**：以 `const effectiveMasked = masked || qrZoomed;` 衍生控制所有 `displayName(id)`（含候考應考名冊、需要注意、作答中、已交卷與個別延長面板）。放大期間〔遮名〕核取方塊勾選且停用並註明「（QR 放大時自動）」；候考同步顯示「遮名（QR 放大時自動）」；縮回後還原教師原本的勾選狀態。
- **D. 現在時間**：開放中在倒數下方顯示 `現在 HH:mm:ss`（台灣時間 24 小時制、`aria-live="off"`、字級 18px 小於倒數 60px），候考於資訊格顯示 `現在 HH:mm:ss`（`aria-live="off"`），兩者皆吃既有的伺服器校正時間每秒更新。
- **E. 移除舊投影畫面**：刪除 `QrOverlay` 元件、`bigQr` 狀態與所有 `.pq-qr-overlay` 樣式；更新 `tests/platform-quiz-routes.test.ts` 與 `scripts/platform-quiz-browser.mjs` 改驗原地放大、自動遮名、`aria-expanded` 與 `Escape` 縮回。
- **F. 兩項錯誤修正**：
  1. `PlatformQuizTeacher.tsx`：`read(preserveEdits = false)` 透過 `lastServerRef` 比對前一次伺服器值；隱藏 60 秒回來校時與到點重讀（`due`）傳 `true`，**不覆蓋未儲存的限時或開放時間**；無未儲存編輯時正常更新；教師按儲存／公告／開放等動作維持 `read(false)`。
  2. `ExamCenterTeacher.tsx`：`load()` 在 `examCenterSummary` 回傳當下立即 `captureServerClock(first.serverAt)`，不再等到 `examCenterRebuild` 跑完才擷取。

### 與對照圖並排比對（`1366×768`，左欄收起，34 人假資料）
- `1366x768-default-open-normal.png` vs `mockup/A_平常.png`：
  - **一致**：左欄收合 64px、頂端列色系／字級、上方狀態卡右側 100px QR＋「點一下放大」、倒數下方 `現在 HH:mm:ss`、`需要注意` 與 `作答中 18`（8 欄 × 3 列）。
  - **實機多出的既有元素**：保留「試務中心」標題、五個分頁鈕、「← 示範甲班的小考」返回鈕、頂端列〔預覽前台〕與「已登入」、〔關閉監看〕〔重新整理〕、`全部切出紀錄`、`點名字可個別延長`。
- `1366x768-default-open-zoomed.png` vs `mockup/C_點QR放大_400px.png`：
  - **一致**：右側獨立白框 400×400px QR＋「點一下縮回」、自動勾選 `遮名（QR 放大時自動）`、全部姓名遮為 `王O明`、左側剩餘時間與進度條並排。
  - **差異與誠實說明**：①因實機保留外層「試務中心」標題＋分頁列＋返回鈕（約 280px），`1366×768` 放大時總高度 `scrollH=996px`（需略向下捲才能看到最底列 3 顆學生名、`已交卷 14` 列與「點一下縮回」）；`1920×1080` 下整頁 `1140px`，左欄為 `6×3` 與對照圖幾乎相同。②`1366×768` 左欄 `作答中 18` 為 `5 欄 × 4 列`（示意圖無外層 padding 為 `6×3`）。③`54` 人示範 `pq-browser/teacher-qr-1920.png` 中，5 字合成名 `合OOO4` 在 `170–210px` 寬的 `需要注意` 欄會折 2 行（一般 3 字中文名如 `王O明` 不折行）。

### QR 解碼與驗證結果
- OpenCV `cv2.QRCodeDetector` 解碼 10 張放大 QR 截圖（`1920×1080`、`1366×768` 預設／特大、`1146×575`、`390×844` × 候考／開放中）：**10/10 皆與學生連結完全相符**（`helium-fix/helium-metrics.json`）。
- 全部 20 張截圖零水平溢出。
- `tests/platform-quiz-inline-qr.test.ts`：**PASS**（點擊／Enter／Esc 放大縮回、400px／562px 尺寸下限、自動遮名含個別延長與候考名冊、未勾與已勾兩種還原、電腦快 2 分鐘仍顯示正確台灣時間、`aria-live="off"`、隱藏 65 秒後重呼校時且保留未儲存限時與開放時間、儲存後照現況更新、`examCenterRebuild` 延遲 5 秒時校時誤差 ≤1 秒）。
- `tests/platform-quiz-routes.test.ts`：**PASS**。
- `scripts/platform-quiz-browser.mjs`：**57/57 measuredScreens PASS**、`problems: []`。
- `npm run quiz:emulator`：**exit 0 PASS**。
- `npm run check`（`CHROME_PATH`）：exit 0 — 後端建置 113 函式、`npm test` **525/525 PASS**、`npm run build` PASS（3.93s）、`functions` **220/220 PASS**、`readability:check` **17/17 PASS**（4864 screens、0 issues）。
- macOS／個人路徑自查：`CLEAN`（0 命中）。

### 自修清單（返修期間）
1. `src/zuvio-exams.css` 原設 `.zuvio { max-width: 1100px; }`，使寬螢幕放大 QR 時右側出現大塊空白且左欄被擠成 2 欄；於 `src/platform-quiz.css` 補 `.zuvio:has(.pq-live), .zuvio:has(.pq-pre-body.qr-zoomed) { max-width: none; }` 恢復完整寬度。
2. 放大 QR 時 `.pq-live-progress` 原保留空第 3 欄，造成進度條折到計數上方；改設 `grid-template-columns: minmax(150px, auto) minmax(0, 1fr);` 維持並排。
3. 晴空粉主題的 `button:not(.primary):hover` 會把 QR 按鈕底色染粉；補 `.zuvio button.pq-qr-tile, .zuvio button.pq-qr-tile:hover { background: #fff; }` 確保留白恆為純白。
4. 緊湊 `.pq-live-head` 間距與字級，使 `1366×768` 預設放大時整列不換行。

## 七、返修二（2026-12-31 12:30，Helium）

### 實作內容
1. **候考轉開放時保持放大與遮名（零真名閃現）**：
   - `src/PlatformQuizTeacher.tsx` 將原本的 `qrZoomed` 布林值與 `useEffect([courseId, sittingId, state])` 重設邏輯，改為綁定場次鍵的狀態 `qrZoomState: { key: sittingKey, on: boolean }`，並於 render 當下直接衍生：
     - `const qrAllowed = state === 'announced' || state === 'open';`
     - `const qrZoomed = qrAllowed && qrZoomState.key === sittingKey && qrZoomState.on;`
     - `const effectiveMasked = masked || qrZoomed;`
   - `announced → open`（時間到自動開放或教師手動按〔開放作答〕）期間，`sittingKey` 相同、`qrAllowed` 皆為 `true`，`qrZoomed` 與 `effectiveMasked` 在**每一次 render**都保持 `true`，不會出現真名閃現，也不會再捲動。
   - 換場次（`key` 不同）、撤回公告（`→ prepared`）、結束批改（`→ closing`）、公布（`→ released`）時，render 當下即刻收合，並由 `useEffect` 清理狀態與捲動記錄；縮回後遮名恢復教師原本的 `masked` 設定。
2. **放大後自動捲到定位、縮回還原**：
   - 點 QR 放大（`zoomQr`）時記錄 `savedScrollYRef.current = window.scrollY` 並標記 `pendingScrollRef.current = true`。
   - 放大後 `useEffect` 讀取 `.platform-update-banner` 的 `getBoundingClientRect().bottom`（無橫幅時為 `0`），以 `behavior: 'auto'`（無動畫）將場次標題列（開放中為 `.pq-live-head`、候考為 `.pq-teacher-actions`）捲到 `bannerBottom + 8px`。
   - 縮回（`unzoomQr` 或 `Escape`）時以 `behavior: 'auto'` 還原至 `savedScrollYRef.current`。候考轉開放時 `pendingScrollRef.current` 已為 `false`，不會再次捲動。

### 測試狀態（未執行）
- **依教師 12:30 指示，本次未執行** `npm run check`、`npm test`、`npm run build`、`quiz:emulator` 與整套瀏覽器檢查；以下案例已寫入 `tests/platform-quiz-inline-qr.test.ts`，留待 Claude 看完程式後一併執行（**未執行，不列為通過**）：
  - 候考放大 QR 後「自動開放」（隱藏 65 秒觸發重讀）與「手動開放」兩種流程，掛 `MutationObserver` 逐次檢查均無真名露出、QR 維持放大、不再次捲動、縮回後恢復原本未勾遮名。
  - 換場次與結束測驗時自動縮回 QR。
  - 放大後標題列捲至視窗頂端附近、縮回後還原原本 `scrollY`。
- macOS／個人路徑自查（`src/PlatformQuizTeacher.tsx`、`tests/platform-quiz-inline-qr.test.ts`）：`CLEAN`（0 命中）。

### 獨立截圖量測（`fix2/`，34 人假資料、18 人作答中、左欄收起，只點一下 QR 不手動捲動）
- `fix2/zoomed-1366x768.png`（`scrollY=228`）：`head` `82..126`、`qrImg` `155..555`（400×400）、`clock` `181..241`、`now` `243..273`、`counts` `201..261`、`activeCard` `300..648`、`attentionCard` `300..596`；**18/18 遮名學生按鈕完整可見（`clippedChips: 0`、`overflowPx: 0`）**。
- `fix2/zoomed-1366x650.png`（`scrollY=302`）：`head` `8..52`、`qrImg` `81..481`（400×400）、`clock` `107..167`、`now` `169..199`、`counts` `127..187`、`activeCard` `226..574`、`attentionCard` `226..522`；**18/18 遮名學生按鈕完整可見（`clippedChips: 0`、`overflowPx: 0`）**。
- 兩張截圖皆已親眼檢視：完整 QR、倒數、現在時間、人數、需要注意、作答中 18 人、`已交卷 14` 與 `點一下縮回` 全數清楚可見、零裁切。
- 截圖保存至 2027-01-07。
