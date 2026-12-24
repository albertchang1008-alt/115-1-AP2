# Antigravity（Hydrogen）任務：1.21.0 排程點名獨立驗收（#106，2026-12-24，Claude 交辦）

實作：Claude；驗收：Hydrogen（不同家）。驗收者只判定與回報，不改程式、不 push、不開 PR、不合併、不部署。

## 開工先核對（任何一項不符就停下回報）
- worktree `/Users/HHC/Documents/ChatGPT/課程平台1.0/.worktrees/attendance-schedule`，分支 `feature/attendance-schedule`，工作樹乾淨，VERSION 1.21.0。只在本機，沒有 push。
- 程式提交 `5dff0a21d9a57dc48677d7441f36f6dfe21d3d94`，tree `2de18ac82179764e270dd5e835276dd18fd7ce78`。分支頭在它之後只多本檔：`git diff --stat 5dff0a21 feature/attendance-schedule` 只能列出本檔。
- 已含正式版 1.20.1：`git fetch origin && git merge-base --is-ancestor origin/main feature/attendance-schedule`（寫這份時 `origin/main` 是 `26151cbc`）。
- 沒有別的完整檢查、Firestore Emulator 或 Colima 工作在跑；有就等，不要停別人的程序。
- 接電源、蓋子開著，長指令用 `caffeinate -is` 包起來。測試會連外抓 Google Fonts，全程要有網路。

需要時讀：`CLAUDE.md`、`handoff.md`、`docs/UBUNTU_REPLAY.md`、`docs/READABILITY_STANDARD.md`。整個功能的差異：`git diff 26151cbc..5dff0a21`。

## 功能規格
教師原話：「我也希望點名的功能可以有排程的功能」，附 Zuvio「排程點名」畫面。

1. **設定**：班級點名頁 →「排程點名」。「每週」（開始日、結束日、星期幾、時間）或「只有一次」；開放 0.5–30 分鐘；數字碼與 QR 更換秒數在「進階」。一律台灣時間，最長一年，每班最多 20 個。
2. **開啟**：`attendanceRunSchedules` 每分鐘查一次到期排程。教師點名頁或學生端查詢時若已到期，也會順便開啟。到期判斷、開啟節次、推進下一次時間在同一筆交易，同時觸發只開一場。
3. **簽到時間**從實際開啟起算，所以晚一點開也給足時間。
4. **衝突**：同課程已有點名或試簽進行中就等它結束再開；超過原訂時間 10 分鐘仍不能開，略過這一次，清單寫出原因。長時間沒執行也不補開舊的、不連開。
5. **略過與恢復**：每個日期可「略過這天」和「恢復」，不影響其他日期。修改帶版本號，舊分頁的修改會被拒。
6. **零簽到作廢**：排程開的點名結束時沒有任何人簽到，視為沒有點名：不記未到、不進統計與通知，移到「已刪除」並註明原因，可復原。復原後照手動規則記未到。教師再開放過的節次不作廢。手動點名零簽到照舊記未到。
7. **投影**：點名頁原本就開著，時間到自動進入投影；晚開頁面的人按「回到投影」。分組有未儲存內容時只提示，不跳走。
8. **功能關閉、課程封存、班級移出課程**：到期時略過並記原因，不影響別的排程。

沒有新的功能開關：上線後，已開「點名」的課程會直接看到「排程點名」。沒有做 GPS 簽到和「遲到」狀態，教師附圖有這兩項，不列為失敗。

**資料與權限**：排程在頂層集合 `attendanceSchedules`，rules 全拒，只經 callable。課程的 `attendanceState/current` 多一個 `nextScheduleAt`；節次多一個 `scheduleId`。新增 4 個函式：`attendanceRunSchedules`（每分鐘排程）、`attendanceSchedules`、`attendanceScheduleSave`、`attendanceScheduleDelete`。索引沒有變更。

## 必跑（Mac，Node 22）
另開乾淨的 detached worktree（例如 `.worktrees/verify-1.21.0-hydrogen`）放在分支頭，`npm ci`、`npm ci --prefix functions`，再跑：

```bash
caffeinate -is npm run check
npm run version:check
node functions/scripts/check-entry.cjs
node scripts/attendance-ui-check.mjs --out <證據資料夾>/attendance-ui
npx firebase emulators:exec --only firestore --project demo-attendance-schedule "node scripts/attendance-schedule-emulator.mjs"
npx firebase emulators:exec --only firestore --project demo-attendance-race "node scripts/attendance-emulator-race.mjs"
npx firebase emulators:exec --only firestore --project demo-attendance-schedule "node scripts/attendance-unattended-race.mjs"
npm run quiz:emulator
```

模擬器一次只能跑一個（共用連接埠）。Claude 自檢（Mac）數字，不得變少：

| 部分 | 數字 |
|---|---|
| 前端測試 | 484／484 |
| 後端測試 | 220／220 |
| 後端入口 | 109 個函式 |
| 閱讀 | 17／17，4,864 畫面，0 問題，0 略過（升版號前跑的；升版後沒有整套重跑） |
| 點名畫面檢查 | `failures` 空、`pageErrors` 空 |
| `attendance-schedule-emulator` | 4 回合，每回合 32–33 個同時請求只多一場；rules 12 項全拒 |
| `attendance-emulator-race` | `failures` 空 |
| `attendance-unattended-race` | 60 回合兩次都通過：升版前 17 回合有人簽到、43 回合作廢；升版後 18／42 |

升版號後，Claude 只重跑後端全部、讀版本檔的前端測試、排程測試、建置、後端入口與最後一支並行檢查，全過。**最終提交還沒有單一指令的 `npm run check` 全過紀錄**，由你補上。

## 非 root Ubuntu 重播
標準工具沒有點名畫面與點名並行測試，用副本加步驟，不改原工具：

```bash
SRC="$HOME/Documents/ChatGPT/課程平台-私有/ubuntu-replay"
RUN="$HOME/.ap2-replay-tool-1.21.0"
mkdir -p "$RUN" && cp "$SRC/Dockerfile" "$SRC/in-container.sh" "$SRC/ubuntu-replay.sh" "$RUN/"
cat > "$RUN/extra-steps.txt" <<'STEPS'
  step S1-attend-tests runner "npx tsx --test tests/attendance*.test.ts && node --test functions/tests/attendance.test.cjs"
  step S2-attend-ui runner "node scripts/attendance-ui-check.mjs --out $OUT/attendance-ui"
  step S3-schedule-emu runner "NO_UPDATE_NOTIFIER=1 firebase emulators:exec --only firestore --project demo-attendance-schedule 'node scripts/attendance-schedule-emulator.mjs'"
  step S4-attend-race runner "NO_UPDATE_NOTIFIER=1 firebase emulators:exec --only firestore --project demo-attendance-race 'node scripts/attendance-emulator-race.mjs'"
  step S5-unattended-race runner "NO_UPDATE_NOTIFIER=1 firebase emulators:exec --only firestore --project demo-attendance-schedule 'node scripts/attendance-unattended-race.mjs'"
STEPS
awk -v f="$RUN/extra-steps.txt" '/^  step 12-clean/{while((getline l < f)>0) print l} {print}' "$SRC/in-container.sh" > "$RUN/in-container.sh"
bash -n "$RUN/in-container.sh" && grep -nE '^  step (S[1-5]|12)' "$RUN/in-container.sh"
```

應列出 S1–S5 與 12-clean 共 6 行。Claude 只驗過語法與插入位置，沒有在容器實跑。接著（一定要帶提交，不帶會跑舊的預設值）：

```bash
colima start && colima list   # 應為 6 CPUs、8GiB
caffeinate -is bash "$RUN/ubuntu-replay.sh" "$(git -C "$HOME/Documents/ChatGPT/課程平台1.0" rev-parse feature/attendance-schedule)"
colima stop                   # 只在 Colima 是你自己啟動時執行
```

背景執行並寫完成檔，不輪詢。`02-tree` 要等於分支頭的 tree。`06-check-all.log` 的閱讀彙總須為 17 份全過、0 略過。有失敗先看 `core-first.txt`。最多 2 輪，兩輪都要如實列出。

## 必驗（自己設計反例，不只重跑既有測試；逐項寫 PASS／FAIL 與證據）

| # | 項目 | 通過標準 |
|---|---|---|
| 1 | 同時觸發只開一場 | 真實 Firestore Emulator，多個執行個體的排程函式＋教師頁＋學生查詢同時觸發，只多一場、下一次時間只推進一次；同一刻教師按「開始點名」也只有一場 |
| 2 | 衝突延後 | 前一場（點名與試簽各測一次）未結束時不開；10 分鐘內結束就補開，簽到時間給足 |
| 3 | 逾時略過 | 剛好 10 分鐘仍會開，超過才略過，兩邊各測；略過時要記原因、推進到下一次；停擺數週後不補開、不連開 |
| 4 | 略過與恢復 | 略過的那天不開，恢復後會開；不影響其他日期；兩個分頁同時改，舊的被拒 |
| 5 | 零簽到作廢與還原 | 不記未到、不進出席統計、通知、匯出；「已刪除」看得到原因並可復原；復原後全班照手動規則；再開放過的不作廢 |
| 6 | 作廢與最後一刻簽到同時發生 | 見下一節，三項檢查都要成立 |
| 7 | 功能關閉 | 關閉「點名」後到期不開並記原因，其他課程照開；四個函式中的三個 callable 都拒絕；重新開啟後從下一次恢復 |
| 8 | 權限 | 學生、未登入、他課教師呼叫 `attendanceSchedules`、`attendanceScheduleSave`、`attendanceScheduleDelete` 都被拒；三種身分直接讀寫 `attendanceSchedules` 集合都被 rules 拒；學生回應中沒有簽到碼 |
| 9 | 既有功能不受影響 | 手動點名（含零簽到照記未到）、延長、再開放、試簽、抽點、分組、匯出、通知，行為與 1.20.1 相同 |
| 10 | 畫面 | 390×844 與 1280，預設與特大字：排程清單、新增、修改、略過與恢復、自動進投影、晚開頁面回到投影；無橫向捲動，按鈕與欄位至少 44px。親自看截圖並描述 |
| 11 | 時區與日期 | 用 `TZ=UTC` 與 `TZ=Asia/Taipei` 各跑一次排程測試；跨年、開始日不是該星期、結束日當天都正確 |
| 12 | 合併 | 1.20.1 的 `quizImage`、`zuvioExamImage` 與排程 4 個函式都在 `functions/src/index.ts` 匯出，也都在 `check-entry.cjs` 清單 |

重點讀程式：`functions/src/attendance.ts` 的 `runSchedule`、`runDueSchedules`、`openSession`、結束節次的交易，以及 `attendanceScheduleSave` 修改「正在等待的那一次」。

### 第 6 項的做法
腳本：`scripts/attendance-unattended-race.mjs`。由 Claude 上次驗證用的暫存腳本整理而成，不列入 `npm run check`。

- 真實 Firestore Emulator，兩個獨立的後端執行個體：一個負責結束，一個負責簽到。
- 60 回合。每回合由排程開啟一場，3 位合成學生簽到與「提前結束」同時送出。結束固定在 10 毫秒後；第一位學生延後 0–22 毫秒，逐回合錯開，後兩位各再晚 6 毫秒。
- 三項檢查：有人收到「簽到成功」就不能作廢，其餘記未到；沒有人成功就一定作廢，而且沒有出席紀錄；準時紀錄數等於收到成功的人數。
- 「有人成功」與「作廢」兩種結果都要出現過（`covered: true`），否則時間差沒有撞到，不算通過。機器較慢時各種結果的比例會不同，屬正常。
- 請另外自選至少一種時間差或人數，例如不按結束、改由時間到自動結束，讓最後一刻簽到與自動結束相撞。

## 不可代稱已測
- **真手機掃 QR 簽到只能由 Han 做。** 模擬器、瀏覽器 390 寬、Playwright 都不算，報告要列在「未驗」。
- 正式 Firebase 上每分鐘排程實際觸發、延遲與費用，也列「未驗」。

## 部署注意（這次不部署；供裁定與日後部署使用）
1. 順序：Firestore rules 與 Functions 先，前端後。`Deploy platform` 本來就照這個順序跑，但 **`deploy_rules` 預設不勾，這次要勾**；`deploy_indexes` 不用勾。舊前端搭新後端可以正常使用。
2. **#84（部署帳號缺排程權限）唯讀查證，2026-12-24：無法確認已完全解決。**
   - 原問題：12/10 Deploy #9 在 `expireAssessments` 設定呼叫權限時失敗。之後 #11–#14 都一次成功；#15 第 1 次又在 `attendancePurgeDeleted` 的同一步驟失敗，重跑後成功。#15 的裁定推論是短時間請求過多，沒有證實。
   - 有利證據：1.20.1 新增的 `quizImage`、`zuvioExamImage` 可從外部呼叫。建立它們和建立排程函式，都要用同一種「設定呼叫權限」的權限。
   - 未證實：現有 5 支排程函式都在 #9 之前就建立了，之後沒有**新建**過排程函式，所以部署帳號能不能新建 Cloud Scheduler 工作（`cloudscheduler.jobs.create`）沒有證據。這次正好要新建一支。
   - 沒有直接讀到 IAM 角色清單：這台 Mac 沒有 `gcloud`，Firebase CLI 沒有這個查詢。部署前請 Han 在 Google Cloud 主控台 IAM 頁查看 `github-deploy` 帳號有沒有 Cloud Scheduler 管理員（`roles/cloudscheduler.admin`）或含 `cloudscheduler.jobs.create` 的角色。
3. 部署若在這支函式失敗，重跑變綠不代表權限已設好：部署工具可能把已建立的函式當成沒有變更而略過。
4. 部署後一定要核對：`attendanceRunSchedules` 每分鐘有一筆執行紀錄且沒有錯誤；再到 test 班排一個幾分鐘後的「只有一次」，**關掉所有平台頁面**等它開啟。頁面開著時由查詢順便開啟，測不出排程函式有沒有在跑。
5. 退版：舊版沒有這 4 個函式，`Deploy platform` 遇到雲端多出來的函式會停住，要先由教師同意並刪除這 4 個函式再退後端。排程資料留著不影響手動點名，但不會自動開啟。

## 限制
- 只用合成資料；報告、截圖、提交不得有學生真實姓名或 email。
- 不動正式 Firebase、IAM、課程開關；不改其他 worktree 或分支；不停止不是你啟動的程式。
- 不用 `--no-verify`，不刪減或跳過測試。同一項失敗最多重跑 2 次，第 3 次停下回報；每次失敗都要寫進報告。
- 發現問題寫進報告，由 Claude 修。證據放 `課程平台-驗收證據/<當天>/release-1.21.0-hydrogen/`，保存 7 天。

## 完成後
1. 報告寫在主工作區 `docs/release/RELEASE_1.21.0_HYDROGEN_VERIFY_<日期>.md`，開頭「給 Claude 的摘要」不超過 15 行：PASS／FAIL、偏離、未驗項目、最多 5 個抽查項目。沒做的不標通過。
2. 寫週誌：`python3 scripts/devlog.py add "<標題>" "<內容>"`。
3. `CODEX_QUEUE.md` 的 #106 改「停-等Claude」（若還沒有這一列，用下面的文字新增），寫 `handoff/next.json`；若當時有別的佇列在等教師，改放 `handoff/pending/`。
4. 跑 `python3 scripts/check_handoff.py`，通過才收工。最後附「交給下一個 AI」，對象 Claude：審閱報告並裁定。部署須教師另外同意。

## 佇列列（主工作區 `CODEX_QUEUE.md` 用）
`CODEX_QUEUE.md` 不在這個分支裡，放在主工作區；Claude 這次限定不動其他工作區，所以先寫在這裡：

```
| 106 | 1.21.0 排程點名（每週／單次、略過、零簽到作廢） | .worktrees/attendance-schedule；feature/attendance-schedule（未push） | 待驗收 | Antigravity | 已併入 1.20.1（26151cbc），Mac 自檢通過；交 Hydrogen 獨立驗收與 Ubuntu 重播。部署前查 #84 排程權限；真手機掃 QR 由教師做 | .worktrees/attendance-schedule/docs/attendance/VERIFY_1.21.0_HYDROGEN.md |
```
