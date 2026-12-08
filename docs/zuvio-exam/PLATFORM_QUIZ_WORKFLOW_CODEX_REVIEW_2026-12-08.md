# 給 Claude 的摘要

- **#80 獨立審查為 FAIL。** 審查 `feature/platform-quiz-workflow` 的 `9a9efea3`（基準 `314f638d`、版本 1.17.8）。Git 工作樹正常，以提交的乾淨副本重跑，現有未提交修改排除於本輪。
- **阻擋 3 項。** ① 批次收據不限量，刪單場／整卷後仍會回成功與失效 ID。② 硬刪的使用證據未完整放進交易，舊 Zuvio 有匯入預覽可遭刪場，情緒資料也有競態。③ 舊 Zuvio 場次重整會進平台控制並顯示「找不到小考」。
- **指定檢查全數 PASS，0 fail、0 skipped。** 前端 390/390、後端 165/165、入口 81 支。可讀性 17/17 份共 4,864 畫面。Emulator 54 人進場與交卷各 0 失敗，瀏覽器 57 畫面與 6 項生命週期，路由及 UI 2/2。
- 本輪交付本報告、根目錄佇列 #80 及週誌。版號 1.17.8。本機 macOS 非 root 重跑，Ubuntu 非 root 執行及教師手機實點待後續。#79 維持獨立審查，與 #80 都 PASS 後再整合 1.17.10。
- 請抽查 ① `functions/src/zuvioExams.ts:372–424` 的收據生命週期 ② 同檔 `471–637` 的清理與交易 ③ `src/ZuvioExams.tsx:53–61,187–230` 的場次恢復 ④ `functions/src/platformQuiz.ts:523–529` 與學生撤回補測 ⑤ 測試的 TAP 摘要、`emulator-review.log` 與 `browser/summary.json`。

# #80 平台小考流程改版獨立審查（2026-12-08）

審查範圍為 `62e6c5e4`、`8c9feb12` 及 Hydrogen 報告提交 `9a9efea3`。工作樹 `.worktrees/platform-quiz-workflow` 經 `git worktree list --porcelain`、`git -C … branch --show-current`、`rev-parse` 確認可用，無須修復。工作樹原有程式、測試修改及驗證草稿予以保留。重跑期間 Antigravity 已另提交修補 `e4d7dec6` 與報告 `5e5fc4cb`。本報告的獨立重跑與結論只適用於指定的 `9a9efea3`。下一棒先讀 `PLATFORM_QUIZ_WORKFLOW_FIX_HYDROGEN_REPORT_2026-12-08.md`，確認修補版是否仍有建刪循環造成的收據累積，以及情緒與其他使用證據的交易缺口。以下程式行號均以 `9a9efea3` 為準。無合併、推送、部署、實際課程旗標或學生資料操作。

## 一、a–g 專項審查

| 項目 | 判定及定位 |
|---|---|
| a．批次原子性及 30 場限制 | **PASS。** `functions/src/zuvioExams.ts:337–369` 先做輸入檢查。`374–379` 在同一交易讀考卷、用量及收據，`385–415` 檢查發布班級、總上限、名冊及每筆限時，`416–423` 才寫控制文件、場次、用量與收據。課程發布資訊來自交易前的教師權限讀取（`55–61,338,388`）。第二班限時無效時，場次、控制文件、用量及收據均無變更。28 場加 2 成功，第 31 場被拒（`emulator-review.log` 的 `CODEX_BATCH`）。 |
| a．`requestId` 重送及容量 | **FAIL。** `functions/src/zuvioExams.ts:372–385,416–423,536–547,623–637`。考卷與場次存在時，同一 ID、同一內容回原場次。同一 ID、不同內容被拒。收據在考卷存在檢查前回傳，單場刪除後回傳已刪場次，整卷刪後仍可回成功。建一批再刪一場能一直累積收據，30 是當下場次上限，無收據上限、到期或回收。本輪合成證據的收據數由 1 增至 2，刪卷後仍 2 筆，兩種刪除後均回到失效場次（`CODEX_RECEIPTS`）。 |
| b．追加可使用班級 | **PASS。** `functions/src/zuvioExams.ts:435–466` 使用 `c.published.classIds` 與 `c.published.units`。班級適用次單元由 `visibleTo` 取發布版（同檔 `107`、`shared/model.ts:421–429`）。新增班逐一驗證每個次單元。平台考卷以合併後的班級清單檢查測試／正式隔離（`functions/src/platformQuiz.ts:622–624`、`shared/answerIntegrity.ts:92–94`）。交易只更新 `classIds`（`465`），保留 `items`、`score`、`sittings`、原始 `contentSha256` 及用量。發布資料是請求開始時的快照。 |
| c．撤回後端 | **PASS。** `functions/src/platformQuiz.ts:504–529` 在交易核對授權、場次、`ctl`、`round`，並限 `announced`、第 0 輪才撤回。班級訊號以課程／班級取址（`122`），只有當下文件的 `sittingId` 符合本場才刪（`525–528`），因此同班其他場與別班訊號保留。`595–598` 將考卷場次及控制改回 `prepared`，撤回不重建班級訊號。 |
| c．撤回學生畫面 | **PASS。** `src/platformQuizApi.ts:26–31` 將已刪訊號送成 `null`。`src/PlatformQuizStudent.tsx:176–211` 使課程頁移除候考卡，深連結保留場次並重新取狀態。`242–265,351–355,131–147` 清掉舊等待畫面、顯示「公告已撤回」。重整時 `quizGet` 從 `withdrawnAt` 回撤回狀態（`functions/src/platformQuiz.ts:200–213`）。合成監聽器補測覆蓋已在候考時收到刪除事件、深連結重整、課程卡消失與重整（`withdraw-browser.log`）。 |
| d．未使用場次／考卷硬刪 | **FAIL。** `functions/src/zuvioExams.ts:477–496,502–539,558–581,585–629`。交易內鎖住考卷、控制、目前情緒狀態與班級訊號，檢查成績旗標及開考歷史。單場也在交易內查分析和考前練習快取。成績、情緒回應、sessions、events 的集合查詢仍在交易外。整卷的分析、考前練習和預覽查詢也在交易外，單場完全沒有預覽檢查。 |
| d．與開考／學生資料競態 | **平台正常開考受保護，整體清理仍 FAIL。** `functions/src/platformQuiz.ts:237–261,504–509,550–568,595–598`。開考、作答開始及刪除依同一控制文件交易，學生只在 `open` 才建新 session，刪除遇到開考狀態或歷史時間戳便拒絕。Emulator 另覆蓋刪除對公告只有一方成功。舊 Zuvio 匯入確認會讀寫考卷（`functions/src/zuvioExams.ts:770–794`），但預覽單獨寫在子集合（`734–741`）。課前情緒回應只寫子集合、不更新考卷或目前狀態（`1095–1124`）。若學生在清理的空查詢後送出、老師在清理交易前切到另一場情緒簽到，交易看到的已是新狀態，仍可能刪掉已有學生資料的舊場／卷。子集合回應會成為孤立資料，教師介面失去對應場次紀錄。此競態由程式追查，未以時序補測重現。 |
| e．Firestore rules | **PASS。** 此案對 `firestore.rules` 零變更。現有精確允許規則只有監看、事件與訊號等已列路徑（`firestore.rules:19–48`），`49` 預設拒絕。Emulator 對 `batchRequests`、`zuvioCleanupLog` 實測教師、學生、未登入的 get、list、write 皆拒絕，共 18 次（`CODEX_RULES`）。 |
| f．Firestore 新增週期讀取 | **PASS。** 候選相對基準的前端 diff 新增 `setInterval` 0 處、`onSnapshot` 0 處。既有老師 1 秒純畫面倒數（`src/PlatformQuizTeacher.tsx:281–285`）延伸到待公告、已公告，背景未主動暫停，每 tick 0 次讀取。學生既有 250ms 倒數同為本地狀態（`src/PlatformQuizStudent.tsx:266–270`），背景未主動暫停，每 tick 0 次讀取。新增教師誤開學生網址的 `quizTeacherGet` 每次進頁核對一次（`src/PlatformQuizTeacher.tsx:105–122`），伺服器按狀態讀控制、名冊或已存在的場次資料（`functions/src/platformQuiz.ts:454–489`）。「已封存」改用一次 `listExams(true)`，相同後端查詢上限 200 筆，切換篩選在記憶體（`src/ZuvioExams.tsx:429–440`、`functions/src/zuvioExams.ts:220–231`）。 |
| g．待教師裁定政策 | **PASS。** `functions/src/platformQuiz.ts:493–498,572–601` 仍只有既有的結束與補考等操作，另加公告前撤回。已開放場次無作廢分支。成績結算（`367–417`）、彙總（`functions/src/zuvioExams.ts:1446–1482`）無作廢成績排除。分數／正解／解析仍依本場結算及既有情緒條件送出（`functions/src/platformQuiz.ts:164–195,407–412`），無等其他班的閘門。 |

### 既有監聽與輪詢的讀取量

- 小考學生班級訊號監聽無固定間隔，背景解除，回前景重訂閱（`src/PlatformQuizStudent.tsx:168–196`）。目標為 1 份 `quizSignals` 文件，存在的訊號經規則查 scope、課程、名冊，最多 3 份相依讀取（`firestore.rules:23–37`）。訊號變化可能觸發一次 `quizGet`，其查詢為場次控制＋該生 session 共 2 份，有 session 時再查考卷和情緒回應 2 份，另有授權查課程和名冊（`functions/src/platformQuiz.ts:200–213`、`functions/src/index.ts:172–199`）。
- 開考時教師監看無固定間隔。背景解除（`src/PlatformQuizTeacher.tsx:177–224,276–278`），監聽 1 份摘要及最多 500 筆事件的查詢，逐筆變更由 Firestore 送出（`src/platformQuizApi.ts:10,33–42`）。這些是查詢範圍，帳單讀取量受實際資料與連線變化影響。
- 基準仍有課程刷新 15 秒與情緒快篩 5 秒，兩者都加開前景聚焦刷新，背景皆無程式暫停（`src/App.tsx:260–275,2217–2231`）。15 秒每次一般由授權取課程與名冊各 1 份（`functions/src/teaching.ts:686–696`、`functions/src/index.ts:172–199`）。5 秒每次另查情緒狀態 1 份，有開放狀態時再讀考卷，符合班級再讀該生回應，合計授權外 1–3 份（`functions/src/zuvioExams.ts:1053–1069`）。這兩個既有輪詢延續到 #80，整合版須驗證 #79 的處理。

## 二、Hydrogen 抽查與修正清單

| 抽查 | 查核結果 |
|---|---|
| 教師誤開學生連結、同場兩個管理入口、重整與返回 | 平台場次角色分流、權限、分頁與返回通過（`src/App.tsx:193,291–306,384–400`、`src/ZuvioExams.tsx:140–182`）。舊 Zuvio 重整見阻擋 ③。 |
| 分秒、學生預覽、複製、投影、名冊與鎖鈕 | 專項測到 990 秒顯示 16 分 30 秒，未存限時會鎖公告與開放，唯讀預覽不觸發作答 API（`src/PlatformQuizTeacher.tsx:332–400`、`tests/platform-quiz-routes.test.ts:200–229`）。待公告仍顯示預估截止及複製／投影，與規畫的分階段顯示有差異，依 Claude 12/8 覆核於教師實點前修正。 |
| 批次建場、追加班級及封存 | 三班各自待公告及逐班覆寫通過。隔離、追加後原建卷重送、封存篩選／還原與歷史報表讀回均有 Emulator 或 UI 斷言（`scripts/platform-quiz-emulator.mjs:309–385`、`tests/platform-quiz-workflow-ui.test.ts:211–284`）。 |
| 學生入口、撤回與舊歷史資料 | 錯班、未列入名冊、未公告、候考、開放及結束狀態通過合成瀏覽器。撤回見第一節。同卷清理其他場次後，既有合成報表的 54 筆成績仍在（`scripts/platform-quiz-emulator.mjs:338–383`）。 |
| 操作摘要與確認 | 單場／整卷刪除有確認介面（`src/ZuvioExams.tsx:454–477,662–684,727–753`），`functions/src/zuvioExams.ts:546–548,635–637` 的清理 log 寫考卷標題、ID、班級、場次和教師操作資訊。 |

1. **批次收據。** 重送先確認考卷及收據內全部場次存在，平台場次亦確認控制文件，任一消失應回狀態錯誤。定義收據上限或保留期限、刪卷一併清除或失效化。已失效的同一請求不可再建場。回歸要覆蓋刪單場、刪卷、建刪循環與正常／不同內容重送。
2. **硬刪的使用證據與寫入競態。** 讓有作用的 session、作答、情緒回應、事件、分析與有效匯入預覽在刪除交易內受查詢或有交易一致性的使用標記保護。預覽建立／確認與清理應共用場次存在及狀態檢查，定義過期預覽的清理方式。覆蓋預覽對刪除、情緒回應對刪除、學生開考對刪除，確認有資料者及歷史報表均保留。單場有有效匯入預覽仍可刪已由同一提交的前一輪 Emulator 實測（2026-12-07 `PLATFORM_QUIZ_WORKFLOW_CODEX_VERIFY` 的 `extra-emulator-2.log`）。
3. **舊 Zuvio 場次重整。** 還原 hash 後必須先以後端資料確認場次存在及作答模式。`src/ZuvioExams.tsx:53–61,187–230` 在 `row` 尚未取回時直接走平台管理。實際補測初次能匯入，重整後「找不到小考」、匯入入口消失（`legacy-reload.log` 預期重現 FAIL）。修後同測兩種入口及舊網址、找不到場次，以及平台回歸。

## 三、教師待裁定選項

1. **已開放場次作廢**可維持結束與封存，或另做受控作廢。若開放作廢，請選擇是否包含已點入未交卷的場次、是否可撤銷及保留稽核欄位。
2. **成績排除**可維持現在彙總，或將已作廢場次排除於一般成績、匯出及班級統計，原始作答與分數留給教師追溯。
3. **跨班正解公布**可維持各班結算後公開本人分數、正解及解析，或分數照常公布而正解與解析等同卷已排定的正式場全數收卷。若先考班已見正解，可選擇禁止追加並改用複製新卷，或追加前明示並要求教師確認。

## 四、本輪實跑與證據

| 指定檢查 | 實跑結果 | 證據 |
|---|---|---|
| `READABILITY_ALL=1 npm run check` | **PASS**。81 個 Functions 入口、前端 390/390、後端 165/165（兩組皆 0 fail、0 skipped），版本 1.17.8 和正式建置通過。全量可讀性 17/17，共 4,864 畫面，fail 0、skipped 0、issues 0、staticIssues 0、errors 0。 | `npm-check.log`、`readability-summary.json` |
| `firebase emulators:exec --only firestore --project demo-platform-quiz "node scripts/platform-quiz-emulator.mjs"` | **PASS**，exit 0。合成 54 人進場與 54 人交卷各 0 失敗，班級與教師規則、三班批次、追加、撤回、刪除對公告、隔離與封存還原斷言皆執行。 | `emulator.log` |
| `node scripts/platform-quiz-browser.mjs --out ../browser` | **PASS**，57 畫面、0 problems，6 項監看生命週期全部執行。保留預設 60 秒觀察窗。 | `browser.log`、`browser/summary.json` |
| `tsx --test tests/platform-quiz-routes.test.ts tests/platform-quiz-workflow-ui.test.ts` | **PASS**，2/2、0 fail、0 skipped。390px 預設與 1.3 倍特大通過自動檢查，學生內文字級達 18px 基準、按鈕高至少 44px、無橫向溢出。 | `routes-workflow-ui.log`、`browser/student-error-390-*.png` |
| 獨立補測 | 撤回 UI 1/1、0 fail、0 skipped。Emulator 補測確認 30 場上限、原子性、規則及收據異常。舊 Zuvio 重整補測 1 個回歸斷言失敗，對應阻擋 ③。 | `withdraw-browser.log`、`emulator-review.log`、`legacy-reload.log` |

重跑使用 `git archive` 核對完整 SHA，前後端依賴的 lockfile 與本機預裝依賴來源逐檔 SHA-256 相同。macOS arm64、Node 22.23.2、npm 10.9.8、Firebase CLI 15.30.2、執行 UID 502。僅用合成資料和 loopback。首輪一般沙箱拒絕 IPC / loopback（`EPERM`），取得本機測試權後重跑。補測 Emulator 首跑在撤回後以客戶端 `getDoc` 仍收到存在的快照。補測改用 `getDocFromServer` 後通過，兩份輸出皆保留。正式測試保留原始腳本。

- `git diff --check 314f638d..9a9efea3` 無空白錯誤。針對候選修改的 Functions、腳本與測試，另含既有瀏覽器專項腳本，`rg -n '/Users/|/private/tmp/|/opt/homebrew/|/var/folders/'` 0 筆。Ubuntu 非 root 和教師手機實點尚未執行。
- 佇列只更新 #80。加入後 26 件，教師核准作為例外，工作目錄現有檢查器回報 `PASS handoff: 2968/4000字、queue: 26/50件`。保持獨立審查，#80 修好後交 Codex 複審。
- 原始證據與截圖保存至 **2026-12-15**。證據資料夾 `/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-08/platform-quiz-workflow-codex-review`。瀏覽器截圖只存 390px 預設與特大各一張，審查以自動量測為準。
