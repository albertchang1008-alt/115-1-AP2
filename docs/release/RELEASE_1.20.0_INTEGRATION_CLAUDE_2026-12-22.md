# 1.20.0 整合報告：作業上傳（#94）＋隨機抽點與分組（#102）

## 給 Claude 的摘要
- **2026-12-23 更新：已併入 1.19.1 並修正作業開關，最新狀態看第七節；以下第一至六節是併入前的紀錄。**
- 分支 `feature/release-1.20.0`（worktree `.worktrees/release-1.20.0`），程式頭 `b0883bb2`，併入上線後 main 的合併提交 `888d6fa4`。未 push、未開 PR、未合併 main、未部署。
- 依據：教師 2026-12-22 21:06 在決定卡選「和抽點分組合併成 1.20.0」。這是整合的核可，不是部署的核可。
- 基準：從 `feature/prescription` `163fee6d` 開分支。1.19.0 已於 12/22 上線（Deploy platform #12，`origin/main` `3fc133e6`），已併入；合併前後 tree 相同，自檢結果沿用（第六節）。
- 教師 12/22 23:08 同意 #102 樣張；Hydrogen 完整驗收的兩項開始條件都已成立。
- 併入 `c9e7adb1`（#94）與 `1cd013fa`（#102）；三個來源分支都沒有改動。
- Mac 自檢全過：前端 458/458、後端 199/199、建置、閱讀規範 17/17（4,864 畫面、0 問題）、emulator 規則 23 項＋並行送出 10 回、作業樣張 10/10、點名畫面檢查 0 失敗。
- 三個分支的測試標題逐一比對，合併後沒有少任何一項。
- 未做：非 root Ubuntu、真實 Firebase、實機、真實 HEIC 照片。
- 抽查 1｜Actions「Deploy platform」不會部署 `storage.rules`，要另外部署，否則學生不能上傳。
- 抽查 2｜抽點分組沒有自己的開關，跟著「點名」走；部署後已開點名的正式課，教師端會直接看到。
- 抽查 3｜同學號兩個 uid 都交過時，取最新送出的一筆（`shared/assignment.ts` 的 `latestSubmission`）。

## 一、合併衝突
| 檔案 | 情況 | 處理 |
|---|---|---|
| `functions/src/index.ts`（#94） | 兩邊都加匯入 | 處方籤與作業上傳都保留 |
| `shared/features.ts` | 兩邊都加功能名稱 | 保留 `singleWindow`、`prescription`，加上 `assignments` |
| `src/App.tsx` | 功能勾選清單同一行 | 共 9 個開關，順序與標籤逐一對應（截圖確認） |
| `functions/src/index.ts`（#102） | 點名匯出同一行 | 保留處方籤與作業上傳，點名匯出加 3 個分組函式 |

其餘檔案自動合併，逐檔比對「合併後新增的內容」與「原分支新增的內容」相同。函式匯出 157 個，等於三個分支的聯集。
`check-entry.cjs` 原本沒列 3 個分組函式，已補（100 → 103）。`features.assignments` 預設仍是關。

## 二、Hydrogen 三項觀察
1. 交一次模式：第一次其實已送出、學生刪掉一個檔再送，以前不會提示。改為須是同一批檔案（含數量）才算成功。提示文字改為「這份作業先前已經送出，不能再改；這次的更動沒有送出，老師收到的是下面列出的檔案。」（原句說「這次選的檔案沒有送出」，在只送部分檔案時不正確）。
2. 同學號有多筆不同 uid 的繳交：取最新 `submittedAt`，時間相同時取名冊目前的 uid。總表、作品牆、ZIP、檢視檔案都用同一筆。
3. `scripts/assignment-verify.mjs` 支援 `CHROME_PATH`，沒設時照舊用系統 Chrome。

第 1、2 項有新測試；第 3 項只確認沒設 `CHROME_PATH` 時正常，有設的情況由 Hydrogen 驗。

## 三、測試方式
`npm run check` 的四個部分拆開同時執行，項目沒有減少，但沒有用單一指令從頭跑一次；單一指令由 Hydrogen 完整驗收時執行。
`tests/*.test.mjs`（酸鹼教材）本來就不在 `npm test` 範圍，這次沒有跑。
寫死路徑自查：新增與修改的程式沒有 /Users 或 /private/tmp。

## 四、部署清單（相對 1.19.0；實際部署須教師同意）
| 項目 | 需要嗎 | 說明 |
|---|---|---|
| Functions | 需要 | 新增 5 個作業函式、3 個分組函式；`saveActivity` 等既有函式也有修改，全部部署 |
| Firestore rules | 需要 | 多一條 `attendanceGroups` 拒絕直接讀寫（原本的總拒絕規則也會擋） |
| Storage rules | **需要** | 學生上傳作業的規則。Actions 沒有這個選項，要另外執行 `firebase deploy --only storage`，或先替 workflow 加選項 |
| Firestore indexes | 不需要 | 唯一新索引 `prescriptions` 屬於 1.19.0 |
| Pages | 需要 | 隨 workflow 發布 |
| 服務帳號 signBlob | 需先確認 | 沒有這個權限，教師與學生都不能查看作業檔案 |

## 五、截圖（保存至 2026-12-29）
`課程平台-驗收證據/2026-12-22/release-1.20.0/`：`assignment/` 8 張、`attendance/` 21 張、`logs/` 原始輸出。全部是假資料。
抽點分組看 `attendance/` 的 `ui-groups-*`、`ui-groups-show-*`、`ui-pick-*`（各有 1280 與 390）。

## 六、併入上線後的 main（2026-12-22 晚）
| 項目 | 值 |
|---|---|
| `origin/main` | `3fc133e6`（PR #13 的合併提交，父提交 `bae04c95`、`163fee6d`），VERSION 1.19.0 |
| `163fee6d` 與 `origin/main` | 檔案內容無差異，tree 都是 `8dc6b9104e39d95ca5300f400611a45b3f56ee54` |
| 合併前 | `bf584b41`，tree `e91f6bcae5fe2aee083efa8e9416a1eb43e351d1` |
| 合併後 | `888d6fa47e494b436dfd84544668c33d223c4b7d`，tree `e91f6bcae5fe2aee083efa8e9416a1eb43e351d1`（相同） |

- 一般合併、無衝突；分支已包含 `origin/main`。版號 1.20.0，`version:check` 通過。
- tree 完全相同，所以沒有重跑 `npm run check` 與 `assignment:emulator`，沿用上面的自檢結果。`b0883bb2` 之後只多了這份報告。
- 另在 Mac 單獨跑點名專屬測試：前端 23/23、後端 23/23。
- 來源分支沒有更新：`feature/attendance-random-pick` 仍是 `1cd013fa`，`feature/assignment-upload` 仍是 `c9e7adb1`。
- 正式站 `version.json` 回傳 1.19.0。
- 本節之後的提交只改這份報告；Hydrogen 重播用的提交以主 repo 的交辦檔為準。

## 七、併入 1.19.1 與作業開關修正（2026-12-23）

### 併入
| 項目 | 值 |
|---|---|
| 併入前 | `4d9ff7cd`，tree `71a09dc1` |
| `origin/main` | `8a1f59f6`（1.19.1 上線後，tree 與 `dd877a67` 相同） |
| 合併提交 | `5df8d766`（merge commit，未 rebase） |
| 修正提交 | `0454aebf`；之後只多這份報告 |

衝突 13 個檔案：
| 檔案 | 處理 |
|---|---|
| `VERSION`、`shared/version.ts`、`public/version.json`、`apps-script/version.gs`、三組 `package.json`／`package-lock.json` 的版號、`README.md`、`DEVELOPMENT_LOG.md`、`handoff.md` 的版本行 | 兩邊只差版號，一律 1.20.0；`version:check` 通過 |
| `package.json` 的 scripts | 兩邊都保留：1.19.1 的 4 個 `quiz:*` 與 1.20.0 的 `assignment:emulator` |

`functions/src/index.ts`、`shared/model.ts`、`src/Student.tsx` 兩邊改在不同段落，自動合併後逐段核對，兩邊行為都在。其餘 1.19.1 的檔案與 `origin/main` 完全相同。兩邊原有的測試標題都沒有少。

### 修正：`features.assignments` 關閉時
- `shared/features.ts` 新增純函式 `withoutDisabledActivities(course, features)`：去掉 `chapters` 與舊格式 `units` 的作業活動，不改動傳入物件。
- 學生端與教師預覽：作業卡不顯示，不計必做、待辦、完成度與預設分頁。直接開網址顯示「老師目前沒有開放作業上傳」與返回按鈕。
- 關閉後沒有任何活動與題庫的單元，不放在學生首頁（否則會顯示成 0／0 已完成）。
- 後台新增或編輯作業活動時顯示提示，不阻擋建立。
- 教師看「學生端版本」的預覽，改用課程紀錄最上層的開關；原本用的是發布當時存下的舊值。

完成度各入口的 features 來源：
| 入口 | 來源 |
|---|---|
| 學生端 `src/Student.tsx` | `course.features`；`bootstrap`、`getClassroomCourse` 都由課程紀錄最上層帶入 |
| 教師預覽 | 草稿用剛保存的 `features`；學生端版本用課程清單的 `features`（最上層） |
| 每日統計、看板摘要 `statsAggregation.ts` | `published` 內可能是舊值，改由 `completionCourse(c)` 讀課程紀錄的 `c.features` |
| MCP `getCompletionSummary` | 同上 |
| 完成度看板、CSV、個人明細（`getCompletion`） | 後端回傳前以 `completionCourse(c)` 過濾；前端載入前的初始畫面用 `course.features` |
| 結算 `createSnapshot` | 建立當下以 `completionCourse(c)` 過濾並凍結；之後改開關不影響舊結算 |
| `shared/completionBoard.ts` | 沒有自行取得 features，由上面的呼叫端傳入過濾後的課程 |

- 每日快取的指紋改用過濾後的課程：有作業活動的課程切換開關後，舊快取自動失效；沒有作業活動的課程指紋不變，部署不會讓快取全部重算。
- 不套用過濾：`bootstrap` 教師端、`saveCourse`、`publishCourse`、`mergeChapter`、`patchCourseDraft`、`getPublished`。測試證明關閉時經過這些路徑，作業活動仍在。
- `getProgress` 沒有改；已送出的完成紀錄保留，開關打開後恢復計算。
- 依裁定不修：`attendanceGroupsSave` 交易外讀名冊、空組與重複組名。

### 自檢（Mac，Node 22.23.2，程式內容為 `0454aebf`）
| 項目 | 結果 |
|---|---|
| 後端測試 | 204／204 |
| 新測試 `tests/assignment-disabled.test.ts` | 5／5（前後端完成度比對、舊格式、資料不遺失、390 寬畫面） |
| `assignment:emulator` | 規則 23 項、並行送出 10 回 |
| `quiz:emulator`、`polling:emulator` | 通過 |
| `quiz:auto-open`、`:browser`、`quiz:import-auto-open`、`quiz:exam-only-home:browser` | 8／8、通過、3／3、通過 |
| `assignment-verify.mjs` | 10／10 |
| `attendance-ui-check.mjs` | `failures: []`、`pageErrors: []` |
| 單一指令 `npm run check` | **第一次失敗（exit 1）**；失敗項目重跑後通過，見下一段。最終提交還沒有一次單一指令全過 |

新增的測試檔沒有寫死 `/Users` 或 `/private/tmp`。測試替身 `reflection-memory.cjs` 補了 `create`。

### 第一次 `npm run check` 失敗與重跑（2026-12-23）
在 `fb6f5bcb` 執行，exit 1、4,366 秒：475 項中 453 過、17 失敗、5 取消。停在 `npm test`，後面的建置、後端測試、閱讀規範沒有跑到。

已證實：
- Mac 在 16:59:21 闔蓋睡眠（`pmset -g log`：Clamshell Sleep，使用電池），到 18:55:18 才真正醒來，中間只有數次約 45 秒的短暫喚醒。測試在 16:59 開始、18:11 結束，幾乎整段都在睡眠中。
- 三個「通過」的測試耗時 300、903、2,750 秒，與其中三段睡眠 299、904、2,750 秒相符。
- 11 項失敗是 `page.addStyleTag: Event`。`src/style.css` 第一行 `@import` Google Fonts，測試直接注入這份 CSS。只擋字型網址就能重現同一句錯誤；拿掉 `@import` 後，擋著也正常。

推測（與證據相符，沒有單獨重現）：
- 11 項發生當下，是睡眠造成網路中斷，所以字型載入失敗。
- 其餘 6 項失敗是等待畫面逾時（`answer-review`、`auto-update`、`update-banner-browser` 各 1 項，`material-urinary-events` 3 項），5 項取消是泌尿教材測試超過 30 分鐘上限；都是睡眠使計時中斷。

重跑（同一提交 `fb6f5bcb`，接電源、蓋子開著、`caffeinate -is`，沒有改程式，各跑 1 次）：
| 項目 | 結果 |
|---|---|
| 失敗與取消所在的 12 個測試檔 | exit 0，87／87，273 秒 |
| `npm run build` | exit 0，12 秒 |
| `npm --prefix functions test` | exit 0，204／204 |
| `npm run readability:check` | exit 0，17／17，4,864 畫面，0 問題，0 略過，1,072 秒 |

- **最終提交尚未有一次單一指令 `npm run check` 全過**；以上是分段結果，由 Hydrogen 的完整驗收負責補上。
- `caffeinate` 擋不住用電池時闔蓋的睡眠；跑完整檢查要接電源、蓋子開著。
- 測試依賴外網字型是既有情況，不是 1.20.0 造成，這次沒有改。
- 截圖 `shots/01`～`05` 已逐張看過，與裁定一致。
- 紀錄在 `logs/`：`npm-check.log`（第一次）、`failed-files-rerun.log`、`build-rerun.log`、`functions-test-rerun.log`、`readability-check-rerun.log`。

### 已知情況與未測
- 完成度看板仍會列出「只剩作業」的選看單元，因為沒有必做項目而顯示完成；不計入應完成數。沒有內容的單元原本就是這樣顯示，這次沒改。
- 學生已開著頁面時切換開關：課程有開課堂互動或授課功能才會自動更新，其他課程要重新整理（既有行為）。後端仍會擋下繳交。
- 未測：非 root Ubuntu、真實 Firebase、實機、真實 HEIC 照片、投影機。

截圖與紀錄（保存至 2026-12-30）：`課程平台-驗收證據/2026-12-23/release-1.20.0-remerge/`，`shots/` 為開關關閉的首頁、單元頁、直接網址、後台提示（390 寬）。
