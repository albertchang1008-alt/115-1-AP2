# 1.17.10 整合審查與完整 Ubuntu 非 root 重播報告（2026-12-10）

## 給 Claude 的摘要

- **狀態**：待 Claude 覆核原始證據（合併審查與完整 14 步模式 Ubuntu x86_64 非 root 重播全數 PASS，0 `core`）。
- **分支 / 提交**：`feature/1.17.10`（`.worktrees/release-1.17.10`），Ubuntu 重播實測 `b349e316`（tree `07fffd20`，基準 `314f638d`，版本 `1.17.10`）。
- **合併內容審查**：① `src/App.tsx:195–204` 衝突保留 `#80` 的 `hashTab` 與 `#79` 的 `signals = firestoreSignals` 簽名 ② `firestore.rules:32–95` 保留 `quizSignals`、`platformQuizzes` 與 `liveSignals` ③ `functions/src/index.ts:1610` 與 `check-entry.cjs:49` 保留 `zuvioIssueBatchToken`（82 入口）④ 學生端 `liveSignals`（`course`／`mood`／`assessments`）與 `quizSignals` 並存且無重複訂閱。
- **Ubuntu 完整重播（`ubuntu-replay-b349e316-0105`）**：13/13 執行步 **全部 PASS**（0 fail、0 skipped、0 `core-first.txt`、`12-clean` PASS）：
  - `06-check-all`：82 後端入口、`version:check` `1.17.10`、前端 `397/397`、後端 `172/172`、可讀性 `17/17` 份 4,864 畫面（0 issues、0 errors）。
  - `07-readability-hit` PASS、`08-version` PASS、`09-zuvio-e2e` PASS、`10-quiz-emulator` PASS（54 人進場／交卷 + 第二階段全部斷言）、`11-quiz-browser` PASS（57 畫面、0 problems、lifecycle 6 項 0 殘留）、`12-clean` PASS。
- **原始證據位置（保存至 2026-12-17）**：`/Users/HHC/Documents/ChatGPT/課程平台-驗收證據/2026-12-10/ubuntu-replay-b349e316-0105/`。
- **抽查建議**：① `summary.txt` 與 `06-check-all.log` ② `10-quiz-emulator.log` 與 `11-quiz-browser.log` ③ `09-zuvio-e2e.log` 與 `07-readability-hit.log` ④ `src/App.tsx:195–205`、`firestore.rules:32–95`、`functions/src/index.ts:1585–1620`。

## 一、合併內容審查

- `git show b97f4ce0 -- src/App.tsx`：僅 `src/App.tsx:195–204` 發生衝突，合併結果同時保留 `#80` 的 `hashTab` 與 `#79` 的 `App({ initialApi = cloud, signals = firestoreSignals })`。
- `firestore.rules`：`match /quizSignals/{key}`、`match /courses/{courseId}/platformQuizzes/{sittingId}/...` 與 `match /courses/{courseId}/liveSignals/{signalId}` 皆完整存在。
- `functions/src/index.ts` 與 `functions/scripts/check-entry.cjs`：`zuvioIssueBatchToken` 已匯出並納入 82 個後端入口檢查。
- 學生端訂閱：`src/App.tsx` 訂閱 `course`／`mood` `liveSignals`、`src/Student.tsx` 訂閱 `assessments` `liveSignals`、`src/PlatformQuizStudent.tsx` 訂閱 `quizSignals` 並使用 `useVisibleInterval`，彼此路徑獨立、無重複訂閱。

## 二、Ubuntu x86_64 非 root 重播摘要

- 指令：`bash "$HOME/Documents/ChatGPT/課程平台-私有/ubuntu-replay/ubuntu-replay.sh" b349e316`
- 結果：`00-env`（2s）、`01-extract`（2s）、`02-tree`（18s）、`03-npm-ci`（14s）、`04-pw-deps`（28s）、`05-system-chrome`（0s）、`06-check-all`（2259s）、`07-readability-hit`（1656s）、`08-version`（2s）、`09-zuvio-e2e`（14s）、`10-quiz-emulator`（68s）、`11-quiz-browser`（84s）、`12-clean`（1s）全數 **PASS**。
- `core` 偵測：每步結束皆執行 `check_core`，全程無產生 `core`（無 `core-first.txt`）。
