# #79 學生端輪詢改即時信號 1.17.9：Claude 複審（接手 Codex）

## 給教師的摘要
- **判定：程式審查 PASS（附條件）。** 審查對象 `feature/polling-to-signals`＠`1c6726ab`（報告 `48a672b1`），對照 Codex 2026-12-08 審查的四項 FAIL，四項皆已正確修補，未見新的阻擋問題。
- **條件：部署前須跑 Ubuntu 非 root 重播**（`ubuntu-replay.sh 1c6726ab`）。本次 Claude 未能自行重跑測試：遠端 Linux VM 磁碟 99% 滿、worktree 的 node_modules 為 darwin-arm64。測試結果依 Antigravity 留存證據核對（見第 3 節）。
- **已裁定**：教師監看 `events` 不加 10 秒寬限，維持現行（教師 12/8 15:49）。
- 分工：Antigravity（Hydrogen）實作、Claude 審查，不同廠商，符合常規。

## 1. Codex 四項 FAIL 逐項複核

| # | Codex 指出 | 修補 | 判定 |
|---|---|---|---|
| 1 | 快篩到期不自動關；關閉信號後延遲回應重開對話框 | `StudentMoodGate` 依 `closesAt` 排 `setTimeout`（比對同一 `closesAt` 才清）；`load()` 以 `epoch` 世代比對，關閉／他班／錯誤時 `epoch++`，舊回應捨棄；回應本身過期也不開 | PASS |
| 2 | 規則只認 V2 名冊，V1 `roster/{email}` 學生監聽被拒；終止錯誤未處理 | `courseStudentMatch` 依 `rosterVersion` 分 V2／V1；逐條比對 `functions/src/index.ts` `access()`：未封存、已發布、`enabled`、`classId ∈ published.classIds` 全部一致（V2 另驗 `courseId`，只更嚴）。`watchLiveSignal` 終止後只轉發一次錯誤、不再送值；三個使用端皆傳 `onError` | PASS |
| 3 | 草稿儲存以 `JSON.stringify` 比較，鍵序／省略預設值誤發信號 | `courseFeaturesEqual` 兩邊先 `normalizeCourseFeatures` 再逐鍵比較，排除清單逐項比；`prevFeatures` 改由 `courseFeaturesFromRecord` 取 | PASS |
| 4 | 請求進行中到達的新版本信號遺失 | `refresh()` 加 `needRefetch`，進行中再收到信號或 focus 即標記，完成後 `do…while` 補抓 | PASS |
| — | AP2 只開快篩時白讀 `getClassroomCourse` | 掛載條件改為 `teachingConsole` 或 `classroomInteraction`，與後端一致；對照 1.17.8 原條件，原本 AP2 的呼叫即被後端拒絕，無功能損失 | PASS |

## 2. 不擋部署、記錄備查
1. **裝置時鐘**：快篩自動關閉用學生手機時鐘比對伺服器 `closesAt`。手機時間快很多會提早關。手機一般自動校時，且原本信號判斷已用同法，風險低。
2. **補抓遇錯中止**：`getClassroomCourse` 若在補抓迴圈中失敗（離線），該次補抓放棄，待下一個信號或 60 秒後回焦補上。
3. **快篩監聽被拒後不再重試**：學生能看到課程即代表已通過 `access()`，規則語意相同，正常情況不會被拒；被拒只發生在封存、班級撤下等本就應拒的情況。
4. **旗標中途開關**（Codex b 節）：教師上課中才開啟 `teachingConsole`／`classroomInteraction`，已開著頁面的學生需重新整理才生效。與 1.17.8 相同，非新問題。

## 3. 證據核對
- `課程平台-驗收證據/2026-12-08/polling-to-signals-fix/npm-check.log`（12:52）：前端 393/393、Functions 166/166，fail 0、skipped 0。
- `emulator.log`：定時輪詢 0 次／人·時；30 人 30 分鐘呼叫 18,000 → 150；有效／無效 V1 名冊、鍵序逆轉草稿案例通過；最大延遲 77–181 ms。
- 新增回歸測試看過內容，非空殼：快篩「關閉後舊回應不重開」「前景到期自動關」用可控時鐘與掛起的請求實測；課程 v2 進行中 v3 補抓；監聽終止只回報一次。

## 4. 教師監看 10 秒寬限：建議不採用（教師 12/8 15:49 裁定採納建議，維持現行）
- 教師監看在課堂上通常開著投影，很少切背景；切回時重讀上限約 503 讀，以 Firestore 單價計不到新台幣 0.01 元。
- 加寬限要改既有「背景立即歸零」驗收合約並新增四類測試，小期末前不值得承擔變動。
- 若教師日後常切視窗再看監看，再開此項。

## 5. 部署前步驟
1. 教師 Mac：`colima start` → `caffeinate -i bash ~/Documents/ChatGPT/課程平台-私有/ubuntu-replay/ubuntu-replay.sh 1c6726ab` → `colima stop`。
2. 重播 PASS → 推分支、開 PR、手機核准 Deploy platform。
3. 上線後抽查：學生頁開快篩能即時跳出、時間到自動關；Firebase 用量頁 Functions 叫用數應明顯下降。
