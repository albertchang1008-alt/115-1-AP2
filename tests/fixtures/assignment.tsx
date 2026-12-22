import { createRoot } from 'react-dom/client';
import { AssignmentPage } from '../../src/AssignmentPage';
import { AssignmentResults } from '../../src/AssignmentResults';
import type { API } from '../../src/service';
import type { AssignmentUploader } from '../../src/assignmentUpload';
import type { Course } from '../../shared/model';
const root = createRoot(document.getElementById('root')!);
const call = (role: string): API => ({
  preview: false,
  async call(name, data) {
    const r = await fetch('/api/' + name, { method: 'POST', body: JSON.stringify({ data, role }) });
    const json = await r.json();
    if (!r.ok) throw Error(json.error);
    return json;
  },
});
const uploader: AssignmentUploader = {
  async put(path, blob, contentType) {
    const r = await fetch('/upload', { method: 'POST', body: JSON.stringify({ path, contentType, size: blob.size }) });
    if (!r.ok) throw Error('上傳失敗');
  },
};
let n = 0;
(window as any).assignmentTest = {
  student(course: Course) {
    const chapterId = Object.keys(course.chapters!)[0], activity = course.chapters![chapterId].activities[0];
    root.render(<div data-instance={++n}><AssignmentPage course={course} chapterId={chapterId} activity={activity} api={call('student')} uid="student-uid" uploader={uploader} onProgress={() => {}} onBack={() => {}} /></div>);
    return n;
  },
  teacher(course: Course) {
    root.render(<div data-instance={++n}><AssignmentResults course={course} api={call('teacher')} /></div>);
    return n;
  },
};
