# 1.22.0 整合報告：完成度看板 V2 首次上線＋1.21.0 排程點名（Claude，2026-12-24）

## 給 Claude 的摘要
- 狀態：**候選版，還不能上線**。併入的 `a22dc9e8` 就是 1.21.0 的最終提交。**已選定（12/24）：1.21.0 先上線，看板走合併版 1.22.0**；看板單獨版保留備用（第八節）。
- 合併版：`feature/release-1.22.0`，程式提交 `7fc30046506d6bdd935a5f884cf5646e3e32f7cd`，tree `bd9453bd18d4466fc971a1728035a4a0c4563bdd`。
- 看板單獨版：`feature/completion-board-v2-only`，提交 `fbef58b327f316c4c8fe2589238d810b600c92bd`，tree `7752c73a558c80b44b3cd11e85f5c1c487debba8`；函式 155 → 159，移除 0。
- 合併版組成：`c12f1559`＋`a22dc9e8`，再加 `finish()` 修正、假名替換、升版 1.22.0。不含 `88824873`。
- 合併版雲端函式實際匯出 **155 → 163，新增 8、移除 0**。
- 檢查：兩版 Mac 各項最後都 PASS（第四、八節）。合併版第一次有 2 項因我漏改一處遮名斷言而失敗，修正後重跑通過。
- 學生端完成度與 1.20.1 相同：6 萬組隨機課程與進度，逐項比對 24 萬次，0 差異。
- 合併版 Ubuntu 非 root 重播：第一次閱讀檢查有 1 份教材中途出錯，單獨重跑全過（第九節）。
- **未做**：第二家 AI 驗收、從頭到尾一次通過的 Ubuntu 重播（交 Antigravity）；看板單獨版的 Ubuntu 重播；正式 Firebase、真手機。
- 抽查：①`finish()` 的錯誤代碼清單 ②撤權反例 ③四個共用檔 ④退版時的函式刪除（第六節）⑤排程權限（第五節）

## 一、提交
程式提交是 `7fc30046`；之後只有文件提交，只動本報告與交辦檔。用 `git diff --stat 7fc30046 feature/release-1.22.0` 核對，應只列出這兩檔：

```
ANTIGRAVITY_TASK_release-1.22.0-verify_hydrogen_2026-12-24.md
docs/completion-board/COMPLETION_BOARD_1.22.0_INTEGRATION_REPORT_2026-12-24.md
```

分支最新提交與 tree 寫在佇列 #105 和交棒檔（提交無法寫入自己的編號）。

| 提交 | 內容 |
|---|---|
| `1c353d69` | 試合併 1.21.0 排程點名（a22dc9e8）到完成度看板首次上線版 [Claude] |
| `dc4dff70` | 完成度看板存回失敗只在逾時或連線類錯誤時讀底確認，補撤權反例 [Claude] |
| `6a9c0bd7` | 看板測試資料與文件改用假名與假學號 [Claude] |
| `002ca732` | 版號升為 1.22.0 [Claude] |
| `7fc30046` | 看板畫面檢查的遮名斷言改用假名 [Claude] |

基底 `origin/main` `26151cbc`（1.20.1）是祖先。

## 二、合併
自動合併，沒有文字衝突。兩邊都改過的只有 4 個檔。逐檔比對：合併後相對於任一邊的差異，剛好等於另一邊原本的改動。

| 檔案 | 看板的內容 | 點名的內容 |
|---|---|---|
| `firestore.rules` | `studentUsage` 全拒 | 頂層 `attendanceSchedules` 全拒 |
| `functions/scripts/check-entry.cjs` | 看板與使用紀錄 4 支 | 排程 4 支 |
| `functions/src/index.ts` | 看板與使用紀錄的匯出 | 排程的匯出 |
| `package.json` | `completion:emulator` | 版號（已再升 1.22.0） |

測試沒有遺失：測試宣告數前端 442＋29＋5＝476，後端 191＋0＋13＝204，與合併後相同。

## 三、這次改的程式
### `finish()`（`functions/src/completionBoard.ts`）
- 以前：存回失敗時，不論原因都讀底；底剛好相同就當成存回成功。
- 現在：只有自己的等待逾時，或 gRPC 代碼 1（取消）、4（逾時）、13（串流中斷）、14（連不上）才讀底確認。撤權等明確拒絕直接拋出，該班標示為沿用上次結果。
- 反例（`scripts/completion-board-emulator.mjs`）：先讓底真的存成相同內容，再撤權，由真正的交易拒絕，然後恢復權限。
  - 舊邏輯：FAIL，誤判為存回成功。
  - 新邏輯：PASS。另外 4 種連線錯誤仍會正確認定已存成。

### 假名與假學號
- 測試資料第一位學生改為「王小明」，學號改用 `999` 開頭的假號。共改 6 個檔，斷言只換字串，沒有放寬。
- 遮名後的寫法也換了。全 repo 再搜尋，目前檔案已沒有原姓名、遮名寫法與原學號。導覽頁的兩張完成度截圖沒有學生姓名。
- Git 歷史沒有改，舊提交仍看得到。

## 四、檢查結果（Mac，Node 22.23.2）
`npm run check` 的四段分開並行跑，內容與單一指令相同。模擬器用自己的埠，避開另一個工作占用的 8080。

| 項目 | 結果 |
|---|---|
| 前端測試 | 513／513，0 略過（第一次 512／513，見下） |
| 建置（含版號檢查、型別檢查） | PASS |
| 後端測試 | 220／220，0 略過 |
| 閱讀檢查 | 17／17、4,864 畫面、0 問題、0 略過 |
| 看板模擬器 `completion:emulator` | 24 組 ALL PASS |
| 看板畫面 1280／390 | PASS，0 錯誤（第一次失敗，見下） |
| `stats-aggregation-verify`、`answer-integrity-full-verify` | PASS |
| 排程點名、點名搶同時、無人簽到作廢（60 回合） | PASS；作廢相撞情境有涵蓋（全簽 11、部分 5、作廢 44） |
| 點名畫面 `attendance-ui-check` | PASS |
| `quiz:emulator` | PASS |

- 前端測試重跑與畫面檢查重跑在最終提交上。其餘項目在前一提交 `002ca732` 上跑，兩者只差測試腳本裡一個遮名字串。
- 失敗紀錄 1：連線錯誤測試第一次失敗，因為第二輪狀態沒變、看板不會寫回。改成每輪強制整班重算後通過。正式程式沒有因此修改。
- 失敗紀錄 2：遮名斷言漏改，畫面檢查與包含它的一條前端測試失敗，修正後重跑通過。
- 路徑自查：這次改動的腳本沒有寫死 `/private/tmp` 或 `/Users`。`tests/apply-final-ui.test.mjs` 有一處既有的 `/Users`，不在 `npm test` 範圍內，沒有動。
- 證據：`課程平台-驗收證據/2026-12-24/release-1.22.0-integration/`，保存至 2026-12-31。

### 新增的 8 支函式
- 看板：`getCompletionBoard`、`recordPlatformOpen`、`getClassPlatformUsage`、`getStudentPlatformUsage`
- 點名：`attendanceRunSchedules`、`attendanceSchedules`、`attendanceScheduleSave`、`attendanceScheduleDelete`
- `dailyStats` 還在。`check-entry` 顯示的 113 是固定清單的項數，不是總數。

## 五、部署步驟（須教師明確同意）
1. 1.21.0 先上線（另一件工作，#106）。它需要的排程權限在那時確認。
2. Antigravity 驗收本版通過。
3. 1.21.0 上線後把新的 main 併入本分支。`git diff <驗收 commit> <併入後>` 沒有內容差異，驗收仍有效；有差異就先看差在哪，再決定補驗範圍。
4. push 分支，開一個指向 main 的 PR。分支必須包含最新 main。
5. Actions → Deploy platform：分支填 `feature/release-1.22.0`，**勾 firestore.rules 和 indexes**。不加 `--force`。
6. 上線後核對：函式從 159 變 163、看板 4 支新函式 ACTIVE；學生能登入、作答、簽到；看板可開；開啟紀錄有寫入；排程點名仍每分鐘執行。

索引檔只新增 5 個「不建索引」的設定。

## 六、退版（1.21.0 已先上線的情況）
- 只有畫面有問題：先退前端即可，新函式留在雲端不影響舊畫面。
- 要整版退回 1.21.0：開分支還原看板的改動，版號往上升，不強制推送。
- **注意**：退回的程式少了看板 4 支函式，非互動部署會中止。要先用 `firebase functions:delete` 逐一指定這 4 支刪除，或在退版分支保留它們的匯出。刪除前須教師同意。排程點名的 4 支不要刪。
- 新增的資料（看板底、開啟紀錄、`completionUpdatedAt`）舊版不會讀，留著無妨。

## 七、1.22.1（移除 03:10 排程）做法，現在不做
1. 1.22.0 上線並穩定後，從當時的 main 開 `feature/release-1.22.1`。
2. `git cherry-pick 88824873`，再把版號升為 1.22.1。已在不動分支的情況下試合併到這個候選版，沒有衝突；只動 4 個檔。
3. 確認實際匯出 163 → 162，只少 `dailyStats`；跑完整檢查、`stats-aggregation-verify`、看板模擬器與 Ubuntu 重播。
4. 部署前先由教師執行 `firebase functions:delete dailyStats --region asia-east1`，只指定這一支。不勾規則與索引。
5. 要恢復排程：還原該提交再部署。

## 八、看板單獨版（備用，這次不送）
- 分支 `feature/completion-board-v2-only`，從 `c12f1559` 開。只搬入 `finish()` 與反例、假名替換、遮名斷言三個提交；不含排程點名，版號仍是 1.20.1。
- 與合併版逐檔比對：`finish()`、反例、假名替換內容相同。
- 檢查在合併版跑完後才開始：前端 508／508、後端 207／207、建置 PASS、閱讀 17／17（4,864 畫面、0 問題）、看板模擬器 24 組 ALL PASS、畫面 1280／390 0 錯誤。都一次通過。
- 函式 159 支，新增看板的 4 支，移除 0。
- 沒有另外重跑：`stats-aggregation-verify`、`answer-integrity-full-verify`、`quiz:emulator`（只在合併版跑過）。
- **上線前還要升版號**，並在新提交上做 Ubuntu 重播。部署同樣勾 firestore.rules 和 indexes；不需要排程權限。
- 證據：`課程平台-驗收證據/2026-12-24/completion-board-v2-only/`，保存至 2026-12-31。

## 九、合併版 Ubuntu 非 root 重播（`7fc30046`，tree 相符）
環境：Ubuntu 24.04.5、x86_64、`runner` UID 1001、Node 22.23.5、Chrome 158。分成三次執行，三次都核對過 tree，結束時工作樹乾淨。

| 執行 | 內容 | 結果 |
|---|---|---|
| extra-1631 | 建置、版號、Zuvio、小考模擬器與畫面、點名 S1–S5、看板 C1–C2、統計 C3、作答提醒 C4 | 全部 PASS |
| check-1631 | `READABILITY_ALL=1 npm run check` | **FAIL**：前端 513／513、後端 220／220 通過；閱讀 16／17，`water-sodium-regulation` 少 84 個畫面、1 個執行錯誤、0 個版面問題 |
| read-1712 | 同一教材連跑 3 次，再完整跑閱讀檢查 | 全部 PASS：3 次各 342 畫面；17／17、4,864 畫面、0 問題、0 錯誤 |

- 失敗原因沒有確認：第一次沒有保存錯誤內容。該教材與檢查程式都和 `26151cbc` 相同。當時我同時跑兩個容器，推測是負載造成單步 8 秒逾時。
- 沒有一次「單一指令、全部通過」的 Ubuntu `npm run check`；是由 check-1631 的測試與 read-1712 的閱讀檢查合起來涵蓋。
- 證據：`課程平台-驗收證據/2026-12-24/ubuntu-replay-7fc30046-{extra-1631,check-1631,read-1712}/`，保存至 2026-12-31。
