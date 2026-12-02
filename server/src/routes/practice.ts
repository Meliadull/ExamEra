/*
 * Practice on the sample bank.
 * Every published sample test is open to every student as practice: a personal assignment is created on the
 * first start with PRACTICE_ATTEMPTS attempts. When they are used up, the student asks the subject teacher
 * (or, if the subject has no teacher, the administrators) for more; an approval adds PRACTICE_ATTEMPTS again.
 * Practice attempts are excluded from all statistics and reports (they are attempts on is_sample tests).
 */
import { Router } from 'express';
import { z } from 'zod';
import { all, get, now, run, tx, Where } from '../db.js';
import { conflict, forbidden, int, notFound, parse, requireAuth, requireRole, user } from '../http.js';
import { seesEverything, teachesSubject } from '../services/access.js';
import { audit } from '../services/audit.js';
import { notify, notifyAdmins } from '../services/notify.js';

export const practiceRouter = Router();
practiceRouter.use(requireAuth);

export const PRACTICE_ATTEMPTS = 5;
const PRACTICE_ENDS = '9999-12-31T23:59:59.000Z';

interface SampleTest {
  id: number;
  title: string;
  title_ru: string | null;
  subject_id: number;
  status: string;
}

function loadSample(testId: number): SampleTest {
  const t = get<SampleTest>("SELECT id, title, title_ru, subject_id, status FROM tests WHERE id = ? AND is_sample = 1", testId);
  if (!t) throw notFound('test_not_found');
  if (t.status !== 'published') throw conflict('test_not_available');
  return t;
}

function practiceAssignment(userId: number, testId: number) {
  return get<{ id: number; attempts_limit: number }>(
    'SELECT id, attempts_limit FROM assignments WHERE test_id = ? AND user_id = ? ORDER BY id LIMIT 1',
    testId,
    userId,
  );
}

const usedAttempts = (userId: number, testId: number) =>
  get<{ c: number }>('SELECT COUNT(*) AS c FROM attempts WHERE test_id = ? AND user_id = ?', testId, userId)!.c;

/* ---------- Student ---------- */

practiceRouter.get('/', requireRole('student'), (req, res) => {
  const me = user(req);
  res.json(
    all(
      `SELECT t.id, t.title, t.title_ru, t.topic, t.topic_ru, t.subject_id, t.sample_key, t.duration_min, s.name AS subject_name,
         (SELECT COUNT(*) FROM questions q WHERE q.test_id = t.id) AS question_count,
         COALESCE((SELECT asg.attempts_limit FROM assignments asg WHERE asg.test_id = t.id AND asg.user_id = :uid ORDER BY asg.id LIMIT 1), ${PRACTICE_ATTEMPTS}) AS attempts_limit,
         (SELECT COUNT(*) FROM attempts a WHERE a.test_id = t.id AND a.user_id = :uid) AS attempts_used,
         (SELECT a.id FROM attempts a WHERE a.test_id = t.id AND a.user_id = :uid AND a.status = 'in_progress' LIMIT 1) AS active_attempt_id,
         (SELECT MAX(a.percentage) FROM attempts a WHERE a.test_id = t.id AND a.user_id = :uid AND a.status = 'completed') AS best_percentage,
         (SELECT a.id FROM attempts a WHERE a.test_id = t.id AND a.user_id = :uid AND a.status = 'completed' ORDER BY a.completed_at DESC LIMIT 1) AS last_attempt_id,
         (SELECT r.status FROM practice_requests r WHERE r.test_id = t.id AND r.user_id = :uid ORDER BY r.id DESC LIMIT 1) AS request_status
       FROM tests t JOIN subjects s ON s.id = t.subject_id
       WHERE t.is_sample = 1 AND t.status = 'published'
       ORDER BY s.name, t.sample_key`,
      { uid: me.id } as any,
    ),
  );
});

/** Returns the student's personal practice assignment for a sample test, creating it on first use. */
practiceRouter.post('/:testId/start', requireRole('student'), (req, res) => {
  const me = user(req);
  const test = loadSample(int(req.params.testId));
  const assignmentId = tx(() => {
    const existing = practiceAssignment(me.id, test.id);
    if (existing) return existing.id;
    const t = now();
    return run(
      `INSERT INTO assignments (test_id, user_id, starts_at, ends_at, duration_min, attempts_limit, pass_score, show_result, show_answers, created_by, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, 60, 1, 1, ?, ?)`,
      test.id,
      me.id,
      t,
      PRACTICE_ENDS,
      PRACTICE_ATTEMPTS,
      me.id,
      t,
    ).id;
  });
  res.json({ assignmentId });
});

/** Out of attempts: ask the subject teacher(s) for more. */
practiceRouter.post('/:testId/request', requireRole('student'), (req, res) => {
  const me = user(req);
  const test = loadSample(int(req.params.testId));
  const asg = practiceAssignment(me.id, test.id);
  if (!asg || usedAttempts(me.id, test.id) < asg.attempts_limit) throw conflict('attempts_left');
  if (get("SELECT 1 FROM practice_requests WHERE user_id = ? AND test_id = ? AND status = 'pending'", me.id, test.id)) {
    throw conflict('request_pending');
  }
  const { id } = run(
    "INSERT INTO practice_requests (user_id, test_id, status, created_at) VALUES (?, ?, 'pending', ?)",
    me.id,
    test.id,
    now(),
  );
  const student = get<{ first_name: string; last_name: string }>('SELECT first_name, last_name FROM users WHERE id = ?', me.id)!;
  const params = { student: `${student.first_name} ${student.last_name}`, test: test.title, test_ru: test.title_ru };
  const teachers = all<{ user_id: number }>(
    `SELECT st.user_id FROM subject_teachers st JOIN users u ON u.id = st.user_id
     WHERE st.subject_id = ? AND u.role = 'teacher' AND u.status = 'active'`,
    test.subject_id,
  );
  if (teachers.length) for (const t of teachers) notify(t.user_id, 'practice_request', params, '/app/practice-requests');
  else notifyAdmins('practice_request', params, '/app/practice-requests');
  audit(req, 'practice.request', { entityType: 'test', entityId: test.id, metadata: { requestId: id } });
  res.status(201).json({ id });
});

/* ---------- Staff: requests for more attempts ---------- */

practiceRouter.get('/requests', requireRole('teacher', 'admin', 'auditor'), (req, res) => {
  const me = user(req);
  const q = req.query as Record<string, string>;
  const w = new Where();
  if (!seesEverything(me)) w.add('t.subject_id IN (SELECT subject_id FROM subject_teachers WHERE user_id = ?)', me.id);
  if (q.status && ['pending', 'approved', 'rejected'].includes(q.status)) w.add('r.status = ?', q.status);
  res.json(
    all(
      `SELECT r.id, r.status, r.created_at, r.decided_at, r.user_id, r.test_id,
         u.first_name, u.last_name, t.title, t.title_ru, t.subject_id, s.name AS subject_name,
         (SELECT GROUP_CONCAT(g.name, ', ') FROM group_students gs JOIN study_groups g ON g.id = gs.group_id WHERE gs.user_id = r.user_id) AS groups,
         (SELECT COUNT(*) FROM attempts a WHERE a.test_id = r.test_id AND a.user_id = r.user_id) AS attempts_used,
         (SELECT MAX(a.percentage) FROM attempts a WHERE a.test_id = r.test_id AND a.user_id = r.user_id AND a.status = 'completed') AS best_percentage,
         (SELECT d.first_name || ' ' || d.last_name FROM users d WHERE d.id = r.decided_by) AS decided_by_name
       FROM practice_requests r JOIN users u ON u.id = r.user_id JOIN tests t ON t.id = r.test_id JOIN subjects s ON s.id = t.subject_id
       ${w.sql} ORDER BY r.status = 'pending' DESC, r.created_at DESC LIMIT 300`,
      ...w.params,
    ),
  );
});

practiceRouter.post('/requests/:id/decide', requireRole('teacher', 'admin'), (req, res) => {
  const me = user(req);
  const { approve } = parse(z.object({ approve: z.boolean() }), req.body);
  const r = get<{ id: number; user_id: number; test_id: number; status: string }>('SELECT * FROM practice_requests WHERE id = ?', int(req.params.id));
  if (!r) throw notFound();
  const test = get<SampleTest>('SELECT id, title, title_ru, subject_id, status FROM tests WHERE id = ?', r.test_id)!;
  if (me.role === 'teacher' && !teachesSubject(me.id, test.subject_id)) throw forbidden('subject_not_assigned');
  if (r.status !== 'pending') throw conflict('request_decided');
  tx(() => {
    run("UPDATE practice_requests SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?", approve ? 'approved' : 'rejected', me.id, now(), r.id);
    if (approve) {
      run('UPDATE assignments SET attempts_limit = attempts_limit + ? WHERE test_id = ? AND user_id = ?', PRACTICE_ATTEMPTS, r.test_id, r.user_id);
    }
  });
  notify(
    r.user_id,
    approve ? 'practice_granted' : 'practice_rejected',
    { test: test.title, test_ru: test.title_ru, count: PRACTICE_ATTEMPTS },
    '/app/practice',
  );
  audit(req, approve ? 'practice.approve' : 'practice.reject', { entityType: 'test', entityId: test.id, metadata: { requestId: r.id, studentId: r.user_id } });
  res.json({ ok: true });
});
