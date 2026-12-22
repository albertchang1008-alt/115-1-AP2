# 1.20.0 整合報告：作業上傳（#94）＋隨機抽點與分組（#102）

## 給 Claude 的摘要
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
