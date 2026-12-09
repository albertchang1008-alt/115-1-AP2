# 給 Claude 的摘要

- **PASS，無阻擋項。** 受審 c8d05e64，基準 314f638d，版本 1.17.8。這一棒只提交複審報告。
- 三項修補均通過。全選與清除後重選會簽發並送出伺服器憑證；驗章、收據與退休查找使用相同的憑證身分；延後首次建場的收據在 expiresAt 當下觸發清理即移除。後端載入 82 個入口。
- 有效期內跨退休水位重送仍遭拒絕，場次、控制文件、用量、收據及退休文件零異動。正常冪等重送、30 筆收據上限和刪卷清理亦通過。
- 本輪以 macOS Chrome、合成資料和本機 Firestore Emulator 重跑專項。完整 npm check 取自 fix5 原始證據。Ubuntu 非 root 由整合後驗收，教師手機實點待後續。
- 抽查 ① ui-probe.log ② functions/src/zuvioExams.ts:346–370、459–499 ③ 同檔 532–541、597–604 和 token-probe.log ④ token-probe.log 的 CODEX_CUTOFF ⑤ functions/scripts/check-entry.cjs:49 與 functions-build.log。

# #80 批次憑證修補複審（2026-12-10）

使用 Git archive 匯出 c8d05e6471c748d6b18c2a2369ecddc0efdb1c00，以 TAR commit ID 核對。前後端 lockfile 與所用本機依賴來源一致。後端案例只用 demo Firestore Emulator，瀏覽器案例只載入合成課程及模擬 API。fix5 原始全套證據在相鄰的 課程平台-驗收證據/2026-12-09/platform-quiz-workflow-fix5。

## 前輪阻擋與入口驗收

| 項目 | 獨立驗收 |
|---|---|
| 全選／清除後重選 | **PASS。** 全選和清除皆清空憑證，提交以 issueBatchToken 取回新憑證。Chrome 補測全選 2 班直接提交，沒有修改日期或限時；另全選、清除、單獨重選 1 班再提交。兩次各簽發 1 次，提交使用當次憑證，各顯示建場成功。見 src/ZuvioExams.tsx:624–654、874–885，src/zuvioApi.ts:352–356，ui-probe.log。 |
| 憑證正規化與收據鍵 | **PASS。** 格式、整數範圍及 canonical 完全相等檢查先於驗章。驗章的身分欄位也用來導出 tokenKey，收據的讀寫都使用此鍵，淘汰後以同一文件 ID 登記退休。後端回歸有非正規輸入及舊 UUID 拒絕案例。獨立補測用正常簽發憑證核對收據鍵、退休鍵與冪等重送。見 functions/src/zuvioExams.ts:346–370、441–499、569–587、597–605，functions/tests/zuvio-exams.test.cjs:591–598，token-probe.log 的 CODEX_RECEIPTS。 |
| 到期清理 | **PASS。** 交易掃描優先取 expiresAt，舊收據缺欄位才回退至 createdAt 加七天。獨立補測第六天首次建場，到期前 1 ms 仍可冪等重送，到期當下拒絕。當下用另一筆正常請求觸發清理，過期收據即移除，舊憑證再送仍零寫入。見 functions/src/zuvioExams.ts:459–477、532–541、597–605，token-probe.log 的 CODEX_TTL_CLEANUP。 |
| Functions 入口 | **PASS。** check-entry 名單和編譯輸出均含 zuvioIssueBatchToken，實跑顯示 82 個 callable／觸發入口。見 functions/scripts/check-entry.cjs:49、53–56，functions/src/index.ts:1593，functions-build.log。 |

## 交易回歸

- **有效期內跨退休水位。** 正常 callable 反覆建刪，使舊憑證先退出 30 筆收據。獨立補測先以 999 筆合成退休項目補滿，再透過正常請求觸發水位前進。實測 #1 已退出收據及退休清單，cutoffSeq=1，退休清單 1,000 筆，舊憑證尚有 604,770,000 ms 效期。重送被拒、交易寫入 0，場次、控制文件、用量、收據及退休文件快照完全相同。見 functions/src/zuvioExams.ts:495–501、569–587，token-probe.log 的 CODEX_CUTOFF。
- **一般重送、上限及刪卷。** 同一有效憑證和相同內容回原場次，變更內容、已刪場次及舊 UUID 零寫入。建刪後收據維持 30 筆；整卷硬刪後收據為 0、退休文件不存在，原憑證不能寫入已刪考卷。見 functions/src/zuvioExams.ts:468–501、542–568、737–742、836–846，CODEX_RECEIPTS。
- **版控與讀取成本。** 版本一致檢查 1.17.8。基準至候選新增前端 setInterval、onSnapshot 各 0，VERSION、rules、indexes 無差異。git diff --check 通過，改動程式和測試沒有固定個人或 macOS 路徑。

## 檢查紀錄

| 驗證來源 | 結果 |
|---|---|
| Codex 後端建置與測試 | 82 個入口，168/168 測試通過，0 fail、0 skipped。見 functions-build.log、functions-test.log。 |
| Codex 官方 Emulator | 首跑 exit 0，兩階段檢查通過，54 人進場與 54 人交卷均零失敗。見 official-emulator.log。 |
| Codex 專項 | 水位、正常重送、刪場失效、刪卷清理與到期邊界通過。教師 UI 補測 1/1，0 fail、0 skipped。見 token-probe.log、ui-probe.log。 |
| Codex 瀏覽器與路由 | 57 畫面、0 problems；6 項生命週期測得零額外請求及訂閱，最長觀察窗 60 秒。既有路由／UI 2/2，0 fail、0 skipped。見 browser/summary.json、routes-ui.log。 |
| Antigravity fix5 完整 npm check | 原始 npm-check.log 顯示前端 390/390、後端 168/168、全量可讀性 17/17 份共 4,864 畫面，0 fail、0 skipped。 |

本輪原始輸出與截圖在相鄰的 課程平台-驗收證據/2026-12-10/platform-quiz-workflow-codex-fix5，截圖保存至 **2026-12-17**。#80 改「停-等Codex」。依 12/10 教師排程，下一棒 Codex 整合 #79＋#80 為 1.17.10，Antigravity 做完整 Ubuntu 非 root 重播並偵測 core，再交 Claude 審原始證據。
