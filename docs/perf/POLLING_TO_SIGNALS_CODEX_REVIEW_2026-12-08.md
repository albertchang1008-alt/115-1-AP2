# 給 Claude 的摘要

- #79，2026-12-08 審查 1.17.9。指定 worktree 正常，HEAD `822a6e88`，基底 `314f638d`。修正在 feature worktree 待複審。
- 改動 `src/App.tsx`、`tests/polling-to-signals.test.ts`。AP2 只開 Zuvio／點名時，課程信號與回焦都不叫 `getClassroomCourse`。
- **審查 FAIL，暫緩部署。** 情緒快篩自然到期仍遮住前景頁，延遲回應也會在關閉信號後重開。另有舊名冊相容、草稿功能比較與課程信號併發問題。
- 35 人 × 90 分鐘的試算約 **82,425 → 15,750 讀**，兩版皆含平台小考，1.17.9 含 mood 信號與規則讀取。點名是剩餘主要輪詢。
- `npm run check` PASS（前端 390／390，Functions 165／165，建置與 17 份可讀性通過）。Emulator PASS，30 人四項最大延遲 99–306 ms。Playwright 的 AP2 入口回歸 PASS。
- 未連正式環境、未跑 Ubuntu 非 root。教師監看原有瀏覽器合約要求背景零監聽，待裁定是否採 10 秒寬限。
- 請抽查 ① `src/App.tsx:2241–2286` 快篩到期與請求競態 ② `firestore.rules:55–80` 舊名冊 ③ `functions/src/index.ts:249–271` 草稿不誤觸發 ④ `src/App.tsx:267–289` 課程版本競態 ⑤ 下列 AP2 讀取模型。

## Hydrogen 五項抽查

| 項目 | 判定與依據 |
| --- | --- |
| 規則 `firestore.rules:49–81` | V2 **PASS**。課程教師或已驗證 Google 帳號、啟用且在已發布班級的 V2 名冊學生可讀三種指定文件。缺信號仍檢查名冊，拒絕 list／write。**相容性 FAIL**。Callable 與 bootstrap 仍支援舊 `roster/{email}`（`functions/src/index.ts:186–226`），新規則只認 `rosterVersion == 2`。舊名冊學生的監聽會被拒絕，`src/liveSignals.ts:28–37` 與三個使用端沒有處理終止錯誤。本機 Emulator 用合成 V1 名冊重現 callable 成功、信號被拒絕。修正後應同時驗證有效及無效 V1 名冊。 |
| 後端交易與資料 | **PASS**。`functions/src/liveSignals.ts:8–44` 以交易已讀快照遞增版本。快篩開、關、封存、刪除，正式前後測準備與控制，及課程發布／可見性／公告的信號讀取均在首筆寫入之前（`functions/src/zuvioExams.ts:270–287,617–675,755–767`、`functions/src/assessments.ts:190–226,238–299`、`functions/src/index.ts:241–272,295–305,329–341,350–386`）。信號欄位為版本、時間、狀態、場次／測驗代碼與班級代碼，沒有學生名單、答案或成績。名冊匯入／封存先提交本體再另起信號交易（`index.ts:430–437,462–465`），信號寫入失敗可留下已更新本體與舊版本。 |
| 草稿儲存 | **部分 FAIL**。`functions/src/index.ts:270` 確實排除尚未發布的課程。已發布課程的草稿儲存用 `JSON.stringify` 比 Firestore map 和前端固定排列的物件（`index.ts:249–255`）。本機 Emulator 以鍵值相同但鍵序不同的既有文件，以及省略預設旗標的既有文件，都重現草稿誤發信號。記憶體測試保留插入順序（`functions/tests/live-signals.test.cjs:179–202`）。應以正規化後的鍵值比較，並測試 Firestore 回傳順序與既有省略預設欄位的資料。[Firestore Map 鍵順序](https://firebase.google.com/docs/firestore/manage-data/data-types) |
| 學生／教師前端 | 原本 5／15 秒課程、快篩、正式測驗輪詢已移除，教師快篩可見才以 2.5／8 秒輪詢（`src/ClassroomInteraction.tsx:1170–1208`）。**快篩 FAIL**。信號只在 callback 比對到期，已打開的對話框要等切回前景或教師另送關閉信號才消失。延遲回應只檢查 effect 是否還掛載，收到關閉信號後仍可把舊對話框打開（`src/App.tsx:2241–2286`）。本機 Chrome 以合成信號重現兩種情況，輸出在本機暫存 `ap2-polling-signals-2026-12-08-mood-review.log`。**課程刷新 FAIL**。快照先記下新版本才叫 `refresh`，前一個請求未完成時直接略過，之後同版本不再觸發（`src/App.tsx:267–289`）。本機 Chrome 以未完成的 v2 請求重現 v3 遺失，輸出在本機暫存 `ap2-polling-signals-2026-12-08-course-review.log`。保留待補抓版本，或用序號確保最後一個更新一定採用。 |
| Emulator 腳本與證據 | **PASS，限腳本實測範圍**。`scripts/polling-to-signals-emulator.mjs:164–180` 查無文件時的存取限制，182–250 為 30 個 SDK 用戶的三類監聽，273–331 驗證開／關、課程更新、前後測開放與舊 callable。原 JSON 為 167／68／100／130 ms，本次為 269／99／120／306 ms。333–368 的改前次數依公式推算，改後定期次數為常數，腳本沒有掛載完整 UI 或經過 30 分鐘。採全功能旗標，未計點名與規則計費。 |
| 後端與前端測試 | 後端三項涵蓋快篩四種操作、正式測驗準備／開關、課程版本與草稿。現有前端三項測試驗證快篩篩班、正式測驗信號更新，以及教師快篩背景暫停。`tests/polling-to-signals.test.ts` 新增 App 掛載，驗證 AP2 不掛課程監聽，教學控制台仍能用信號與回焦更新，重畫不會重訂閱。原評量測試名稱含「背景暫停」，內容沒有切換 `document.hidden`；原快篩測試等前次請求完成才關閉。 |

## a. AP2 學生端的定時網路呼叫

| 呼叫 | 間隔 | 背景行為 | 每次讀取及依據 |
| --- | --- | --- | --- |
| `attendanceCurrent` | 15 秒，掛載與回可見時也立即取 | 暫停 | 無點名 1 份狀態。班上有正式點名 4 份（狀態、節次、個人紀錄、錯碼次數）。練習點名 3 份。其他班開啟 2 份。過期結算可再讀交易與名冊。每次課程／名冊快取未命中各加 1。 `src/Attendance.tsx:440–477`、`functions/src/attendance.ts:314–323,919–946`、`functions/src/index.ts:173–202,1598–1599`。 |
| `saveLearningEvents`（有互動教材待送事件） | 60 秒檢查佇列，滿批或重要事件可即送 | 隱藏時先送，後續計時器可運作 | 每批通常 1 份診斷文件，課程與名冊快取未中各加 1；有舊事件／早期批次時可能另查。空佇列 0。 `src/EventBatcher.ts:70–80,123–145`、`src/LearningBridge.ts:17–20`、`functions/src/index.ts:1536–1554`、`functions/src/learningBatches.ts:17–40`。 |
| `saveExplanationResearchEvents`（有題庫解析待送事件） | 30 秒檢查佇列 | 隱藏時先送，後續計時器可運作 | 每批 `2 + 1 + N` 份（課程＋名冊、研究摘要與 N 筆事件，N≤30）。空佇列 0。 `src/Student.tsx:132–149`、`src/ResearchBridge.ts:5–13`、`src/EventBatcher.ts:70–80,123–145`、`functions/src/index.ts:908–923`。 |
| `GET version.json`（掛載 UpdateBanner 的路由） | 30 分鐘，也受上線、回前景與節流控制 | 定時檢查略過；上線事件另可觸發 | 靜態 HTTP，0 份。 `src/UpdateBanner.tsx:10–35`、`src/updateVersion.ts:1,27–39`。 |

授權的第三種讀取是測試帳號設定，依 callable instance 每 60 秒最多取一次，冷啟動可能增加（`functions/src/index.ts:132–162`）。AP2 的平台小考用既有 `quizSignals`，作答只在事件、狀態更新或到期送出時呼叫。本機倒數每 250 ms 不讀 Firestore（`src/PlatformQuizStudent.tsx:158–178,224–244,294–322`）。一般練習也只在本機計時到期時交卷一次（`src/Student.tsx:772–814`），兩者都是期限事件。關閉 assessments 與 classroomInteraction 後，元件各自不掛載（`src/Student.tsx:417`、`src/App.tsx:596–600`）。

## b. getClassroomCourse

`822a6e88:src/App.tsx:260–295` 只開 `zuvioMood` 也設了 course 監聽與回焦。雖已無定時器，每個命中的信號或相隔足 60 秒的前景 focus 仍可叫用。後端先做 `access` 再因旗標拒絕，白讀 2 份（`functions/src/teaching.ts:686–696`、`functions/src/index.ts:173–202`）。修正版與後端使用相同的「teachingConsole 或 classroomInteraction」條件（`src/App.tsx:263–300`）。AP2 不訂閱 course、不因 focus 呼叫，但 mood 仍訂閱（`src/App.tsx:587–594`）。兩個相關功能皆關時，若教師剛開啟其中一個，已開啟的學生頁需重新 bootstrap 才知道新旗標。如果教師關閉最後一個旗標，尚未重新載入的學生頁可能仍以舊旗標送出請求。要支援不重開的旗標開關，需要另設事件通知與已發布課程讀取行為。原版 AP2 被後端拒絕，同樣無法透過該入口同步。

## c. 訂閱與 React render

**PASS，一般重畫不重訂。** `src/liveSignals.ts:16–25` 建立單文件 onSnapshot。App course 使用課程 ID、授權旗標、帳號、API／transport（`src/App.tsx:263–300`）。Mood 使用課程 ID、入學班級、API／transport（`src/App.tsx:2291–2298`）。Assessments 使用課程 ID、API／transport，並不依 classId 重新訂閱同一份課程級文件（`src/Assessments.tsx:49–73`）。切換帳號、符合條件與否、元件卸載／重掛也會改變訂閱。可見性只影響 App 的 focus 補抓及 Mood 到期清理，三份 liveSignals 不因 visibility 重訂。SDK 斷線重連可能重新讀取，另計。舊版平台小考既有 `quizSignals` 則確實會因可見性重訂（`src/PlatformQuizStudent.tsx:150–178`）。

## d. PlatformQuizTeacher 的 events 監聽

現行只在開啟中且可見監聽。切隱藏時取消，回可見重新掛上兩條（`src/PlatformQuizTeacher.tsx:139–186`）。事件依 `at desc` 取最多 500 筆（`src/platformQuizApi.ts:38–42`），空查詢最低 1 讀，有資料最多 500 讀，再加規則的 1 份課程。monitor 自己另有 1 份資料與 1 份課程（`firestore.rules:18–22,40–47`）。滿載恢復一次最多 **503 讀**，其中 events 查詢 501。手動關監看、離開課程、收到終止態均應即時取消。

優先方案是**短暫切背景保留 10 秒的監聽**。短切只付新增／更新事件費用，持續隱藏才斷線，回來仍取有上限的完整窗口。這會改既有「背景立即為零」的驗收合約（`scripts/platform-quiz-browser.mjs:154–181`），而且需驗證隱藏中的終止態、短切更新可見、手動關閉與長時間隱藏。保留現行實作等 Claude 裁定。若改用增量，需要用時間戳＋文件 ID 由可靠游標取較新資料，搭配去重、補讀多於 500 筆、輪次清除及納入此前的未返回事件。同一查詢用現行降序的 `startAfter` 也會讀錯方向。

## e. 12/7：35 人、90 分鐘、快篩 5 分鐘、小考 30 分鐘

模型以半開 90 分鐘計，首頁掛載且全程可見、同一班、無點名場次，兩版共用的小考路徑取一條有效 quizSignal、一個初始狀態與 4 次狀態推送。假設 35 人各答 10 題、交卷、送一次小考情緒回饋、另送一次課前情緒快篩。每人以一組啟動讀取估算。沒有確知當天答題數、切頁次數、點名是否開啟或 Cloud Functions 實例數。表內為程式路徑估算，另列授權快取、背景與教師監看變動。

| 讀取項目 | 1.17.8 | 1.17.9，含本次修正 |
| --- | ---: | ---: |
| 課前快篩 callable | `35×[(90×60/5)×1+(5×60/5)×2] = 42,000` | `35×(1+3) = 140`，假設首次 mood 信號缺檔查 1 次，開啟再查 1 次讀 3 份 |
| `getClassroomCourse` | `35×(90×60/15−1)×2 = 25,130` | 0 |
| `attendanceCurrent` | `35×(90×60/15)×1 = 12,600` | 12,600 |
| 新 `liveSignals` | 0 | `35×3×(1+2) = 315`，初次、開、關三次，1 份信號（首次缺檔保守編 1）＋2 份規則依賴 |
| 小考（兩版皆有） | `35×[5×(1+3)+1+(2+2+4+4+4)+4+(2×10+3)+3] = 2,345` | 2,345 |
| 啟動與課前快篩提交 | `35×(4+3+3)=350` | 350 |
| **合計** | **82,425** | **15,750** |

- 舊版 5 秒與 15 秒以 `git show 314f638d:src/App.tsx` 258–273、2183–2205 核對。快篩關時讀狀態 1，開啟且同班再讀考卷與個人回應 2（`functions/src/zuvioExams.ts:773–789`）。1.17.9 的 315 含兩份規則依賴，重複的 `exists/get` 同份只收一次。course 原版候選未修時，另計每人初次 2–3 筆讀取及每次被拒呼叫 2 筆。正式前後測旗標關，兩版皆 0。[Firestore 計費](https://firebase.google.com/docs/firestore/pricing#cloud_firestore_security_rules)
- 小考公式依序為 5 次信號快照（最多信號 1＋權限 scope／course／enrollment 3）、無近期場次查詢最低 1、五次 `quizGet`（兩次無 session，各 2；其餘各 4）、開始、10 次存答及交卷、一次交卷後情緒（`firestore.rules:23–38`、`functions/src/platformQuiz.ts:200–229,234–261,264–307,312–329`、`src/PlatformQuizStudent.tsx:240–243,356`）。回焦／切頁可另外重讀。10 題是假設，每增一題每班加 70 讀。30 分鐘決定作答窗口，沒有每秒 callable。啟動包含 bootstrap 4（單課 enrollment 查詢、舊名冊查找、課程與名冊）、getProgress 3（課程＋名冊＋進度）、課前情緒提交 3（狀態、考卷、回應），見 `functions/src/index.ts:204–226,642` 及 `functions/src/zuvioExams.ts:812–828`。
- 表內先扣除可快取的授權讀取。若每支 callable 僅用一個長駐 instance，點名和舊版快篩各估 `90+35×18+90=810`（課程 60 秒、名冊 300 秒、測試設定 60 秒），舊版課程入口另估 90 次測試設定，故舊版約 **84,135**。新版點名同樣加 810，首次缺檔與開啟的快篩授權各最多 `1+35+1`，新版約 **16,634**。這個情境仍另外受小考各 callable 的授權快取、交易重試及斷線、依賴文件改變影響。兩次教師開關快篩各新增 1 筆交易讀信號（`zuvioExams.ts:620,662`），教師整場讀取與全站其他工作不在學生小計。
- 如果首頁 30 分鐘在背景，扣掉約 `35×(30×60/15)=4,200` 次點名狀態讀，回前景立即查一次。若同分頁轉小考專頁（`src/App.tsx:403–410`），舊版快篩與點名元件會卸載，該 30 分鐘另扣約 `35×360=12,600` 筆快篩輪詢基礎讀，新版回首頁重掛須另算監聽。若全班實際點名 `R` 分鐘、首頁可見，兩版各加約 `35×4R×3` 讀與過期結算成本。儀表板 1.2 萬升到 7.9 萬是觀察值，同一 Firestore 專案的其他活動與計費口徑都可能影響合計。[Firestore 用量儀表板](https://firebase.google.com/docs/firestore/monitor-usage)

- 若再納入一位教師，快篩監看每取一次讀狀態、考卷及 `max(1,已答人數)` 筆回應。假設 5 分鐘皆可見、平均已有 18 筆回應，兩版各約 `300÷2.5×(1+1+18)=2,400` 讀。若教師隱藏快篩監看，1.17.9 會暫停，1.17.8 程式仍按開啟時 2.5 秒、關閉時 8 秒安排下一次讀取。小考教師端每次回前景依 d 節另加事件及 monitor 快照。這些變量可按實際監看時段加到學生小計（`src/ClassroomInteraction.tsx:1170–1208`、`functions/src/zuvioExams.ts:682–719`）。

## 驗證與部署

- `npm run check`：PASS（macOS、Node.js 22.23.2）。前端 390／390、1.17.9 版本檢查及建置、Functions 165／165、可讀性 17／17（4864 畫面、0 問題、0 跳過）。原始輸出在本機暫存 `ap2-polling-signals-2026-12-08-check.log`。可讀性截圖只作存證，保存至 2026-12-15。
- `npm run polling:emulator`：PASS。本機 loopback demo，30 個 SDK 用戶，事件 callable 150 次。原始證據 `課程平台-驗收證據/2026-12-06/polling-to-signals/emulator-result.json` 保存至 2026-12-13。本次重跑輸出在本機暫存 `ap2-polling-signals-2026-12-08-emulator.log`。
- 另以合成資料重現 V1 名冊與草稿儲存擋點，輸出在本機暫存 `ap2-polling-signals-2026-12-08-db-review.log`。
- `rg -n '/Users|/private/tmp' scripts/polling-to-signals-emulator.mjs tests/polling-to-signals.test.ts functions/tests/live-signals.test.cjs`：無命中。Ubuntu 非 root 待驗收端重播。
- 根目錄 `python3 scripts/check_handoff.py`：PASS。更新 #79 和週誌後首次檢查為 25／25 件。收工重跑時，共用佇列已另增 #80，根目錄現行規則與檢查腳本均顯示上限 50，結果為 26／50 件。本件只改佇列 #79。
- 部署待審查擋點解決後由教師核可。須選 `deploy_rules`，確保規則與 Functions 完成後才上 Pages（`.github/workflows/deploy-platform.yml:169–179` 及後續後端、Pages 工作）。
