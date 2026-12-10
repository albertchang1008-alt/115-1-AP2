# #79 教師監看測試時序修補與 Ubuntu 專項重播報告（2026-12-08）

## 給 Claude 的摘要

- **狀態**：待 Claude 覆核（只改測試 `tests/polling-to-signals.test.ts`，未動 `src/`；Mac 與 Ubuntu x86_64 非 root 專項重播皆全數 PASS）。
- **分支 / 提交**：`feature/polling-to-signals`＠`ba20226d`（前置 `7a27af22` 納入裁定／審查報告，基準 `7385b6f2`）。
- **測試修補**：`Teacher getMoodLive pauses while document.hidden is true and resumes immediately on visible` 改記錄 `{ at, hidden }`；等「狀態：開放中」後推進虛擬時鐘 `3,000 ms` 穩定，於同一個 `evaluate` 讀基準並 `__setHidden(true)`；斷言背景 `60,000 ms` 內 `hidden:true` 為 0 次、回前景 `1,000 ms` 內出現 `hidden:false` 新呼叫。
- **前景／背景呼叫紀錄（Mac 10 次＋Ubuntu 10 次＋Ubuntu `npm test`）**：每次皆為 **foreground=5、background=0**（掛載穩定含 3s 共 4 次前景呼叫 + 背景 60s 共 0 次 + 回前景後 1 次 `hidden:false`）。
- **Mac 驗證**：`npx tsx --test tests/polling-to-signals.test.ts` 連跑 **10/10 次 PASS**（每次 `7/7`、0 fail、0 skipped）；`npm run check` **PASS**（前端 `393/393`、後端 `166/166`、可讀性 `17/17` 份 4,864 畫面、build 1.17.9 通過）。
- **Ubuntu x86_64 非 root 專項重播（`ba20226d --focus polling`）**：`00-env`～`05-system-chrome`、`F1-polling-x10`（10/10 次 `7/7`）、`F2-npm-test`（`393/393`、0 fail、0 skipped）、`12-clean` 全數 **PASS**；每步後 `core` 偵測皆無產生 `core`（無 `core-first.txt`）。
- **抽查建議**：① `tests/polling-to-signals.test.ts:276–348` ② `課程平台-私有/ubuntu-replay/{Dockerfile,ubuntu-replay.sh,in-container.sh}` ③ `ubuntu-replay-ba20226d-polling-2303/summary.txt`、`F1-polling-x10.log`、`F2-npm-test.log`。

## 一、重播工具修改（`課程平台-私有/ubuntu-replay/`）

1. `Dockerfile`：`apt-get install` 加入 `file` 套件。
2. `ubuntu-replay.sh`：新增 `--focus polling` 參數（預設 14 步完整模式不變），傳遞 `REPLAY_FOCUS=polling` 至容器。
3. `in-container.sh`：建立起始標記 `/tmp/replay-start.marker`，於每個 `step` 結束後檢查 `$SRC/core` 或較標記新的 `core*`（首次出現寫 `$OUT/core-first.txt`，不移動、不刪 `core`、不設 `ulimit -c 0`）；`REPLAY_FOCUS=polling` 時只跑 `00`–`05`、`F1-polling-x10`、`F2-npm-test`、`12-clean`。

## 二、Ubuntu 專項重播摘要（`ubuntu-replay-ba20226d-polling-2303`）

- 證據位置：`/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-08/ubuntu-replay-ba20226d-polling-2303/`（保存至 **2026-12-15**）。
- `summary.txt`：commit `ba20226d95a061ef5e25f446da9a82b8383f277b`、tree `bab1d741dfdb527fd6d2f0d5b7318f1fdc8159c0`，結果：**全部 PASS**（`00-env` 1s、`01-extract` 2s、`02-tree` 17s、`03-npm-ci` 18s、`04-pw-deps` 23s、`05-system-chrome` 1s、`F1-polling-x10` 444s、`F2-npm-test` 554s、`12-clean` 0s）。
