# Antigravity（Hydrogen）任務：完成度看板上線候選驗收（#105，2026-12-24，Claude 交辦）

> **草稿，先不要開工。** 要送哪一版由教師決定。定案後 Claude 會在下表勾選版本、補 Ubuntu 紀錄，並把佇列 #105 改成「停-等Antigravity」，才算正式交辦。

## 兩版差異（全文只有這張表分版，其餘共用）
| 項目 | A 看板單獨版 | B 看板＋1.21.0 排程點名 |
|---|---|---|
| 這次要驗 | ☐ | ☐ |
| 分支與 worktree | `feature/completion-board-v2-only`<br>`.worktrees/completion-board-v2-only` | `feature/release-1.22.0`<br>`.worktrees/release-1.22.0` |
| 程式提交 | `fbef58b327f316c4c8fe2589238d810b600c92bd` | `7fc30046506d6bdd935a5f884cf5646e3e32f7cd` |
| tree | `7752c73a558c80b44b3cd11e85f5c1c487debba8` | `bd9453bd18d4466fc971a1728035a4a0c4563bdd` |
| VERSION | 1.20.1（還沒升版，刻意的） | 1.22.0 |
| 必須是祖先 | `26151cbc`、`c12f1559` | 左列兩個，加上 `a22dc9e8` |
| 不可是祖先 | `88824873`、`a22dc9e8` | `88824873` |
| 實際匯出函式（`26151cbc` 為 155） | 159，新增 4、移除 0 | 163，新增 8、移除 0 |
| `check-entry` 顯示（固定清單，不是總數） | 109 | 113 |
| 前端／後端測試 | 508／207 | 513／220 |
| 只有這版要驗 | 無 | 第 6、7 項 |

看板 V2（`c12f1559`）與 1.21.0（`a22dc9e8`）各自已由你驗過，**這次只驗新增的差異**。

## 開工先核對
上表的分支、提交、tree、VERSION、祖先都相符，而且工作樹乾淨；不符就停下回報。B 版的分支頭可以比程式提交多報告與交辦檔。
另開 detached worktree 執行，不動原 worktree。

## 先讀
`CLAUDE.md`、`handoff.md`、`CODEX_QUEUE.md`（#105），以及 `feature/release-1.22.0` 內 `docs/completion-board/COMPLETION_BOARD_1.22.0_INTEGRATION_REPORT_2026-12-24.md`。

## 要驗
1. **`finish()`**（`functions/src/completionBoard.ts`）：只有自己的等待逾時，或 gRPC 代碼 1、4、13、14 才讀底確認，其他錯誤直接拋出。
   - 確認反例有效：拿掉 `if (!uncertainCommit(e)) throw e;`，模擬器應在撤權那一組失敗；試完還原。
   - 自寫一個不同的反例，例如代碼 7、9 或一般 `Error`。
   - 判斷代碼清單是否合理，有沒有漏掉的連線錯誤。
2. **假名替換**：目前檔案沒有原姓名、遮名寫法與原學號；斷言只換字串，沒有放寬或刪除。**報告與提交訊息不要寫出原姓名或學號。** Git 歷史不在這次範圍。
3. **函式清單**：載入編譯產物，數有 `__endpoint` 的匯出，對照上表；`dailyStats` 還在。
4. **學生端完成度**與 `26151cbc` 相同：看比對紀錄，再自選一批假進度抽跑。
5. **兩版內容一致**：`finish()`、反例測試、假名替換在兩個分支相同。
6. **合併正確性（只有 B）**：`firestore.rules`、`functions/scripts/check-entry.cjs`、`functions/src/index.ts`、`package.json` 兩邊內容都在，沒有重複或遺漏。
7. **點名與看板互不影響（只有 B）**，請自己寫情境實跑：
   - 排程開點名、學生簽到、自動作廢時，看板的底與學生進度不變。
   - 看板計算、整班重算、記錄學生開啟時，點名場次與排程不變。
   - 關閉點名功能，看板照常。
   - 學生直接點簽到連結進來，開啟紀錄失敗時仍能簽到。

## 實跑
- 先看 Claude 的紀錄，再抽跑，不必全部重跑。
- Mac 必跑一次：`npm ci`、`npm ci --prefix functions`、`caffeinate -is npm run check`。
- 抽跑 `npm run completion:emulator`（24 組）；B 版再加 `scripts/attendance-schedule-emulator.mjs`。
- Ubuntu：若報告已有 Claude 的非 root 重播紀錄，只核對提交、tree、`summary.txt` 與失敗段，不重跑。
- 8080 埠可能被別的工作占用。先查再跑，**不要停別人的程序**。

## 限制
- 只用假資料；不讀線上 Firestore。不改程式、不 push、不開 PR、不合併、不部署。
- 不用 `--no-verify`，不刪減或跳過測試，不動其他 worktree。
- 同一項失敗最多重跑 2 次，第 3 次停下回報；每次失敗都要寫進報告。
- 證據放 `課程平台-驗收證據/<當天>/completion-board-release-hydrogen/`，保存 7 天。

## 完成後
1. 報告寫在主工作區 `docs/release/COMPLETION_BOARD_RELEASE_HYDROGEN_VERIFY_<日期>.md`，註明驗的是 A 或 B。開頭「給 Claude 的摘要」≤15 行，未做的不標通過。
2. 寫週誌；`CODEX_QUEUE.md` #105 改「停-等Claude」；在 `handoff/pending/` 新增交棒檔，不覆蓋別件的 `handoff/next.json`。
3. 跑 `python3 scripts/check_handoff.py`，通過才收工。
4. 最後回覆附「交給下一個 AI」區塊，對象 Claude。合併與部署須教師另外同意。
