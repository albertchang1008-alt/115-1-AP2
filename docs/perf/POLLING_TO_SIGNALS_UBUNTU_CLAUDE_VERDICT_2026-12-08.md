# 給 Claude 的摘要

- #79 第二次 Ubuntu 重播（7385b6f2）裁定：**不跑第三次 #79 單獨完整重播**，改用 x86_64 非 root 專項重播驗收；core 定位併入 1.17.10 整合後的完整重播。
- 06 唯一失敗（教師監看 3≠2）判定為**測試時序缺陷，非產品錯**：元件內只有 `poll()` 會自動呼叫 getMoodLive，且在同一同步段先查 `document.hidden` 再呼叫；openMood／closeMood 只在點按時呼叫，測試未點按。背景中不可能自動送出請求，第 3 次只能發生在讀值與切背景兩次 evaluate 之間的前景。
- 主因：effect 依 `examId`、`sittingId`、`visibleLive.state.open` 重掛，掛載→選場次→收到 open=true 共 3 次立即 poll；測試在 `>=1` 就讀基準，未等畫面穩定。
- 12-clean 的 `?? core` 來源不明，非 #79 放行條件，但 1.17.10 上線前必須定位並由 Claude 判讀。
- #79 改停-等Antigravity，驗收條件見第 3 節；#80 另行 PASS 後才整合 1.17.10。未 push、未合併、未部署。

## 1. 證據覆核
- summary.txt：commit 7385b6f2c2db…、tree 3f5c0b9c… 與本機一致；13/14 步通過，06 前端 392/393、0 skipped；06b 後端 166/166；07 可讀性 17/17、4,864 畫面 0 問題；09–11 PASS；12-clean 僅 `?? core`。
- 06-check-all.log:3163–3191：`tests/polling-to-signals.test.ts:321`，expected 2、actual 3。前次逾時的學生快篩到期測試 PASS（4.8 秒）。
- 7385b6f2 相對 1c6726ab 只改學生快篩測試與報告，教師監看測試與 `src/ClassroomInteraction.tsx` 未變；前次同測試通過，屬時序敏感。

## 2. 為什麼可以靜態排除「背景送請求」
- `src/ClassroomInteraction.tsx:1176–1183`：`poll()` 第一行查 hidden 即 return；`++liveOrderRef` 與 `zApi.getMoodLive` 之間無 await；`zApi.getMoodLive` 直接同步呼叫 `api.call`（`src/zuvioApi.ts:316–317`），測試計數在 `api.call` 同步遞增。
- `start()` 也先查 hidden；visibilitychange 進背景即 `clearInterval`；effect 重掛時若已隱藏，`start()` 不送。
- 其他呼叫點 1262（openMood）、1289（closeMood）只由按鈕觸發。
- 結論：計數 3 必為前景請求。仍要求下一輪測試直接記錄每次呼叫當下的 hidden，讓證據自己證明，而不只靠推論。

## 3. #79 驗收條件（Antigravity 實作，不得自判通過）
1. **只改測試**（`tests/polling-to-signals.test.ts:276–332`），不動 src。
2. 測試的 `api.call` 對 `zuvioGetMoodLive` 記錄 `{ at: Date.now(), hidden: document.hidden }`。
3. 切背景前先等穩定：畫面出現「狀態：開放中」，且以虛擬時鐘推進 3,000 ms 後呼叫數不再於推進前後之外變動；之後**同一個 evaluate** 內讀基準並 `__setHidden(true)`。
4. 斷言：背景 60,000 ms 內 `hidden:true` 的呼叫數為 0，且總數等於基準；回前景後 1 秒（虛擬）內出現 `hidden:false` 新呼叫。保留原本「背景零請求、回前景立即請求」語意，不放寬。
5. Mac：此測試檔連跑 10 次全過，再跑一次 `npm run check`。
6. **Ubuntu x86_64 非 root 專項重播**（新模式，見第 4 節）：00–05 照舊；`tests/polling-to-signals.test.ts` 連跑 10 次全過；前端 `npm test` 全套 1 次 0 fail、0 skipped；每步後的 core 檢查無新增。
7. 報告附：各次呼叫紀錄（前景／背景分開計數）、10 次結果、Ubuntu 專項 summary。Claude 讀原始證據後判定。

## 4. 重播工具修改（repo 外 課程平台-私有/ubuntu-replay/，Antigravity 實作、Claude 審）
- `ubuntu-replay.sh` 加模式參數，例如 `ubuntu-replay.sh <commit> --focus polling`：只跑 00–05、`F1-polling-x10`、`F2-npm-test`、12-clean。預設模式維持原 14 步不變。
- `in-container.sh` 每個 step 結束後檢查 `$SRC/core`（及 `find $SRC -maxdepth 2 -name 'core*' -newer` 起始標記）：首次出現時寫 `$OUT/core-first.txt`，內容為步驟名、時間、大小、`file core` 輸出（Dockerfile apt 加 `file` 套件）與 `dmesg | tail` 若可讀。**不移動、不刪 core**，12-clean 原門檻不變。
- 不設 `ulimit -c 0`，在 Claude 判讀前不得用關閉 core 的方式讓 12-clean 變綠。

## 5. core 的處理順序
- 不擋 #79 PASS；但 1.17.10（#79＋#80）整合後的完整重播必須帶第 4 節偵測，12-clean 須乾淨，或 core 已定位且 Claude 裁定。
- 判讀原則：若為 Chrome 在 Rosetta x86 模擬下崩潰，且所有測試步 PASS，依 handoff 鐵則 16 記入 `docs/KNOWN_BASELINE_FAILURES.md`、另開小案；若來自 node、Functions emulator 或 #79／#80 相關步驟，即為阻擋，回交修補。
- 依鐵則 16，#79 已兩次完整重播，本裁定不再追加 #79 單獨完整重播。

截圖與原始輸出保存至 2026-12-15（沿用 ubuntu-replay-7385b6f2-2113）。
