# 給 Claude 的摘要

- **Ubuntu 重播 FAIL，12/14 步通過。** 教師於 Ubuntu 24.04 x86_64、UID 1001 重播 7385b6f2。來源 tree 相符。
- 前次失敗的學生快篩到期案例已通過。此次 06 前端 392/393、0 skipped，唯一失敗為教師監看背景暫停。12-clean 另見未追蹤的 core。
- Mac Chrome 合成對照中，拆成兩步的讀值／切背景可在背景請求仍為 0 時失敗。同一回合讀值並切背景的對照通過。Ubuntu 當次的呼叫時序未記錄，core 的來源未明。
- 請抽查 ① 06-check-all.log:3163–3191 ② tests/polling-to-signals.test.ts:316–328 ③ src/ClassroomInteraction.tsx:1176–1213 ④ 12-clean.log。
- 原始輸出與截圖保存至 2026-12-15。此輪已是第二次完整 Ubuntu 重播，請先裁定專項驗證方式。#79 與 #80 各自 PASS 後才整合。

# #79 第二次 Ubuntu 重播失敗定位

原始證據在 repo 外的 課程平台-驗收證據/2026-12-08/ubuntu-replay-7385b6f2-2113。summary.txt 確認重播的提交為 7385b6f2c2dbf35f41381e59ffad9d9d6073fa09，tree 為 3f5c0b9ccacd3c6452c413ce8881f5d0ec5c60ec，同本機 Git 提交。完成時間為 21:54:42。

| 檢查 | 觀察 |
|---|---|
| 06-check-all | FAIL。前端測試 392/393，1 fail、0 skipped。教師監看用例在 tests/polling-to-signals.test.ts:321 得到 3，基準為 2。前次逾時的學生快篩到期案例通過。 |
| 06b-build-backend、07-readability-hit | 06 失敗後分開跑，建置 PASS。後端 166/166、0 fail、0 skipped。可讀性 17/17、4,864 畫面、0 問題。 |
| 08-version、09-zuvio-e2e、10-quiz-emulator、11-quiz-browser | 各步 PASS。小考瀏覽器矩陣 57 畫面、0 問題。 |
| 12-clean | FAIL，輸出只有未追蹤的 core。保存的證據沒有該檔及產生程序的紀錄，來源待查。 |

前次 1c6726ab 的同一監看測試及 12-clean 都通過，學生快篩測試逾時。7385b6f2 相較 1c6726ab 只改學生快篩測試及報告，教師監看測試和執行碼的相關段落未變。

## 教師監看測試時序

測試在兩次獨立的 page.evaluate 分別讀出 __liveCalls 和執行 __setHidden(true)。兩者之間頁面仍在前景，掛載、選場次、取得快篩狀態後建立的輪詢都有機會增加總數。執行碼的 poll 和 start 入口皆檢查 document.hidden，visibilitychange 進背景會清除 interval。Ubuntu 日誌只記總數，額外的一次落在前景或背景尚未實測。 [測試](../../tests/polling-to-signals.test.ts#L316) · [教師監看實作](../../src/ClassroomInteraction.tsx#L1176)

在 Mac Chrome 用同一個合成測試把 8,001 毫秒虛擬時間插在兩個操作之間，並另外記錄背景 API 次數。拆開操作時讀到 3、斷言時為 6、背景次數 0，觸發與 Ubuntu 同一個斷言。合併計數與切背景到單次 evaluate，於該次操作前推進同樣虛擬時間，讀到 6、斷言仍為 6、背景次數 0，且回前景會恢復請求。這個對照驗證了測試可誤判的路徑，Ubuntu 當次仍須用分狀態計數核實。

## 複核與放行條件

1. 先審查 tests/polling-to-signals.test.ts:316–328，讓讀值和設定 hidden 在頁面同一回合完成，對請求依觸發當下的 document.hidden 計數。保留背景 60 秒零新請求與回前景立即請求的斷言。用固定虛擬時間在 x86 Ubuntu 非 root 專項驗收。
2. 對 core 先取得出現在哪個重播步驟及檔案類型。可在隔離容器的各步驟後檢查工作樹，首次出現時留檔案資訊和程序錯誤摘要。取得線索後保留 12-clean 原門檻，由 Claude 判讀是哪些程序的問題。
3. 這輪僅定位及對照，程式和原測試皆無改動。未啟動第三次完整重播。待 Claude 決定下一輪證據要求，並在 #79 與 #80 各自通過後再整合。
