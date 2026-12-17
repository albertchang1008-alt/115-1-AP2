import { createRoot } from 'react-dom/client';
import Student from '../../src/Student';
import { emptyProgress, type Chapter, type Course, type Progress, type Unit } from '../../shared/model';
import { type API } from '../../src/service';

const baseUnit = (id: string, title: string, group: string, questionCount = 20): Unit => ({
  id,
  title,
  group,
  description: '',
  required: true,
  threshold: 80,
  opensAt: '',
  dueAt: '',
  bankVersion: `${id}-v1`,
  questionCount,
  activities: [],
});

const chapters: Record<string, Chapter> = {
  血液: {
    title: '血液',
    description: '含課前、課堂與純圖表課後。',
    required: true,
    threshold: 80,
    opensAt: '',
    dueAt: '',
    activities: [
      { id: 'blood-pre', title: '血液課前閱讀', type: 'html', phase: 'before', url: 'https://student-nav.test/m.html', description: '', required: true },
      { id: 'blood-class', title: '血流課堂互動圖', type: 'html', tracking: 'interactive', phase: 'during', url: 'https://student-nav.test/m.html', description: '', required: true, nodeTotal: 4 },
      { id: 'blood-info', title: '凝血資訊圖表', type: 'html', tracking: 'interactive', phase: 'after', url: 'https://student-nav.test/m.html', description: '', required: true, nodeTotal: 5 },
      { id: 'blood-opt', title: '補充圖表閱讀', type: 'html', phase: 'after', url: 'https://student-nav.test/m.html', description: '', required: false },
    ],
  },
  消化: {
    title: '消化',
    description: '無課堂活動；課後全為資訊圖表；含已達標與未達標分類。',
    required: true,
    threshold: 80,
    opensAt: '',
    dueAt: '',
    activities: [
      { id: 'dg-pre', title: '消化道導覽', type: 'html', phase: 'before', url: 'https://student-nav.test/m.html', description: '', required: true },
      { id: 'dg-info-1', title: '口腔與吞嚥圖表', type: 'html', tracking: 'interactive', phase: 'after', url: 'https://student-nav.test/m.html', description: '', required: true, nodeTotal: 6 },
      { id: 'dg-info-2', title: '胃酸調節閱讀', type: 'html', phase: 'after', url: 'https://student-nav.test/m.html', description: '', required: false },
    ],
  },
  內分泌: {
    title: '內分泌',
    description: '混有影片，課後分頁仍顯示「課後」。',
    required: true,
    threshold: 80,
    opensAt: '',
    dueAt: '',
    activities: [
      { id: 'en-info', title: '甲狀腺圖表', type: 'html', tracking: 'interactive', phase: 'after', url: 'https://student-nav.test/m.html', description: '', required: true, nodeTotal: 5 },
      { id: 'en-video', title: '腎上腺補充影片', type: 'youtube', phase: 'after', url: 'https://youtu.be/abcdefghijk', description: '', required: false },
    ],
  },
  選看鎖定: {
    title: '選看鎖定',
    description: '尚未開放的選看單元，項目不可點。',
    required: false,
    threshold: 80,
    opensAt: '2099-12-31T00:00',
    dueAt: '',
    activities: [
      { id: 'locked-act', title: '未開放活動', type: 'html', phase: 'after', url: 'https://student-nav.test/m.html', description: '', required: false },
    ],
  },
};

const course: Course = {
  id: 'nav-batch1',
  title: '學生導覽測試課程',
  description: '',
  term: '115-1',
  classIds: ['A'],
  sheetsUrl: '',
  chapterOrder: ['血液', '消化', '內分泌', '選看鎖定'],
  chapters,
  units: [
    baseUnit('rbc', '紅血球與貧血', '血液', 24),
    baseUnit('wbc', '白血球與免疫', '血液', 18),
    baseUnit('dg-done', '消化系統總覽', '消化', 25),
    baseUnit('dg-partial', '胃與消化酶', '消化', 30),
    baseUnit('dg-todo', '肝膽胰功能', '消化', 20),
    baseUnit('en-1', '內分泌調控', '內分泌', 16),
    { ...baseUnit('opt-locked', '未開放分類', '選看鎖定', 10), required: false, opensAt: '2099-12-31T00:00' },
  ],
};

const initialProgress: Progress = {
  ...emptyProgress(),
  units: {
    rbc: { best: 90, attempts: 1, fullAttempts: 1, updatedAt: 1 },
    wbc: { best: 85, attempts: 1, fullAttempts: 1, updatedAt: 1 },
    'dg-done': { best: 92, attempts: 1, fullAttempts: 1, updatedAt: 1 },
    'dg-partial': { best: 65, attempts: 1, fullAttempts: 1, updatedAt: 1 },
  },
  attempted: {
    'dg-partial': { q1: true },
  },
  activities: {
    'chapter:消化_dg-pre': { position: 1, completed: true, updatedAt: 1 },
    'chapter:血液_blood-pre': { position: 1, completed: true, updatedAt: 1 },
  },
};

const api: API = {
  preview: false,
  async call<T>(name: string) {
    if (name === 'getProgress') return initialProgress as T;
    if (name === 'getBank') return { questions: [{ id: 'q1', text: '測試題', options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], answer: 'a', explanation: '解析' }] } as T;
    return {} as T;
  },
};

const root = createRoot(document.getElementById('root')!);

function mount(mode: 'student' | 'preview' = 'student') {
  root.render(<Student api={mode === 'preview' ? { ...api, preview: true } : api} course={course} uid="s1" preview={mode === 'preview'} notify={() => {}} />);
}

Object.assign(window, {
  navBatch1Test: {
    mount,
    course,
  },
});

mount('student');
