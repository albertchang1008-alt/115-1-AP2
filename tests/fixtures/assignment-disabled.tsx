import { createRoot, type Root } from 'react-dom/client';
import Student from '../../src/Student';
import { CourseEditor } from '../../src/App';
import { memoryApi, type API } from '../../src/service';
import type { Course, Progress } from '../../shared/model';
import '../../src/style.css';

// 作業上傳開關開／關：學生端與課程編輯器都用真元件；資料由測試傳入（假資料）。
let root: Root | undefined;
const mount = () => { root?.unmount(); return (root = createRoot(document.getElementById('root')!)); };
const saved: Course[] = [];
Object.assign(window, {
  saved,
  student(course: Course, progress: Progress, hash = '') {
    location.hash = hash || `#/course/${encodeURIComponent(course.id)}`;
    const base = { preview: false, call: async (name: string) => name === 'getProgress' ? structuredClone(progress) : name === 'getMyAssignment' ? { response: null, window: 'open' } : {} };
    const api = new Proxy(base, { get: (t, k) => t[k as keyof typeof t] ?? (async () => ({})) }) as unknown as API;
    mount().render(<Student api={api} course={course} uid="u" notify={() => {}} />);
  },
  preview(course: Course, activityId = '') {
    mount().render(<Student api={memoryApi(course)} course={course} uid="preview-user" preview initialUnit={activityId ? course.units[0].id : ''} initialActivity={activityId} notify={() => {}} />);
  },
  editor(course: Course) {
    const api = memoryApi(course), none = async () => {};
    mount().render(<CourseEditor course={course} api={api} save={async (c) => { saved.push(structuredClone(c)); return c; }} preview={() => {}} notify={() => {}} newCourse={() => {}}
      deleteCourse={none} deleting={false} onDirty={() => {}} onPublished={() => {}} copyCourse={() => {}} archiveCourse={none} />);
  },
});
