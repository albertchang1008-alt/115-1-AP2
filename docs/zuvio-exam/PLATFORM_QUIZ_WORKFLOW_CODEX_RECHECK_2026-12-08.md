# 給 Claude 的摘要

- **#80 複審為 FAIL。** 受審提交 `67011bc8`，基準 `314f638d`，版本 1.17.8。
- **三項阻擋。** ① 收據淘汰或期限清理後，同一請求會重建場次。到期收據尚在時仍可重送成功。② 考前練習快取仍可於刪場／刪卷成功後寫回，留下含學生欄位的孤立快取。③ 舊 Zuvio 多班共用場次返回時跳到場次清單的第一班。
- **已確認通過的修補。** 收據上限 30、尚在的收據失效標記、整卷附帶清理、硬刪的讀取交易、簽到場次存在檢查、匯入預覽、舊場次重整辨識及教師公告三階段呈現。
- **四組指定檢查均 PASS，0 fail、0 skipped。** 前端 390/390、後端 168/168、入口 81 支、可讀性 17/17 份共 4,864 畫面。Emulator 54 人進場與交卷各 0 失敗，瀏覽器 57 畫面與 6 項生命週期，路由與 UI 2/2。三項阻擋來自本輪獨立補測。
- 本輪只提交複審報告。Ubuntu 非 root 與教師手機實點尚未執行。抽查 `functions/src/zuvioExams.ts:390–412,443–478`、`1298–1328,1440–1459`、`src/ZuvioExams.tsx:192–201,220–238`、`functions/src/zuvioExams.ts:832–852`、`src/PlatformQuizTeacher.tsx:370–411`。

# 平台小考流程改版 #80 複審（2026-12-08）

以 `git archive` 匯出 `67011bc8dabf34945cb2260f88adbb9fbc2d218d` 到 repo 外，並用 TAR 的 Git commit ID 核對。檢視 `9ffee0ec` 及 `e4d7dec6` 的交接與行為差異。測試只在合成課程、loopback Chrome 和 Firestore Emulator 執行。既有未追蹤的第一輪驗證草稿予以保留。#79 須另行複審，兩案皆 PASS 才能進 1.17.10 整合。

## 一、批次收據

| 檢查 | 結果 |
|---|---|
| 同時重送、單場失效、整卷清理 | **PASS。** 同一 `requestId` 快速重送回相同場次。交易先核對請求內容、考卷、場次及控制文件（`functions/src/zuvioExams.ts:383–412`）。刪單場在同一交易標記對應收據為失效（`625–632`），整卷在同一交易刪收據（`655–665,718–733`）。合成刪卷後收據數為 0，卷不存在時原請求被拒。 |
| 上限 30 | **PASS。** 建刪循環使第 31 張收據觸發淘汰，收據數維持 30。上限在成功寫入新批次的同一交易執行（`functions/src/zuvioExams.ts:421,443–495`）。 |
| 淘汰與七天期限後的重送 | **FAIL。** 命中收據的分支在 `nowMs()` 與清理前回傳，七天後仍可拿到舊結果。其他成功建批次的請求才會刪掉到期收據。收據刪除後，同一舊 ID 走新建流程，讓現存場次重複建立。即使在七天內，達上限淘汰失效收據後同一 ID 也可重建已刪場次。原始證據 `independent-emulator.log` 的 `CODEX_TTL`、`CODEX_CAP`（`functions/src/zuvioExams.ts:390–427,443–495`）。 |

**修復驗收。** 同一舊 ID 在收到失效、達上限、到期前後與清理後都有一致回應，且舊請求無新增場次、控制文件或用量。保留在有效期內的正常重送行為。若七天僅為保存期限，另定義並驗證過期請求如何辨識、回應與要求教師用新 ID 建場。本案批次建場與硬刪 callable 在基準版均未存在。

## 二、硬刪、簽到與匯入預覽

| 檢查 | 結果 |
|---|---|
| 硬刪交易內讀取 | **PASS。** 單場交易查考卷、狀態、成績、情緒回應、sessions、events、analysis、prep、previews、batchRequests，再查訊號後才寫入（`functions/src/zuvioExams.ts:547–638`）。整卷按新讀到的場次查情緒回應及平台控制、sessions、events，另查全卷成績、分析、prep、預覽與收據（`650–733`）。正常平台開考和作答開始共用控制文件交易，已公告或開放的場次不能直接刪（`functions/src/platformQuiz.ts:237–261,504–529,550–568,595–598`）。 |
| 簽到與預覽寫入 | **PASS。** `zuvioSubmitMood` 在交易核對狀態、考卷、場次與班級才寫情緒回應（`functions/src/zuvioExams.ts:1197–1237`）。Emulator 證明有回應且目前情緒狀態已切走時，刪場及刪卷均被拒。有效匯入預覽擋刪，過期可一起清理，預覽建立和確認都重讀考卷及場次（`601–605,669–673,832–852,880–893`）。官方 Emulator 覆蓋預覽與刪除同時送出、刪後不能確認。 |
| 報表寫入與硬刪併發 | **FAIL。** `zuvioReport` 以讀出的舊場次呼叫 `ensureSittingPrep`（`functions/src/zuvioExams.ts:1569–1578,1605–1610`）。計算結束後的 `prepRef.set()` 在交易外，未複查考卷或場次存在（`1298–1328,1440–1459`）。合成測試讓報表在讀到空快取後暫停，第二位教師先完成刪場或刪卷，再繼續報表。兩種操作都生成了無對應場次的快取，各含 54 筆合成學生列（`independent-emulator.log` 的兩筆 `CODEX_PREP`）。 |

**修復驗收。** 快取寫入與硬刪共用考卷和場次的交易邊界。計算完在交易內重查場次仍存在、資料版本與參數仍相符才寫回。用相同的兩位教師情境驗證先寫快取時刪除被拒，刪除先完成時報表不必寫入。基準版已有報表快取，但本功能新增硬刪使這兩條路徑有競態。

## 三、舊 Zuvio 路徑與公告介面

| 檢查 | 結果 |
|---|---|
| 舊 Zuvio 重整與匯入入口 | **PASS。** 從班級入口、考卷入口的初次進入與重整均保留「匯入成績」，缺 `examId` 的舊網址可還原，不存在場次可返回，這些情境的合成測試平台 API 次數為 0（`src/ZuvioExams.tsx:118–163,243–299`，`tests/platform-quiz-routes.test.ts:314–345`）。 |
| 多班共同場次返回 | **FAIL。** 由丙班進入時保留丙班範圍，但 `closeActiveSitting()` 優先取場次的 `classIds[0]`（`src/ZuvioExams.tsx:192–201,220–238`）。補測同一舊 Zuvio 場次屬於乙、丙兩班，丙班進入、重整後匯入入口仍在，按返回變成乙班。不含重整的相同操作在基準版回丙班（1/1），在受審版回乙班（0/1）。證據為 `baseline-shared-return-comparison.log`、`source-shared-return-comparison.log` 及含重整的 `shared-zuvio-return.log`。 |
| 待公告、已公告與已開放 UI | **PASS。** 待公告顯示限時、公告及唯讀預覽。公告後才出現複製連結及投影 QR，開放後才顯示實際截止。專項也確認未儲存的限時會鎖住公告或開放（`src/PlatformQuizTeacher.tsx:354–411`，`tests/platform-quiz-routes.test.ts:244–288`）。390px 預設與 1.3 倍特大自動量測均通過，學生畫面按鈕高度至少 44px、無橫向溢出。 |

**修復驗收。** 返回時優先沿用教師原選且屬於該場次的班級。舊網址缺少可用班級時，採成功解析的場次班級。測多班 Zuvio 場次從第二班初次進入、重整及返回，並保留匯入入口和平台場次的回歸。

## 四、獨立重跑結果

| 指定檢查 | 實跑結果 | 證據 |
|---|---|---|
| `READABILITY_ALL=1 npm run check` | **PASS。** 81 個 Functions 入口。前端 390/390、後端 168/168，兩組均 0 fail、0 skipped。正式建置和 1.17.8 版本檢查通過。可讀性 17/17 份、4,864 畫面，fail 0、skipped 0、issues 0、staticIssues 0、errors 0。 | `npm-check.log`、`readability-summary.json` |
| `firebase emulators:exec --only firestore --project demo-platform-quiz "node scripts/platform-quiz-emulator.mjs"` | **PASS**（exit 0）。54 人進場與 54 人交卷各 0 失敗，含匯入預覽、收據上限、硬刪狀態保護與歷史報表斷言。 | `emulator.log` |
| `node scripts/platform-quiz-browser.mjs --out ../browser` | **PASS。** 57 畫面、0 problems、6 項監看生命週期。使用預設 60 秒觀察窗。 | `browser.log`、`browser/summary.json` |
| `tsx --test tests/platform-quiz-routes.test.ts tests/platform-quiz-workflow-ui.test.ts` | **PASS。** 2/2、0 fail、0 skipped。含 390px 預設及 1.3 倍特大自動量測。 | `routes-workflow-ui.log`、`browser/student-error-390-*.png` |
| Codex 補測 | **產品行為 FAIL。** 七天到期及上限淘汰各重現舊 ID 重建，報表與硬刪併發兩條路徑均留下考前快取，共同場次返回斷言 1 項失敗。基準版同一返回斷言通過。 | `independent-emulator.log`、`shared-zuvio-return.log`、基準／候選比較 log |

- 前後端 lockfile 與使用的本機依賴來源逐檔比對一致。環境為 macOS arm64、Node 22.23.2、npm 10.9.8、Firebase CLI 15.30.2，UID 502。全量可讀性在本輪獨立 `RUNNER_TEMP` 輸出，且啟用 `READABILITY_ALL=1`。
- `git diff --check 314f638d..67011bc8` 通過。改動的 Functions、腳本、測試及既有瀏覽器專項腳本無個人路徑或 macOS 固定暫存目錄，掃描 0 筆。前端新增 `setInterval`、`onSnapshot` 各 0 處，rules、indexes 與 VERSION 無差異。
- 原始輸出及兩張 390px 閱讀規範存證位於 `/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-08/platform-quiz-workflow-codex-recheck`，保存至 **2026-12-15**。教師手機實點及 Ubuntu 非 root 實跑待後續。
- #80 回到「停-等Antigravity」。修完請以新提交交 Codex 再驗，#79 保持獨立佇列。
