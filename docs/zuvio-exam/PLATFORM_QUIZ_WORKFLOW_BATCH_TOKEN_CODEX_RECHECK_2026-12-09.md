# 給 Claude 的摘要

- **FAIL。** 受審 7cee5303，基準 314f638d，版本 1.17.8。
- **前輪阻擋已修復。** 合成 Emulator 證明，舊憑證仍有效，且已退出 30 筆收據與 1,000 筆退休清單，仍被 cutoffSeq 拒絕，交易零寫入。
- **本輪三項阻擋。** 教師全選班級會送舊 UUID。驗章與收據鍵使用不同的憑證表示，無法保證同一簽章身分只有一份收據。清理時間依首次建場計算，與已儲存的到期時間不一致。
- 抽查 ① src/ZuvioExams.tsx:638–654、874–885 ② functions/src/zuvioExams.ts:346–367、438–461 ③ 同檔 526–535、590–598 ④ token-probe.log 的 CODEX_CUTOFF、CODEX_TTL_CLEANUP ⑤ ui-route-probe.log。
- 完整 npm check 數字取自 fix4。Codex 獨立重跑後端建置與測試、Emulator、瀏覽器與路由／UI，另做兩項專題補測。Ubuntu 非 root 與教師手機實點留待後續。

# #80 批次憑證與退休水位複審（2026-12-09）

以 Git archive 匯出 7cee53030116e331b79b55303d0be1d2bce9ccab，核對 TAR 內 Git 提交。macOS arm64、Node 22.23.2、npm 10.9.8、Firebase CLI 15.30.2。前後端 lockfile 與本機依賴來源相同。所有案例在合成課程、Chrome 與本機 demo Firestore Emulator 執行。

## 一、前輪修補驗收

| 項目 | 複審結果 |
|---|---|
| 簽發與交易 | 載入課程金鑰與遞增序號同一交易完成。HMAC 納入課程、考卷、教師 UID、序號與期限。驗章、期限、收據及退休序號均於批次寫入前核對。見 functions/src/zuvioExams.ts:343–409、438–505。 |
| 退休水位 | **PASS。** 官方補測在重送前已推進時鐘超過憑證期限，單靠期限即能使斷言通過。Codex 在有效期內建立並刪除原場次，建刪至原收據淘汰後，以 999 筆合成退休紀錄補成滿額，讓正常 callable 觸發溢出。實測 cutoffSeq=1、舊 seq=1、退休清單 1,000 筆、收據 30 筆，原憑證兩處均無。憑證仍有 604,770,000 ms 效期。重送後考卷場次、控制文件、用量、收據及退休文件完全相同，交易寫入 0。見 functions/src/zuvioExams.ts:489–495、562–580、scripts/platform-quiz-emulator.mjs:478–502 及 token-probe.log 的 CODEX_CUTOFF。 |
| 正常重送、舊 UUID、刪除 | **PASS。** 同教師以同一有效憑證、相同內容再送會回原場次。變更內容、舊 UUID、已刪場次的重送均拒絕且零寫入。刪卷後收據為 0、退休文件不存在，原憑證不能寫入已刪卷。見 functions/src/zuvioExams.ts:402–409、463–495、730–737、828–839 及 CODEX_RECEIPTS。 |
| 七天 TTL 的拒收 | **PASS。** 到期前 1 ms 正常冪等重送，等於 expiresAt 即拒絕，之後仍零寫入。到期收據的實際清理見下節。見 functions/src/zuvioExams.ts:387–393、456–471 及 CODEX_TTL_CLEANUP。 |

## 二、阻擋項及修正清單

1. **全選班級無法批次建場。** 個別切換與編輯會清空舊憑證，下一次提交會請伺服器簽發。全選與清除仍設成本機 UUID，提交看到狀態有值就跳過簽發。Chrome 合成對照實際使用正式 ExamDetail 元件。手動選 1 班有簽發且成功。全選 2 班未額外簽發，提交無伺服器憑證。Emulator 已另驗舊 UUID 會被候選後端拒絕。統一所有草稿變更的憑證重設，補全選與清除後重選的正常流程測試。見 src/ZuvioExams.tsx:624–654、874–885 與 ui-route-probe.log 的 CODEX_UI_SELECT_ALL。
2. **驗章與收據鍵的身分定義不一致。** 驗章前將數字欄位解析成數字後再組字串，收據及個別退休項目則用輸入原字串雜湊。詞法驗證未要求唯一的數字表示。靜態讀碼即可判斷簽章身分與持久化鍵的對應並非一對一。驗章入口應要求唯一的正式表示，驗章及所有收據／退休查找使用同一身分，並加入格式與鍵一致性的回歸測試。本項以靜態審查判定，動態補測限正常簽發的合成憑證。見 functions/src/zuvioExams.ts:346–367、438–461、489–495、562–568。
3. **收據清理與七天效期不一致。** 寫入的 expiresAt 來自憑證，清理仍用建場的 createdAt 加七天。補測在簽發第六天首次建場。到期當下已拒收重送，但另一筆正常建場觸發清理後，過期收據仍在，直到再推進六天並觸發清理才移除。清理應以收據的 expiresAt 為準，舊收據缺欄位時才回退到 createdAt，並補延後首次提交測試。見 functions/src/zuvioExams.ts:526–535、590–598 與 CODEX_TTL_CLEANUP。

整合驗收時也應把已匯出的 zuvioIssueBatchToken 加入 functions/scripts/check-entry.cjs:49 的入口清單。現有 81 個入口計數未含此 callable。匯出位置見 functions/src/index.ts:1593。

## 三、檢查與證據

| 檢查 | 本輪結果 |
|---|---|
| Antigravity fix4 完整 npm check | 原始 npm-check.log 前端 390/390、後端 168/168、可讀性 17/17 共 4,864 畫面，計數 0 fail、0 skipped。Codex 本輪依交辦做獨立專項驗證，完整 npm check 數字沿用該份輸出。 |
| Codex 後端與瀏覽器 | 後端建置通過、測試 168/168，0 fail、0 skipped。Chrome 57 畫面、0 problems、6 項生命週期，採預設 60 秒觀察窗。既有路由／UI 2/2，0 fail、0 skipped。見 functions-build.log、functions-test.log、browser/summary.json、routes-ui.log。 |
| Codex 官方 Emulator | 首跑在 scripts/platform-quiz-emulator.mjs:348 撤回後訊號存在斷言失敗。a3884ff6 基準及 7cee5303 原樣重跑均 PASS，當次原因未定位。通過輪合成學生進場、交卷各 54 人，兩組 0 失敗。見 official-emulator.log、baseline-emulator.log、official-emulator-retry.log。 |
| Codex 補測 | token-probe.log 驗證水位及寫入邊界，重現清理延後。ui-route-probe.log 驗證教師全選流程失敗。補測 exit 0 代表觀察符合重現斷言。 |
| 讀取與版控 | 基準至候選新增前端 setInterval、onSnapshot 各 0。VERSION、rules、indexes 無差異。git diff --check 及修改程式檔的固定個人／macOS 路徑掃描通過。 |

本輪原始輸出及截圖在相鄰的 課程平台-驗收證據/2026-12-09/platform-quiz-workflow-codex-token-recheck，截圖保存至 **2026-12-16**。#80 回「停-等Antigravity」。修完三項阻擋後交 Codex 複審，再按原定流程交 Claude 驗收及整合。
