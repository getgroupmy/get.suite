// Google Forms for a company move: each person's own forms, with their questions and the responses they got,
// read as that person with the company's service account and made again in Forms here.
import { googleFormIds, googleForm, googleFormResponses } from './googleapi.js';
import { importForms } from '../routes/forms.js';
import { q } from '../db.js';

/** The read-only scopes for Forms (Drive's finds which files are forms). */
export const FORMS_SCOPES = ['https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/forms.body.readonly', 'https://www.googleapis.com/auth/forms.responses.readonly'];

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const values = (a) => (a?.textAnswers?.answers || []).map((x) => String(x.value ?? '')).filter(Boolean);

/**
 * One Google form (as its API gives it) and its responses → what importForms takes:
 * { title, description, questions, quiz, responses: [{ answers, at, email, by }] }.
 * Choice, tick-box and drop-down questions, short and long text, linear scales, ratings, dates, times, grids and
 * page breaks come over; file uploads, pictures and videos in the form are left out (`left_out` counts them).
 */
export function formFromGoogle(form = {}, responses = []) {
  const questions = [], read = []; // read: how each question's answer is found in a response
  let left = 0;
  for (const it of form.items || []) {
    const title = String(it.title || '').slice(0, 300), help = String(it.description || '').slice(0, 1000);
    const g = it.questionItem?.question;
    if (it.pageBreakItem) { questions.push({ type: 'section', title, help }); continue; }
    if (it.questionGroupItem?.grid) {
      const rows = (it.questionGroupItem.questions || []).map((r) => ({ id: r.questionId, title: String(r.rowQuestion?.title || '').trim() })).filter((r) => r.title);
      const columns = (it.questionGroupItem.grid.columns?.options || []).map((o) => String(o.value || '').trim()).filter(Boolean);
      if (!rows.length || !columns.length) { left++; continue; }
      const many = it.questionGroupItem.grid.columns?.type === 'CHECKBOX';
      const id = ID.test(String(it.itemId)) ? `g${it.itemId}` : `g${questions.length}`;
      questions.push({ id, type: many ? 'checkgrid' : 'grid', title, help, rows: rows.map((r) => r.title), columns, required: (it.questionGroupItem.questions || []).some((r) => r.required) });
      read.push((answers) => { const out = {}; for (const r of rows) { const v = values(answers[r.id]).filter((x) => columns.includes(x)); if (v.length) out[r.title] = many ? v : v[0]; } return [id, Object.keys(out).length ? out : undefined]; });
      continue;
    }
    if (!g || !ID.test(String(g.questionId))) { if (!it.textItem) left++; continue; }
    const base = { id: g.questionId, title, help, required: !!g.required };
    const one = (answers) => values(answers[g.questionId])[0];
    if (g.choiceQuestion) {
      const type = { RADIO: 'choice', CHECKBOX: 'checkbox', DROP_DOWN: 'dropdown' }[g.choiceQuestion.type] || 'choice';
      const opts = g.choiceQuestion.options || [];
      questions.push({ ...base, type, options: opts.filter((o) => !o.isOther).map((o) => o.value), other: opts.some((o) => o.isOther), shuffle: !!g.choiceQuestion.shuffle });
      read.push((answers) => [base.id, type === 'checkbox' ? (values(answers[base.id]).length ? values(answers[base.id]) : undefined) : one(answers)]);
    } else if (g.textQuestion) {
      questions.push({ ...base, type: g.textQuestion.paragraph ? 'paragraph' : 'short' });
      read.push((answers) => [base.id, one(answers)]);
    } else if (g.scaleQuestion || g.ratingQuestion) {
      const max = g.ratingQuestion ? Number(g.ratingQuestion.ratingScaleLevel) || 5 : Number(g.scaleQuestion.high) > 5 ? 10 : 5;
      questions.push(g.ratingQuestion ? { ...base, type: 'rating', max, icon: { HEART: 'heart', THUMB_UP: 'thumb' }[g.ratingQuestion.iconType] || 'star' }
        : { ...base, type: 'scale', max, low: g.scaleQuestion.lowLabel || '', high: g.scaleQuestion.highLabel || '' });
      read.push((answers) => { const n = Number(one(answers)); return [base.id, Number.isInteger(n) && n >= 1 && n <= max ? n : undefined]; });
    } else if (g.dateQuestion) {
      questions.push({ ...base, type: 'date' });
      read.push((answers) => { const v = one(answers); return [base.id, /^\d{4}-\d{2}-\d{2}/.test(v || '') ? v.slice(0, 10) : undefined]; });
    } else if (g.timeQuestion) {
      questions.push({ ...base, type: 'time' });
      read.push((answers) => { const v = one(answers); return [base.id, /^\d{2}:\d{2}/.test(v || '') ? v.slice(0, 5) : undefined]; });
    } else left++; // (file uploads: the files aren't brought)
  }
  return {
    title: String(form.info?.title || form.info?.documentTitle || 'Untitled form'), description: String(form.info?.description || ''), questions,
    quiz: !!form.settings?.quizSettings?.isQuiz, notify: false, left_out: left,
    responses: responses.map((r) => {
      const answers = {};
      for (const f of read) { const [id, v] = f(r.answers || {}); if (v !== undefined && v !== '') answers[id] = v; }
      const email = typeof r.respondentEmail === 'string' && r.respondentEmail ? r.respondentEmail.toLowerCase() : undefined;
      return { answers, at: Date.parse(r.lastSubmittedTime || r.createTime) || Date.now(), ...(email && { email, by: email }) };
    }),
  };
}

q(`CREATE TABLE IF NOT EXISTS google_forms_brought (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, gid TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, gid))`).run();

/**
 * The person's own Google forms, made again as forms of theirs here with their responses (a colleague's response is
 * theirs again when Google kept their address and they have an account). A form brought before
 * (by its id at Google) is left alone. The forms get new links: the Google links keep pointing at Google.
 * → { forms, responses, left_out: questions that couldn't come }
 */
export async function bringForms(user, token) {
  const list = [], gids = [];
  let left = 0;
  // A form brought before (by its id at Google) isn't made a second time.
  const had = new Set(q('SELECT gid FROM google_forms_brought WHERE user_id = ?').all(user.id).map((r) => r.gid));
  for (const id of await googleFormIds(token)) {
    if (had.has(String(id))) continue;
    let form, responses = [];
    try { form = await googleForm(token, id); } catch (e) { if (e.status === 403 && !list.length) throw e; continue; }
    try { responses = await googleFormResponses(token, id); } catch { /* the questions alone */ }
    const f = formFromGoogle(form, responses);
    if (!f.questions.length) continue;
    left += f.left_out;
    list.push(f);
    gids.push(String(id));
  }
  const done = importForms(user, list);
  for (const g of gids) q('INSERT OR REPLACE INTO google_forms_brought (user_id, gid, at) VALUES (?, ?, ?)').run(user.id, g, Date.now());
  return { forms: done.added, responses: done.responses, ...(left && { left_out: left }) };
}
