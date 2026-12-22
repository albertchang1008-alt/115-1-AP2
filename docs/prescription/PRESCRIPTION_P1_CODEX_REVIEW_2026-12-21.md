# 給 Claude 的摘要
- #85 錯題處方籤 P1 實作審查（2026-12-21）｜**暫不放行，3 項必改**。基準 bae04c95 → Claude cd82402f → Codex 小修 b2c9162a，僅本機 feature/prescription。
- **PASS**　Mac 完整 npm run check 前端 438/438、後端 180/180、教材 17/17；指定 Playwright 三檔 8/8、小考 emulator 三階段、可見性 864/864、取組 18/18、附錄 B 175 筆 0 差異。
- **FAIL**　舊請求可覆蓋新講義、候選漏場或誤列全對、大批次無法自動拆分。均以假資料重現，涉及儲存或傳輸設計，留給 Claude 裁定。
- 返修檔案 `functions/src/prescription.ts`、`shared/prescription.ts`、`tests/prescription.test.ts`、`src/Prescription.tsx`、`src/Student.tsx`、`src/service.ts`、`src/prescription.css`。
- 四處偏離依序為有條件接受、不接受、部分接受（已修登出與換帳號）、可接受。交辦範圍為 Mac，實機 iPhone Safari 和非 root Ubuntu 待驗。
- 抽查 1　`functions/src/prescription.ts:268` 及 rx-final.log 的 REPLAY 3 2。
- 抽查 2　同檔 187–212 及 limits.log，傳 20 回 200，漏第 101 場與第 201 份。
- 抽查 3　同檔 324、`src/Prescription.tsx:326` 及 limits.log，20 份過大、10 份可回。
- 抽查 4　同檔 388 與 `src/service.ts:60`，換帳號重掛及登出清稿。
- 抽查 5　證據夾 index.html、print-preview.png、class.pdf，390 預設／特大與分頁。截圖保存至 2026-12-28。

## 審查範圍

以 `origin/main` 1.18.0（`bae04c95`）為基準，逐檔審 `git diff bae04c95..feature/prescription` 至 Claude 的 `cd82402f`，共 23 檔。下文行號指 Codex 返修版。對照主工作區規格 v3、上一輪附錄 B、交辦及本 worktree 實作報告。只有測試課程、合成資料、前一輪去識別追溯字串與本機 demo 模擬器。未讀真實學生資料、未改規格或版號、未開課程開關、未推送、合併或部署。

## 必改

### 1. 舊請求可以覆蓋最新繳交（實測 FAIL）

`functions/src/prescription.ts:252–273` 只比對 lastRequestId。兩個同 ID 並發只計一次，但先交 A（2 字）、再交 B（20,000 字）、延遲重送 A，模擬器在原版及返修版都記成 **3 次、留下 2 字**（`rx-baseline.log`、`rx-final.log` 的 `REPLAY 3 2`）。規格 §6 預期 2 次且保留 B。另在前端，重整會遺失記憶體中的 pendingId。

**建議改法＋理由**　由 Claude 決定去重紀錄的保存期。建議以處方與 requestId 為鍵，與講義覆寫同交易登記收據，重送只回目前結果，不改內容。過時回應須讓前端重取最新講義，避免把 A 當作現值。草稿一併保存待確認的 ID，同內容失聯重試沿用，編輯後換 ID。§2.6 的 50 筆是時間列表上限，不能自行視為去重期限。補 A/A、A/B/A、重整後重試及同 ID 改內容四例。這涉及資料保存與 API 契約，本輪對此項只修前端編輯後沿用舊 ID 的問題。

### 2. 候選清單漏場、全對者也可能收到未完成卡（實測及靜態 FAIL）

`functions/src/prescription.ts:187–212` 對開立文件先限 200、班級小考先限 100，再於記憶體排序、篩選。沒有游標，查詢未指定時間順序，模擬器造 201 份（時間 201～401）並傳 limit 20，實回 200 份，最大時間只到 400，最新一份消失。另備 101 場，唯一有本人 session 且成績 1/2 的最新一場未列候選（limits.log）。已開立集合不全也會誤判未開立。測試不提供試務摘要時，全對者 List 仍有 1 張候選，Open 卻正確回全對且不建檔。首頁會反覆要求完成不存在的作業。

**建議改法＋理由**　依 §1.2、§6 分別建立有穩定次序的查詢與索引，用時間與文件 ID 作游標，limit 上限 20。先篩已結算，補考中仍看本人輪次。每頁按固定鍵核對已開立，不靠另一頁的集合。摘要缺漏或不合理時用該場已公布成績或凍結卷核對本人對錯。前端串接下一頁，首頁比較兩種來源最新可用項。將本輪案例納入回歸並補同時戳及空頁。讀量與索引交 Claude 裁定。

### 3. 大班列印碰到 8 MB 就中止（實測 FAIL）

`functions/src/prescription.ts:307–326` 僅量 found 陣列，過大直接丟 invalid-argument。`src/Prescription.tsx:326–342` 固定每批 20 人，教師無法自行減少批量。用模擬器直接放入合成的大型快照（每份 60 題、講義 20,000 字），20 人批次回 invalid-argument，手動改 10 人可回 4,667,233 bytes（limits.log）。這是傳輸邊界測試，未經出題流程，不能推論真實班級的發生率。

**建議改法＋理由**　計算含 missing 的完整回應 UTF-8 bytes，給明確可判別的「過大」錯誤。只拆失敗批次，二分至單人，單人仍過大或缺件時指明學號並停止。齊件才按學號列印，避免漏人、重印、無限重試或截斷講義。補 144 人、剛好上限、超界與單人超界案例。

## 建議

- **輸入契約**　§6 要求欄位白名單。ids 與各 handler 目前檢查必要欄位，但多餘的 uid、班級、版本等會被忽略。建議逐支拒絕額外欄位並測試，方便抓出客戶端誤傳。現有授權來自伺服器，傳額外 uid 不能改變身分。共用 warm 只回健康訊號。
- **教師表分母**　`rosterRows:342` 取名冊與 sessions 聯集。合成名冊僅 A、另有場外 B 的 session，實測 roster 變成 2，due 變成 1（limits.log）。建議以開場名冊為分母，孤立紀錄另報異常。若確有合法追加，先寫清楚哪份名冊是準據。缺卷時本輪已防止誤算全對。
- **組名與資料邊界**　規則 4 與規格相符。規則 1 的 primary 是子字串，規則 3 只要求「建議建卡」。若要排除非卡片註記，請先定義允許的標記與切分符，加入含底線、單字內含 primary 等反例，避免誤合併。
- **繳交次數**　教師和學生皆顯示 submissions.length。若「次數」意指累計，第 51 次會停在 50，宜在去重交易中分開維護累計與最近 50 筆時間，或明示只計最近 50 次。

## 可不改

- **小考原行為 PASS**　`shared/platformQuiz.ts:36–53` 與 `functions/src/platformQuiz.ts:212–219` 使用持久化 session.state 判斷，畫面推算的 visibleState 只管畫面。仍取逐輪時間，無值才回退場次時間。submitted 未填快篩不受逾時豁免，expired 在公布後 30 分鐘邊界用嚴格小於。只有需要時設 moodRequired，只有 visible 且有 paper 才給結果。quizMood 不因缺 paper 失效。原公式對照 2 輪 × 3 狀態 × 2 必填 × 2 開關 × 2 已填 × 3 公布輪次 × 3 時間邊界 × 2 時間來源，864/864 一致。
- **權限 PASS（含返修）**　`functions/src/index.ts:176–205,1639,1675` 的 classroomAccess 先驗身分、課程及名冊，教師查 teacherIds，授權班級為草稿與已發布班級聯集。七支經 `prescription.ts:78–85` 共用雙開關和角色檢查。學生 Open／Get／Copied／Submit 依本人固定鍵及 uid，List 依 uid，已建者轉班仍可用，未建者守目前班級。studentView 白名單移除 key、missing、trace、version、uid。教師單筆、表及批次均限本課本場班級。規則 `firestore.rules:110` 明拒前端讀寫。測試細節見下。
- **Open PASS**　先查固定鍵，已存在回原快照。初次才查班、session、可見性及 paper。按本人 order 判錯，空白算錯，依選項 ID 找文字。全對不讀題庫、不建檔。有錯才由 bankReader 每個錯題次單元與版本讀 1 份 manifest 加各 chunk，無 grading，參考題直接用凍結卷解析。舊 manifest 可缺 courseId，但路徑仍含 courseId，若有填則必須符合。缺題或不符走缺資料，讀取拋錯回 unavailable 且不建檔。交易內重讀固定文件並 create，八路並發只一份、回應一致。交易外的題庫讀取可能重複，保證的是單一結果。初次可見性也取交易前的狀態，若要求嚴格以提交瞬間為準，需另定並發規則。
- **traceKey、取組 PASS**　規則 4 為 `/^(?:reviewed[^｜]*｜)?([a-z0-9][a-z0-9-]*)(?=[；#（、(])/i`，前三條優先。重播前次附錄 B 的 175 筆非空文字，163 取鍵、12 留 null，與規格正則比對 0 差異。這是相容性重播，未重讀原題庫。取組 18/18，手機另跑 1 題、3 題分散、[5,4,3]、單組 12 題，聚焦／清單依序 1/0、1/2、8/4、8/4。重排試卷時兩位假學生的聚焦首題隨各自 order 改變。
- **fitPlan、文字呈現 PASS（含返修）**　先移除參考，再從尾端移整組，至少留一組，重建清單與單點卡型別，之後裁 chain、解析，仍超長標 tooLong，不裁正解。超長不提供主提示詞複製，仍可貼回與繳交。手動補充與畫圖提示詞處理控制字元、雙向覆寫、段標及逐行引用。以假標記、script、公式字串測試，DOM 不產生腳本、連結或圖片。處方及入口相關 TSX 搜尋 dangerouslySetInnerHTML 為 0。文字隔離不能保證外部模型一定遵循指示。
- **入口與列印 PASS（一般批次）**　QuizStudentCard 等待期不給連結，公布後在分數與逐題檢討間顯示，全對、開關關閉或教師預覽不開立。首頁比較 openedAt 與 releasedAt。試務中心假場次僅平台小考有處方連結。教師表用八種狀態，9 人、應交 5、已交 2、40%。缺件未觸發列印，齊件才印。PDF 結果見證據。

## Claude 實作報告的四處偏離

| 項目 | 判定 | 建議改法＋理由 |
|---|---|---|
| 1　讀全場 sessions 與凍結卷 | 有條件接受 | 教師低頻可先重算，免除分數反推及補考狀態不一致。Q、monitor、paper 加 N 份 session 及 P 份處方，144+144 時約 291 次，不含驗權及空查詢最低讀取。高於規格估算，先記錄頻率，分母另見建議。 |
| 2　List 不分頁、摘要缺格仍列候選 | 不接受 | 已證實全對誤列，也可能漏掉最新場，見必改 2。 |
| 3　草稿鍵省略學號、登出未清 | 部分接受 | 課程＋場次＋uid 足以區隔不同帳號。若同 uid 會重綁不同學號，應依 §3 加入學號或伺服器提供的不透明識別值。登出未清不可接受，本輪已補登出清除及換身分重掛。 |
| 4　取第一個非空的④ | 可接受 | 比直接顯示序號有資訊，仍限 30 碼點。超過 8 題的組在分割前命名，若首個有值來自清單而非聚焦題，建議只在保留的題中取名，避免摘要提到未進提示詞的內容。 |

## 本輪小修與回歸

| 檔案 | 原問題與處理 | 檢查 |
|---|---|---|
| `functions/src/prescription.ts` | 初次開立核對 session 學號與班級。教師單筆、名單、批次補文件與班／場／學號一致性，缺卷或題數不合拒算。Copied 讀寫放同一交易，避免在 Submit 後寫回 copied。 | 人工構造文件班級不符，原 Get 讀到，修後拒絕。Copied 與 Submit 並發最後仍是 submitted。這是資料異常測試，未發現正常流程可跨班建立文件。 |
| `shared/prescription.ts`、`tests/prescription.test.ts` | 補充 200 碼點若含 198 個換行，每行多兩字引用前綴，原預算 12,000 實達 12,396。最壞值改計多行，清單解析也標記選項代號。預覽表格保留各列原寬，不讓一個超寬列造成大量補空格。 | 新增兩項測試。多行剛好 12,000 可複製，12,001 標超長且仍留焦點。另驗清單標記及不齊欄位。 |
| `src/Prescription.tsx`、`src/Student.tsx`、`src/service.ts` | 原版無卸載切 uid 會把舊草稿寫入新鍵。依 uid、課、場重掛，首頁依 uid、課重掛。明確登出及切帳號清除本人草稿，儲存受阻回報失敗。重試沿用 ID，改文換 ID，送出中鎖講義與因果。修首頁新舊排序、清單數量、超長出口、列印聚焦摘要及全班只有一人仍出封面。 | Chrome 換帳號舊文字由可見變空白，重整草稿仍在，原文重試同 ID、改文換 ID，改後重繳成功。另以假 Auth 和儲存空間測 logout／switchAccount，保留別人草稿與原有待同步資料。 |
| `src/prescription.css`、`src/Prescription.tsx` | 修正原本 12–15.3 px 的表格、標籤、入口等與低於 44 px 的連結／預覽，恢復字級選擇器，教師表改為容器內捲動。 | 教師頁總寬從 500／552 回到 390，表格內容寬 720／884，另附右側樣張。學生字級與點擊高度見下。 |

## 驗證指令及證據

證據在主工作區上層 `../課程平台-驗收證據/2026-12-21/prescription-p1-codex/`。**截圖保存至 2026-12-28**。優先開啟 [教師樣張索引](../../../../../課程平台-驗收證據/2026-12-21/prescription-p1-codex/index.html)。證據與重播腳本都留在 repo 外。

- **環境**　Mac、Node 22.23.2、系統 Chrome 159.0.8154.110。Claude VM 留下的 worktree 指標指向 VM。只對 Git 命令明定本機 GIT_DIR、GIT_WORK_TREE，不改共享指標。執行 npm 前要 unset 兩者。
- **安裝及初跑**　`npm ci`、`npm ci --prefix functions` exit 0（install.log）。初跑 `npm run check` 435/436，唯一失敗為 tests/readability-cache.test.ts 的暫存 Git 指紋測試，繼承了上述外部 Git 路徑。取 bae04c95 原測試與依賴腳本在隔離環境跑該例 1/1（base-test.log）。移除變數後處方及指紋測試合計 31/31（target.log）。非基準缺陷，不增列 KNOWN。未修改指紋測試。
- **完整重跑**　取消 Git 變數後執行 `npm run check`，返修版 exit 0（check-final.log）。前端 438/438、Vite 建置 PASS、後端 180/180，兩套均 0 fail、0 skip。教材 17/17 全量重測，4,864 個畫面，跳過、動態問題、靜態問題、錯誤均 0。指定的 `tests/platform-quiz-routes.test.ts` 1/1（204）、`tests/platform-quiz-workflow-ui.test.ts` 1/1（205）、`tests/zuvio-mood-ui.test.ts` 6/6（399–404）兩輪均通過，括號為最終測試編號。
- **小考模擬器**　`npm run quiz:emulator` 在 demo-platform-quiz 跑 scripts/platform-quiz-emulator.mjs，三階段 PASS，含並發控制、時間、快篩、補考、三班、刪除競態、封存與規則（quiz-emu.log）。
- **處方模擬器**　`firebase emulators:exec --only firestore --project demo-rx-review` 分別執行 replay/rx-emu.cjs 與 replay/access.cjs。首次測試腳本把 uid 傳入 mockUserToken，修掉重複欄位後成功。前者用假 access 搭配實際 handlers、Firestore 與 rules，學生教師直讀寫均拒絕。驗快篩未填拒絕、填後開立、刪回應仍讀、補考未公布拒絕、八路 Open、他人 uid、單人提交上下界、轉班續交、21 人拒絕、暫時性題庫錯誤不建檔及兩個開關各七支。錯誤紀錄的 test unavailable 是刻意注入。腳本 exit 0 不含兩個觀察值的判定，REPLAY 和 ALLCORRECT 仍是必改。後者直接呼叫編譯後 index 的 .run，用假 claims 和本機資料驗實際 access。未登入、非本課教師、本課教師查未授權班級的 Get／TeacherList／TeacherBatchGet、學生跨班與冒教師均拒絕。假時鐘 +61 秒雙開關各自拒絕，+301 秒停用名冊拒絕（access.log）。另以 replay/limits.cjs 驗清單、分母與批次大小，觀察值在 limits.log。未連正式 Firebase。
- **瀏覽器自動檢查**　replay/ui.cjs 用實際 React 元件、合成資料及假 API，阻擋對外請求，剪貼簿以記憶體替身驗字串。390×844 × 兩字級共 16 組頁寬皆 390，學生區共 496 個可見元素檢查 0 不合格。正文與按鈕最小 18／23.4 px，題幹門檻 19／24.7，標題 21／27.3，最小點擊高 44 px。教師表僅量頁寬和內捲，不以學生字級評分。見 before-geometry.json、final-geometry.json、ui.log。站台原可讀性檢查未涵蓋處方全部元件，這些是另測結果。
- **手機樣張**　`{quiz,student,pasted,submitted,teacher}-390-{1,1.3}.png` 共 10 張，另有 teacher-right 兩張及 teacher-1280.png。所有學號、姓名、講義和作答均為虛構。
- **列印**　replay/preview.cjs 以獨立臨時設定檔按學生頁「列印／存成 PDF」，擷取 Mac Chrome 真正的 chrome://print/ 預覽 `print-preview.png`（2000×1320），未送印。另用 Chrome 列印樣式輸出 student.pdf 1 頁、class.pdf 6 頁。replay/index.py 核對中文文字、封面、第 2 與第 3 頁各自起頁、80 行長講義和末行皆在，無尾端空白頁（evidence.txt）。未逐張目視。
- **可攜性**　對兩個處方測試檔及外部重播檔執行 `grep -nE '/private/tmp|/Users/|/var/folders/|/home/|/tmp/'`，命中 0。重播由 worktree 執行，設定 E 為證據夾、V 為其 replay 子夾、CHROME_PATH 為本機 Chrome，verify.cjs 另需主工作區上一輪報告。此輪依交辦驗 Mac，未驗實機 iPhone Safari、非 root Ubuntu 或真實 Google 登入。正式驗收仍需補做，亦未以正式班級測量讀量。
