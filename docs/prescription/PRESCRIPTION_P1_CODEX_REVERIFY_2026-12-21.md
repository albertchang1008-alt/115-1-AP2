# 給 Claude 的摘要
- #85 錯題處方籤 P1 複驗，2026-12-21。**三項必改通過，0 項待返修。#85 交教師實機驗收與決策。**
- 基準 `54768177`，Claude 程式 `103eb7d6`。索引 `83fa0997` 經 amend 為 `63528152`，20 個定義正規化後相同。完整驗證取分支 `98a7bd96`。
- 三項必改 PASS 3／3。重送 2 次保留 B，全對候選 0，201 份、101 場逐 ID 核對，20 人拆成 10＋10。
- Mac 完整 PASS，前端 441/441、後端 185/185、指定 Playwright 三檔 8/8、Vite 建置及 17 份教材 4,864 個畫面通過。
- Ubuntu 24.04 非 root 全套 13/13 步通過。小修後另測 Mac 32/32＋建置、Ubuntu 24/24。未驗 iPhone Safari。
- Codex 返修 `ad41c43d`，只改 `src/Prescription.tsx` 與 `tests/prescription-ui.test.ts`。補首頁分頁入口、本人輪次排序、載入重試與列印份數檢查。
- 抽查 1　`rx-emu.log` 的 REPLAY、ALLCORRECT、53 次累計。
- 抽查 2　`limits.log` 的同時戳跨頁與拆批、`index-diff.log` 的索引核對。
- 抽查 3　`edge-before.log`、`edge.log` 與 `index.html` 的 390 寬兩字級樣張。
- 抽查 4　`mac.log` 和 Ubuntu `summary.txt` 的測試範圍與結果。

## 版本與驗證方式

以主工作區 `CODEX_TASK_prescription-p1-reverify_2026-12-21.md`、本工作樹 `PRESCRIPTION_P1_CLAUDE_FIX_2026-12-21.md` 和上一輪 `PRESCRIPTION_P1_CODEX_REVIEW_2026-12-21.md` 為準。四項偏離沿用 Claude 裁定。Git 命令指向 Mac 的 GIT_DIR、GIT_WORK_TREE，npm 前移除，保留 VM 的 .git 指標。只用測試課與合成資料，未讀真實學生資料、改題庫或 reviewed、開正式課開關、改版號、推送、合併或部署。

`git diff 103eb7d6..98a7bd96 -- src shared functions tests` 無差異。`83fa0997` 和 `63528152` 都以 `103eb7d6` 為父提交。兩版 firestore.indexes.json 的索引陣列排序後整份 JSON 相等。分支最終只新增 `prescriptions(uid ASC, openedAt DESC)`，另沿用 `platformQuizzes(classId ASC, releasedAt DESC)`，兩查詢都明列文件 ID 降序作同時戳排序。這是檔案與查詢核對，模擬器不證明雲端索引已建立。若日後核准部署，應先確認索引就緒。

## 三項必改複驗

### 1　重送與累計次數　PASS

- `functions/src/prescription.ts` 的 prescriptionSubmit 在同一交易讀本人文件、驗 uid、比對 lastRequestId 與 submitIds，重送回現存 handout、cause、submissions、submitCount，沒有覆寫。新請求才更新內容並加 1。舊文件未存累計時以已有時間筆數起算。
- 在 demo-rx-review 重播 `rx-emu.cjs`。同時送兩次 A 只有一筆新繳交。交 B 再延遲重送 A，`REPLAY 2 20000`，逐字比對回應與文件皆為 B，因果 200 字也保留。同 ID 改文仍不能覆蓋。續交至 53 次，學生、教師和文件都顯示 53，最近時間與代碼各 50 筆，重送窗口最早仍保留的一筆也回第 53 版。
- **裁定的界線**　只保證最近 50 個請求代碼。超出窗口或舊資料沒有留存的歷史 ID 無法回溯去重。contentSig 只用於判斷草稿是否沿用請求代碼，身分由後端判斷。送出前寫 pending，失聯後重整，Chrome 複驗相同草稿重用 ID；成功後清稿、顯示伺服器 B 版與「這份內容先前已送達，畫面已更新為目前保存的版本。」再編輯 C 會換 ID。

### 2　候選、已開立清單與全對　PASS

- 原 `limits.cjs` 只有第 101 場有本人作答。維持此案例，另新增每場都有資格的反例。每次指定 kind、limit 20，取回該種的 next 游標，直到 null，逐頁檢查上限與順序、逐 ID 比對預期全集。已開立 201 份共 11 頁，最新時間 401 在首位。候選 101 場共 6 頁，稀疏案例只得第 101 場且 5 個過濾後空頁能繼續走完。
- 再讓 201 份同開立時間，101 場同公布時間且都錯一題。結果為 201／201、101／101，均無重複。將最新場的處方放在已開立末頁，重新查候選回 100 份，這一場已排除。後端依原始小考頁末筆推進，按本人鍵批讀 session 與既有文件，不依賴已載入的 opened 頁。
- `wrongOf` 以本人輪次核對摘要，分數能換算成範圍內的整數答對題數才採用，否則用凍結卷按 session.order 判錯。無摘要全對 `ALLCORRECT_CANDIDATES_WITHOUT_SUMMARY 0`，無摘要答錯則有 1。另測摘要輪次不同、不可整除、負分、合理分數、滿分均符合預期。缺卷時不列。補考再結算可能改變翻頁期間的場次順序，沿用 Claude 已說明的限制，重整可重取。
- 首頁仍只比較兩種第一頁，未增加額外掃描。當頁沒有未完成項目而仍有下一頁時，返修後會保留清單入口並引導查看較早場次。清單兩段分別實點「載入更多」，正確傳 kind 和各自游標，2＋20 筆擴增至 3＋22 筆，刻意跨頁重複的場次只出現一次。

### 3　超過 8 MB 自動縮批　PASS

- 後端計入完整 `{ prescriptions, missing }` 的 UTF-8 bytes，只有超出上限才回 resource-exhausted 與 RX_BATCH_TOO_LARGE。前端 `shared/prescription.ts` 的 fetchInBatches 只對該標記拆分，失敗父批不會先併入，左右依序各走一次。其他錯誤停止，單份仍過大則指名學號。
- 以上輪相同大型合成資料每份 60 題、講義 20,000 字，將實際 callable handler 接入共用的 fetchInBatches。20 人超過 8 MB 後自動拆成 10 人與 10 人，回應分別 4,667,393 與 4,667,402 bytes，共 3 次呼叫。逐一核對全部 20 個學號、順序與講義長度，無缺漏、無重複、未截斷。
- 另有回歸案例覆蓋 144 人 8 次、剛好上限與超過 1 byte、單人過大。Chrome 假 API 驗證缺件與單人過大都指明 T001 且不印，2 人過大拆 1＋1 後只觸發一次列印。多夾一份重複文件的防護另見下表。此輪驗觸發與內容數，未操作實體印表機。

## 程式審查與自修

- **教師表**　rosterRows 只以開場名冊產生列和分母。1 人名冊加 1 個場外 session，仍為 1 人、應交 0。另在 5 人名冊加入 EXTRA，TeacherList 回 orphanSessions 僅含 EXTRA 且名冊仍 5。教師畫面提醒場外作答不計入分母。單組超過 8 題也只從保留題取名。
- **共用測試工具**　`functions/tests/helpers/zuvio-memory.cjs` 加入範圍比較、複合排序、文件 ID 和 startAfter。直接使用者只有處方 8 項和試務中心 5 項，獨立執行 13/13 PASS。另以同一批合成資料比對 54768177 舊工具與新工具的 ==、in、單欄升降序及 limit，結果相同。相等時改回 0 讓次排序生效。非字串欄位一概當作文件 ID，未模擬任意 FieldPath 或缺排序欄位的全部行為，故跨頁仍以實際 Firestore emulator 複驗。
- **小修範圍**　沿用 Claude 的首頁讀量、兩種游標與 50 筆保存政策。沒有變更後端介面、資料格式、權限或儲存策略。

| Chrome 反例 | 原結果 | 修正與複驗 |
|---|---|---|
| 第一頁全被過濾但有後頁 | 首頁不顯示入口 | 保留「我的處方籤」，空頁說明可繼續載入 |
| 首頁已開立第一頁皆已交，仍有後頁 | 誤報都已完成 | 改提示可看較早場次 |
| 舊場補考剛結算，本人參加的是較早輪次 | 取陣列首筆，顯示舊場 | 依第一頁本人輪次的公布時間與未完成處方比較 |
| 下一頁暫時失敗後成功 | 舊錯誤仍顯示 | 重試清錯，成功後 alert 為 0 |
| 模擬批次回齊所有人卻額外多一份重複文件 | 只核對集合仍會列印 | 增查陣列筆數，阻擋列印。正常後端分批未見此異常 |

## 跨平台測試與證據

**Mac 完整檢查**　以 98a7bd96 的現有 Mac 依賴執行 `npm run check`（Node 22.23.2、系統 Chrome 159，mac.done 為 0）。前端 441/441、functions 185/185，均無失敗、跳過或取消。版本、TypeScript 和 Vite 建置通過。教材 17/17 全量，4,864 個畫面，靜態與動態問題及錯誤全為 0。特別核對 `tests/platform-quiz-routes.test.ts` 1/1（204）、`tests/platform-quiz-workflow-ui.test.ts` 1/1（205）、`tests/zuvio-mood-ui.test.ts` 6/6（402–407）。

**Ubuntu 完整重播**　依 `docs/UBUNTU_REPLAY.md`，用 Colima 與 Docker 在背景執行 `ubuntu-replay.sh 98a7bd96`，ubuntu.done 為 0。[原始摘要](../../../../../課程平台-驗收證據/2026-12-21/ubuntu-replay-98a7bd96-1104/summary.txt) 存於同日證據夾的 `ubuntu-replay-98a7bd96-1104/`。Ubuntu 24.04.5 x86_64、runner UID 1001、Node 22.23.5、Chrome 158。容器建置與系統相依安裝由管理者執行，專案指令由 runner 執行。tree `ce916b6e6ebe3ba09630989b9c69b4bd7a4c6ead` 與指定提交完全相符。00–12 共 13 步全部 PASS，含雙端 npm ci、系統 Chrome、`READABILITY_ALL=1 npm run check`（前端 441/441、後端 185/185、指定三檔 8/8）、第二次可讀性、版本、Zuvio e2e、小考 emulator、瀏覽器與乾淨工作樹。兩次可讀性各跑 17 份、4,864 個畫面，均 0 問題，07 雖名為 hit，實際跳過 0 份。驗證結束後已關閉本輪啟動的 Colima。

**小修後針對性複驗**　完整重播固定在 Claude 的 98a7bd96。為避免干擾執行中的檢查，先在隔離副本套用前端小修並擷取樣張，套回工作樹後逐檔比對 src、shared 一致。ad41c43d 在 Mac 跑處方純函式、新增的處方 Playwright、上述三檔，32/32 PASS，`npm run build` 含 Vite 通過（target.log）。另取此提交前端與處方測試，獨立 Linux amd64 容器以 UID 1001 執行 npm ci 與 `node --import tsx --test tests/prescription-ui.test.ts tests/prescription.test.ts`，24/24 PASS（ubuntu-ui.log）。兩份完成檔皆為 0。小修不涉及後端或資料庫，不重跑無關的全套測試。

證據放主工作區上層 `課程平台-驗收證據/2026-12-21/prescription-p1-codex/reverify/`。[教師樣張索引](../../../../../課程平台-驗收證據/2026-12-21/prescription-p1-codex/reverify/index.html) 連回上輪列印樣張。**截圖保存至 2026-12-28**。

- `list-390-1.png`、`list-390-1.3.png`、`replay-390-1.png`、`replay-390-1.3.png` 均為 390×844 視窗全頁擷取。兩個清單各有載入更多。Mac Chrome 159 的 230 個可見元素自動量測，頁寬 390，文字最低 18／23.4 px，點擊高度至少 44 px，0 項失敗。依規則不逐張目視。見 geometry.json、ui.log、images.log。
- `replay/` 由上一輪腳本複製調整，原證據不覆寫。前端使用實際元件與假 API，模擬失聯及另一端更新；後端用測試 access、實際處方 handler 與 Firestore emulator，未接正式服務。於 worktree 設 E 為本次證據目錄、V 為 E 下的 replay、CHROME_PATH 指系統 Chrome，functions 編譯後分別以 `firebase emulators:exec --only firestore --project demo-rx-review` 執行 rx-emu.cjs 及 limits.cjs。兩者 exit 0。rx-emu.log 內的 test unavailable 是刻意模擬題庫暫時不可用。
- `grep -nE '/private/tmp|/Users/|/var/folders/|/home/|/tmp/'` 檢查新增與異動的測試、共用測試工具及本次重播腳本，0 命中。原始證據不入庫。手機實機、正式索引和試點開關未操作。

## 給教師的待辦

1. iPhone Safari 實機驗收。以測試帳號確認兩段清單及載入更多、複製提示詞、貼回講義、重送後顯示的版本，以及列印存 PDF 的中文與換頁。
2. 決定是否合併與部署，包含處方索引、規則、functions 與前端。
3. 核准並部署後，僅在 test 課開啟開關試點。正式課維持關閉。
