# 給 Claude 的摘要

- **FAIL，1 項阻擋。** 受審 a3884ff6，基準 314f638d，版本 1.17.8。原始證據在 repo 外的 2026-12-09/platform-quiz-workflow-codex-recheck。
- 七天 TTL、30 筆收據淘汰、刪場失效標記及刪卷清理有效。退休清單達 1,000 筆後會忘掉最舊 ID。同一 ID 重送會再建場、增加控制文件及題目用量。
- prep 寫回和硬刪交易互斥，刪場／刪卷優先均無孤立快取。Zuvio 共用場次由第二班進入、重整後可回原班。新增學生輪詢、前端 onSnapshot 均為 0。
- 四組指定及補充驗證結果見第四節。Ubuntu 非 root、教師手機實點留待後續。
- 抽查 ① functions/src/zuvioExams.ts:381–422、452–507 ② 補測 CODEX_RETIRE_OVERFLOW ③ functions/src/zuvioExams.ts:1464–1487 ④ src/ZuvioExams.tsx:220–242 ⑤ 路由測試與 Firestore 存取補測。

# 平台小考流程改版 #80 複審（2026-12-09）

以 Git archive 匯出 a3884ff652f0256c8b542219f74e395a61d490a6 到 repo 外。TAR commit ID 與交辦一致，前後端 lockfile 和所用本機依賴來源逐檔相同。指定驗證只用本機合成課程、loopback Chrome 和 demo Firestore 模擬器。12/8 Antigravity 的 fix3 輸出供對照，本表計數取自本次輸出。環境為 macOS arm64、Node 22.23.2、npm 10.9.8 及 Firebase CLI 15.30.2。

## 一、收據淘汰與 TTL

| 檢查 | 結果和測試 |
|---|---|
| 批次交易與七天 TTL | **PASS。** 交易先讀考卷、用量、請求、收據清單及退休記錄，完成班級和 30 場上限檢查再寫入。仍有效的同 ID 同內容回原場次，已到期的存量收據當下拒絕，清理後由退休記錄拒絕。補測同時重送、到期前 1 毫秒、到期當下及首次清理後。見 functions/src/zuvioExams.ts:381–449、494–510，scripts/platform-quiz-emulator.mjs:334–339、459–475，independent-emulator.log 的 CODEX_TTL。 |
| 30 筆收據上限及清理 | **PASS。** 容量優先淘汰已失效收據，刪場在交易內失效對應收據，刪卷同時刪全部收據和退休文件。獨立模擬器重現建刪循環後只保留 30 筆，淘汰的第一個 ID 被拒。另實測刪卷後兩類紀錄均清空。見 functions/src/zuvioExams.ts:452–492、640–645、738–745，scripts/platform-quiz-emulator.mjs:433–476，independent-emulator.log 的 CODEX_CAP、CODEX_DELETE_RECEIPTS。 |
| 退休清單自己的上限 | **FAIL。** 第 1,001 個淘汰項目進來時，slice 只留最後 1,000 個 ID。舊 UUID 既無收據又無退休記錄，伺服器當成新請求。只要原卷仍在且場次未滿，新建就會提交。見 functions/src/zuvioExams.ts:347、379–383、420–431、485–507。此次在真實 Emulator 中先透過 callable 到期及退休原 ID，用 999 個合成項目補滿中間歷史，再經正常到期清理和重送。實際場次從 3 增至 4、同標籤場次從 1 增至 2、多 1 個控制文件、用量 +1。見 independent-emulator.log 的 CODEX_RETIRE_OVERFLOW 及 probes/platform-quiz-codex-recheck-80.mjs。 |

**阻擋修正清單。** 使用量有限的存放方式仍須辨識已過期或淘汰的舊請求。例如由伺服器簽發含有效期限的請求憑證，在讀收據前驗證期限，並在有效期限內保留必要的失效或防重送記錄。若採不同的新舊請求規則，須明確處理舊 UUID 的相容窗口。增加退休清單大小只會延後同一問題。補測須驗證舊 ID 退出最後一層紀錄後，場次、控制文件和用量均不變，並保留正常重送與整卷清理。

## 二、prep 交易與 Zuvio 返回

| 檢查 | 結果和測試 |
|---|---|
| 報表快取與硬刪 | **PASS。** 快取寫入同一交易重讀考卷，核對場次存在、平台狀態、開考時間和單元／題項集合。單場／整卷的硬刪交易亦重讀該考卷及 prep 文件／查詢。補測在報表讀到空快取後暫停，強制由第二位教師先刪場或刪卷。恢復報表後兩種情形均無快取、無合成學生列。快取先寫入的對照中兩種硬刪均被拒。見 functions/src/zuvioExams.ts:589–617、669–682、1464–1487，scripts/platform-quiz-emulator.mjs:496–511，independent-emulator.log 的 CODEX_PREP、CODEX_PREP_FIRST。 |
| 舊 Zuvio 多班場次返回 | **PASS。** 班級入口的 activeSitting.classId 隨網址保留。關閉時先取仍屬該場次的原班級，必要時才取場次首班，考卷入口仍回原考卷。測試場次班級順序為乙、丙。丙班進入、重整、確認保留匯入成績按鈕並返回丙班。缺 examId 的舊網址也能由丙班找回及返回。這些步驟內平台小考 API 計數均為 0。見 src/ZuvioExams.tsx:73–101、129–157、192–201、220–242，tests/platform-quiz-routes.test.ts:68、314–340。 |

## 三、學生端與規則

以 314f638d 至 a3884ff6 比較整個 src，新增的 setInterval、onSnapshot 和 signal／subscribe／watch 呼叫各 0 處。原本的學生小考 onSnapshot 監聽同班 1 份 quizSignals 文件，背景頁收掉監聽，回到前景才恢復。重新檢查是單次讀取該文件。原有的 250 ms 倒數只更新畫面時間，無 Firestore 讀取。唯一新增的計時器是教師複製連結提示的 2.5 秒單次清除。見 src/PlatformQuizStudent.tsx:168–202、262–270，src/platformQuizApi.ts:21–31，src/PlatformQuizTeacher.tsx:399。

firestore.rules、firestore.indexes.json、VERSION 對基準均無差異；缺專屬放行條款的 batchRequests 和 batchMeta 由 firestore.rules:49 預設拒絕。獨立 Emulator 驗證學生、授權教師、其他教師及匿名客戶端，對兩個集合各測 get 和 set，共 16 次拒絕。見 independent-emulator.log 的 CODEX_RULES。

## 四、獨立實跑

| 檢查 | 結果 | 證據 |
|---|---|---|
| READABILITY_ALL=1 npm run check | **PASS。** 前端 390/390、後端 168/168，均 0 fail、0 skipped；建置與版本檢查通過。全量可讀性 17/17 份，共 4,864 畫面，0 fail、0 skipped、0 issues。 | npm-check.log、course-readability/summary.json |
| platform-quiz-emulator | **PASS，exit 0。** 合成學生進場 54 人、交卷 54 人，各 0 失敗。第二階段批次／追加／撤回／刪除共用檢查完成。 | emulator.log |
| platform-quiz-browser.mjs | **PASS，exit 0。** 57 畫面，0 problems。6 項生命週期皆無額外呼叫及訂閱，最長觀察窗 60 秒。 | browser.log、browser/summary.json |
| platform-quiz-routes／workflow-ui | **PASS。** 2/2，0 fail、0 skipped。 | routes-workflow-ui.log |
| 獨立 Emulator 補測 | **產品行為 FAIL。** 補測程式以 exit 0 確認重現退休清單上限後舊 ID 重建。TTL、正常淘汰、整卷清理、prep 兩種刪除競態及存取規則的斷言通過。 | independent-emulator.log、probes/ |

- 原始輸出與截圖路徑為相鄰的 課程平台-驗收證據/2026-12-09/platform-quiz-workflow-codex-recheck，截圖保存至 **2026-12-16**。
- git diff --check 通過。候選分支改動的程式、測試、腳本與本輪補測無 /Users、/private/tmp 或 /tmp 固定路徑。
- #80 回「停-等Antigravity」。修好退休清單上限後，請用新提交附上邊界回歸及完整檢查，交回 Codex 複審。通過後再交 Claude 驗收與 #79 整合 1.17.10。
