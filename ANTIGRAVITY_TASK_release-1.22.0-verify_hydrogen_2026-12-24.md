# Antigravity（Hydrogen）任務：1.22.0 整合差異驗收（#105，2026-12-24，Claude 交辦）

教師已選定：1.21.0 先上線，看板走合併版 1.22.0。看板 V2（`c12f1559`）與 1.21.0（`a22dc9e8`）各自已由你驗過，**這次只驗整合差異**。

## 開工先核對（不符就停下回報）
| 項目 | 應為 |
|---|---|
| 分支 | `feature/release-1.22.0`，位於 `.worktrees/release-1.22.0`，工作樹乾淨 |
| 要驗的 commit 與 tree | 分支最新提交，編號見佇列 #105 與交棒檔（以下稱「驗收 commit」） |
| 程式提交 | `7fc30046506d6bdd935a5f884cf5646e3e32f7cd`，tree `bd9453bd18d4466fc971a1728035a4a0c4563bdd` |
| 程式提交之後 | 只有文件：`git diff --stat 7fc30046 <驗收 commit>` 只列出本檔與整合報告 |
| 祖先 | `26151cbc`、`c12f1559`、`a22dc9e8` 都是；`88824873` **不是** |
| VERSION | 1.22.0 |

另開 detached worktree `.worktrees/verify-1.22.0-hydrogen`，不動原 worktree。

## 先讀
主工作區 `CLAUDE.md`、`handoff.md`、`CODEX_QUEUE.md`（#105）；分支內 `docs/completion-board/COMPLETION_BOARD_1.22.0_INTEGRATION_REPORT_2026-12-24.md`。

## 要驗
1. **合併正確性**：`firestore.rules`、`functions/scripts/check-entry.cjs`、`functions/src/index.ts`、`package.json` 兩邊內容都在，沒有重複或遺漏。
2. **`finish()`**（`functions/src/completionBoard.ts`）：只有自己的等待逾時，或 gRPC 代碼 1、4、13、14 才讀底確認，其他錯誤直接拋出。
   - 確認反例有效：在你自己的 worktree 拿掉 `if (!uncertainCommit(e)) throw e;`，模擬器應在撤權那一組失敗；試完還原。
   - 自寫一個不同的反例，例如代碼 7、9 或一般 `Error`。
   - 判斷代碼清單是否合理，有沒有漏掉的連線錯誤。
3. **假名替換**：目前檔案沒有原姓名、遮名寫法與原學號；斷言只換字串，沒有放寬或刪除。**報告與提交訊息不要寫出原姓名或學號。** Git 歷史不在這次範圍。
4. **點名與看板互不影響**，請自己寫情境實跑：
   - 排程開點名、學生簽到、自動作廢時，看板的底與學生進度不變。
   - 看板計算、整班重算、記錄學生開啟時，點名場次與排程不變。
   - 關閉點名功能，看板照常。
   - 學生直接點簽到連結進來，開啟紀錄失敗時仍能簽到。
5. **函式清單**：載入編譯產物，數有 `__endpoint` 的匯出。`26151cbc` 155 支，本版 163 支，新增 8、移除 0；`dailyStats` 還在。`check-entry` 顯示的 113 是固定清單，不是總數。
6. **學生端完成度**與 `26151cbc` 相同：看比對紀錄，再自選一批假進度抽跑。

## 實跑：Mac
- 先看 Claude 的紀錄，再抽跑。
- 必跑一次：`npm ci`、`npm ci --prefix functions`、`caffeinate -is npm run check`。應為前端 513、後端 220、閱讀 17／17（4,864 畫面），0 失敗、0 略過。
- 抽跑 `npm run completion:emulator`（24 組）、`scripts/attendance-schedule-emulator.mjs`。
- 8080 埠可能被別的工作占用。先查再跑，**不要停別人的程序**。

## 實跑：Ubuntu 非 root（必跑，從頭到尾完整一次）
Claude 的重播分成三次執行，沒有一次從頭到尾通過的紀錄，所以請你對驗收 commit 完整跑一次。

- **同一時間只開一個容器**，也不要和 Mac 的完整檢查同時跑。跑前確認沒有別的 Colima 工作。
- 工具已備好：`~/.ap2-replay-tool-1.22.0-full`。它是標準工具的副本，另加點名 S1–S5、看板 C1–C2、統計 C3、作答提醒 C4，以及 `06c-keep-errors`（不論成敗都保存閱讀檢查的逐份結果與錯誤堆疊）。這份工具只檢查過語法，還沒實跑；工具本身出錯時照實寫。

```bash
colima start
caffeinate -is bash "$HOME/.ap2-replay-tool-1.22.0-full/ubuntu-replay.sh" feature/release-1.22.0
```

- `02-tree` 要等於驗收 commit 的 tree。保存每一步的完整輸出，不要只留最後幾行。
- 背景執行並寫完成檔，不輪詢。Colima 是你自己啟動的才 `colima stop`。

**已知情況：** 前次重播，`water-sodium-regulation`（水鈉調節）的閱讀檢查第一次失敗：少 84 個畫面、1 個執行錯誤、0 個版面問題。之後該教材連跑 3 次與整份重跑都通過。**原因沒有確認**，當時沒有保存錯誤內容；只是推測兩個容器同時跑造成逾時。
**若再失敗，要查明原因，不可只重跑到通過**：先讀 `readability-json/water-sodium-regulation.json` 的 `errors`，寫出是哪個寬度、字級、步驟，以及是逾時還是程式錯誤，並在 `26151cbc` 上試著重現。

## 1.21.0 上線之後
本分支會再併入新的 main。若 `git diff <驗收 commit> <併入後>` 沒有內容差異，這次驗收仍有效；有差異由 Claude 判斷補驗範圍。這一步由 Claude 做，你不用等。

## 限制
- 只用假資料；不讀線上 Firestore。不改程式、不 push、不開 PR、不合併、不部署。
- 不碰 `feature/attendance-schedule` 與它的 worktree，不動佇列 #106。
- 不用 `--no-verify`，不刪減或跳過測試，不動其他 worktree。
- 同一項失敗最多重跑 2 次，第 3 次停下回報；每次失敗都要寫進報告。
- 證據放 `課程平台-驗收證據/<當天>/release-1.22.0-hydrogen/`，保存 7 天。

## 完成後
1. 報告寫在主工作區 `docs/release/RELEASE_1.22.0_HYDROGEN_VERIFY_<日期>.md`，開頭「給 Claude 的摘要」≤15 行，未做的不標通過。
2. 寫週誌；`CODEX_QUEUE.md` #105 改「停-等Claude」；在 `handoff/pending/` 新增交棒檔，不覆蓋 `handoff/next.json`。
3. 跑 `python3 scripts/check_handoff.py`，通過才收工。
4. 最後回覆附「交給下一個 AI」區塊，對象 Claude。合併與部署須教師另外同意。
