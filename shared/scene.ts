/**
 * 情境題組：題目文字存成「【情境】情境內文＋空一行＋題目」，畫面上再拆開顯示。
 * 1.19.1、1.20.0 匯入的考卷開頭是「【前文】」，也能拆，不必重新匯入。
 */
export interface SceneImage { id: string; width: number; height: number }
/** group 相同的題目共用同一段情境和同一張圖。舊考卷沒有這個欄位，改用情境文字判斷。 */
export interface Scene { group: number; image?: SceneImage }
type SceneQuestion = { text: string; scene?: Scene };

const HEAD = /^【(?:情境|前文)】([\s\S]+?)\n\n([\s\S]+)$/;
/** 情境裡的空行會和「情境與題目的分隔」混淆，存檔前收成單一換行。 */
export const joinScene = (passage: string, text: string) =>
  (passage ? `【情境】${passage.replace(/\n\s*\n/g, '\n')}\n\n${text}` : text);
export function splitScene(text: string): { passage: string; stem: string } {
  const m = HEAD.exec(text);
  return m ? { passage: m[1], stem: m[2] } : { passage: '', stem: text };
}

function sceneKey(q: SceneQuestion) {
  const { passage } = splitScene(q.text);
  return !passage ? '' : q.scene ? 'g' + q.scene.group : 't' + passage;
}

/** 教師預覽用：連續且同情境的題目合成一組；沒有情境的題目各自一組。 */
export function sceneGroups<T extends SceneQuestion>(questions: T[]) {
  const out: { from: number; key: string; passage: string; scene?: Scene; items: T[] }[] = [];
  questions.forEach((q, i) => {
    const key = sceneKey(q);
    const last = out[out.length - 1];
    if (key && last?.key === key) last.items.push(q);
    else out.push({ from: i + 1, key, passage: splitScene(q.text).passage, ...(q.scene ? { scene: q.scene } : {}), items: [q] });
  });
  return out;
}

/** 學生畫面的情境標題。1.20.0 以前打亂過的作答，同組題目可能不相鄰，改為逐一列出題號。 */
export function sceneLabel(questions: SceneQuestion[], index: number) {
  const key = questions[index] && sceneKey(questions[index]);
  if (!key) return '情境';
  const nos = questions.flatMap((q, i) => (sceneKey(q) === key ? [i + 1] : []));
  if (nos.length < 2) return '情境';
  const first = nos[0], last = nos[nos.length - 1];
  return `情境（第 ${last - first + 1 === nos.length ? `${first}–${last}` : nos.join('、')} 題共用）`;
}
