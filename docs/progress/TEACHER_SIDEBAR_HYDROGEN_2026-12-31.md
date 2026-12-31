# 教師端側欄收合與色系／字級移位報告（2026-12-31，Hydrogen）

## 給 Claude 的摘要
- 分支與基準：`feature/teacher-sidebar`（worktree `.worktrees/teacher-sidebar`），基準 `origin/main` 1.22.0 `58b980ae`。
- 改動檔案：`src/sidebarPrefs.ts`（新增）、`src/App.tsx`、`src/style.css`、`src/update-banner.css`、`tests/preview.test.ts`、`tests/teacher-sidebar.test.ts`（新增）。未動 `AttendanceAdmin.tsx`、`PlatformQuizTeacher.tsx`、`platform-quiz.css`、學生端、Functions、rules、版號。
- 檢查結果：`npm run check` 全過 — 後端建置 113 函式、`npm test` 518/518 PASS、`npm run build` PASS、`functions` 220/220 PASS、`readability:check` 17/17 PASS（4864 screens、0 issues）。
- 實機截圖：38 張（全用假資料），存於 `課程平台-驗收證據/2026-12-31/teacher-sidebar/`，截圖保存至 2027-01-07。
- 投影驗證（1366×768）：點名展開/收起/全螢幕皆正常縮放且不中斷；小考 QR（候考／開放中）已無側欄與色系／字級遮擋（`blockedBy: []`）。
- 偏離／做不到／未驗之處：①未修改 `platform-quiz.css`，但實測發現既有問題：`.pq-qr-overlay` 在 1366×768 因 `flex-wrap: wrap` 配大圖 `min(80vh, 70vw)` 且無 `overflow: auto`，倒數／URL／關閉鈕會折到下方裁掉。②未在真實手機／實體投影機與正式登入環境實點。③夜間模式既有 `.metric` 白卡不在本次範圍。
- 建議 Claude 抽查 5 項：
  1. `src/sidebarPrefs.ts` 與 `src/App.tsx` 收合狀態讀寫、16 項不重複圖示與固定定位提示（不受 `<nav>` `overflow-y: auto` 裁切）。
  2. `src/style.css` `--sidebar-width`、`@media (min-width: 851px)` 收合作用域、`.topbar .prefs-bar` 與夜間模式 `.topbar` 底色。
  3. `tests/preview.test.ts` 與 `tests/teacher-sidebar.test.ts` 斷言是否符合新規則。
  4. `tooltip-hover-nav-collapsed.png`、`tooltip-focus-avatar-collapsed.png`、`update-banner-collapsed.png`。
  5. `proj-quiz-qr-1366-open.png`（確認是否另開小案修 `platform-quiz.css` 的 QR 滿版排版）。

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
1. **既有問題（未動 `platform-quiz.css`／`PlatformQuizTeacher.tsx`，依交辦規則 14）**：`src/platform-quiz.css` 第 218–224 行 `.pq-qr-overlay` 採 `flex-wrap: wrap; gap: 40px; padding: 24px;` 且無 `overflow: auto`，搭配 `img { width: min(80vh, 70vw); }`（1366×768 下為 614px）。右側文字含長網址 `<code>` 時整欄被折到 QR 下方並裁出視窗（如 `proj-quiz-qr-1366-open.png` 下方「剩餘 04:50」被切半、`關閉` 鈕在畫面外）。建議另開小案將 `.pq-qr-overlay` 改為不折行的 `flex-wrap: nowrap`（桌機）或縮小圖片並補 `overflow: auto`。
2. **既有問題（未動 `.metric` 樣式）**：夜間模式下首頁 `.metric` 統計卡片仍維持白底淺字（`theme-night-collapsed.png` 可見），屬原本樣式範圍外問題。
3. **未驗之處**：真實 iPhone／Android 手機與實體教室投影機操作、正式登入環境的實際 Firestore 讀寫、Ubuntu 非 root 環境重播（本機為 macOS；本次未動後端與腳本路徑）。
