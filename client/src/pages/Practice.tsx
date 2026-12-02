import { BookOpenCheck, Check, Eye, Hourglass, Play, RotateCcw, Send, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, useApi } from '../api';
import { useMe } from '../auth';
import { matchesSearch, ResetFilters } from '../components/common';
import { Badge, Button, Card, Empty, Input, Loader, PageHead, PctBadge, Select, Tabs, useAction } from '../components/ui';
import { useFormat, useI18n } from '../i18n';
import { useLoc, useSubjectName } from '../localize';

interface PracticeTest {
  id: number;
  title: string;
  title_ru: string | null;
  subject_id: number;
  subject_name: string;
  sample_key: string;
  duration_min: number | null;
  question_count: number;
  attempts_limit: number;
  attempts_used: number;
  active_attempt_id: number | null;
  best_percentage: number | null;
  last_attempt_id: number | null;
  request_status: 'pending' | 'approved' | 'rejected' | null;
}

type Progress = 'new' | 'started' | 'out';
const progressOf = (p: PracticeTest): Progress =>
  p.active_attempt_id || p.attempts_used < p.attempts_limit ? (p.attempts_used ? 'started' : 'new') : 'out';

/** Student: the whole sample bank as practice, 5 attempts per test, more on the subject teacher's approval. */
export function Practice() {
  const { t } = useI18n();
  const tr = useLoc();
  const sn = useSubjectName();
  const nav = useNavigate();
  const { run, busy } = useAction();
  const list = useApi<PracticeTest[]>('/practice');
  const [subject, setSubject] = useState('');
  const [progress, setProgress] = useState('');
  const [search, setSearch] = useState('');
  const [starting, setStarting] = useState<number | null>(null);

  const start = async (p: PracticeTest) => {
    setStarting(p.id);
    const r = await run(async () => {
      const { assignmentId } = await api<{ assignmentId: number }>(`/practice/${p.id}/start`, { method: 'POST' });
      return api<{ id: number }>('/attempts', { body: { assignmentId } });
    });
    setStarting(null);
    if (r) nav(`/app/attempt/${r.id}`);
  };

  const ask = async (p: PracticeTest) => {
    const r = await run(() => api(`/practice/${p.id}/request`, { method: 'POST' }), t('practice.requestSent'));
    if (r) list.reload();
  };

  return (
    <>
      <PageHead title={t('nav.practice')} subtitle={t('practice.subtitle')} />
      <Loader state={list}>
        {(all) => {
          if (!all.length) {
            return (
              <Card>
                <Empty icon={<BookOpenCheck />} title={t('practice.empty')} />
              </Card>
            );
          }
          const subjects = [...new Map(all.map((s) => [s.subject_id, s.subject_name])).entries()].sort((a, b) => sn(a[1]).localeCompare(sn(b[1])));
          const shown = all.filter(
            (s) =>
              (!subject || String(s.subject_id) === subject) &&
              (!progress || progressOf(s) === progress) &&
              matchesSearch(search, s.title, s.title_ru),
          );
          const groups = subjects
            .map(([id, name]) => ({ id, name, items: shown.filter((s) => s.subject_id === id) }))
            .filter((g) => g.items.length);
          return (
            <>
              <div className="filters">
                <Input className="search-input" placeholder={t('samples.search')} value={search} onChange={(e) => setSearch(e.target.value)} />
                <Select value={subject} onChange={(e) => setSubject(e.target.value)} aria-label={t('common.subject')}>
                  <option value="">{t('filters.allSubjects')}</option>
                  {subjects.map(([id, name]) => (
                    <option key={id} value={id}>
                      {sn(name)}
                    </option>
                  ))}
                </Select>
                <Select value={progress} onChange={(e) => setProgress(e.target.value)} aria-label={t('common.status')}>
                  <option value="">{t('practice.allProgress')}</option>
                  <option value="new">{t('practice.progress.new')}</option>
                  <option value="started">{t('practice.progress.started')}</option>
                  <option value="out">{t('practice.progress.out')}</option>
                </Select>
                <ResetFilters
                  active={!!(search || subject || progress)}
                  onReset={() => {
                    setSearch('');
                    setSubject('');
                    setProgress('');
                  }}
                />
                <span className="small muted">{t('samples.count', { n: shown.length })}</span>
              </div>
              {groups.length ? (
                groups.map((g) => (
                  <section key={g.id} className="mb">
                    <h2 style={{ marginBottom: 12 }}>
                      {sn(g.name)} <span className="muted small">· {t('samples.topicsN', { n: g.items.length })}</span>
                    </h2>
                    <div className="grid g3">
                      {g.items.map((p) => {
                        const out = progressOf(p) === 'out';
                        return (
                          <Card key={p.id}>
                            <div className="row between" style={{ alignItems: 'flex-start' }}>
                              <Badge tone="blue">{t('samples.topicNo', { n: Number(p.sample_key.split(':')[1]) })}</Badge>
                              {p.best_percentage != null && <PctBadge value={p.best_percentage} />}
                            </div>
                            <h3 style={{ marginTop: 10 }}>{tr(p, 'title')}</h3>
                            <div className="small muted">
                              {t('samples.questionsN', { n: p.question_count })}
                              {p.duration_min ? ` · ${t('common.minutes', { n: p.duration_min })}` : ''}
                            </div>
                            <div className="small mt-sm">
                              {t('practice.attempts', { used: p.attempts_used, limit: p.attempts_limit })}
                            </div>
                            {out && p.request_status === 'pending' && (
                              <div className="mt-sm">
                                <Badge tone="orange">
                                  <Hourglass size={13} /> {t('practice.requestPending')}
                                </Badge>
                              </div>
                            )}
                            {out && p.request_status === 'rejected' && (
                              <div className="mt-sm">
                                <Badge tone="red">{t('practice.requestRejected')}</Badge>
                              </div>
                            )}
                            <div className="row mt-sm wrap" style={{ justifyContent: 'flex-end' }}>
                              {p.last_attempt_id && (
                                <Link to={`/app/attempts/${p.last_attempt_id}/result`} className="btn sm ghost">
                                  <Eye size={16} /> {t('practice.lastResult')}
                                </Link>
                              )}
                              {out ? (
                                p.request_status !== 'pending' && (
                                  <Button size="sm" onClick={() => ask(p)} disabled={busy}>
                                    <Send /> {t('practice.askTeacher')}
                                  </Button>
                                )
                              ) : (
                                <Button size="sm" variant="primary" onClick={() => start(p)} loading={starting === p.id} disabled={busy}>
                                  {p.active_attempt_id ? <Play /> : p.attempts_used ? <RotateCcw /> : <Play />}{' '}
                                  {p.active_attempt_id ? t('student.continue') : p.attempts_used ? t('student.retry') : t('practice.start')}
                                </Button>
                              )}
                            </div>
                          </Card>
                        );
                      })}
                    </div>
                  </section>
                ))
              ) : (
                <Card>
                  <Empty title={t('common.nothingFound')} />
                </Card>
              )}
            </>
          );
        }}
      </Loader>
    </>
  );
}

interface PracticeRequest {
  id: number;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
  decided_at: string | null;
  decided_by_name: string | null;
  user_id: number;
  first_name: string;
  last_name: string;
  groups: string | null;
  title: string;
  title_ru: string | null;
  subject_id: number;
  subject_name: string;
  attempts_used: number;
  best_percentage: number | null;
}

const REQUEST_TONE = { pending: 'orange', approved: 'green', rejected: 'red' } as const;

/** Teacher / admin: students asking for more practice attempts on the sample bank. */
export function PracticeRequests() {
  const { t } = useI18n();
  const tr = useLoc();
  const sn = useSubjectName();
  const f = useFormat();
  const me = useMe();
  const { run, busy } = useAction();
  const [tab, setTab] = useState<'pending' | 'all'>('pending');
  const [search, setSearch] = useState('');
  const list = useApi<PracticeRequest[]>('/practice/requests', tab === 'pending' ? { status: 'pending' } : undefined);
  const canDecide = me.role === 'teacher' || me.role === 'admin';

  const decide = async (r: PracticeRequest, approve: boolean) => {
    const ok = await run(
      () => api(`/practice/requests/${r.id}/decide`, { body: { approve } }),
      approve ? t('practice.approved') : t('practice.rejected'),
    );
    if (ok) list.reload();
  };

  return (
    <>
      <PageHead title={t('nav.practiceRequests')} subtitle={t('practice.requestsSubtitle')} />
      <Tabs
        tabs={[
          { id: 'pending', label: t('practice.tab.pending') },
          { id: 'all', label: t('practice.tab.all') },
        ]}
        value={tab}
        onChange={setTab}
      />
      <div className="filters mt">
        <Input className="search-input" placeholder={t('practice.searchRequests')} value={search} onChange={(e) => setSearch(e.target.value)} />
        <ResetFilters active={!!search} onReset={() => setSearch('')} />
      </div>
      <Loader state={list}>
        {(rows) => {
          const shown = rows.filter((r) => matchesSearch(search, `${r.last_name} ${r.first_name}`, r.title, r.title_ru, r.groups ?? ''));
          if (!shown.length) {
            return (
              <Card>
                <Empty icon={<BookOpenCheck />} title={tab === 'pending' ? t('practice.noPending') : t('practice.noRequests')} />
              </Card>
            );
          }
          return (
            <Card>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('common.student')}</th>
                      <th>{t('common.test')}</th>
                      <th>{t('practice.used')}</th>
                      <th>{t('practice.best')}</th>
                      <th>{t('common.date')}</th>
                      <th>{t('common.status')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <div className="bold">
                            {r.last_name} {r.first_name}
                          </div>
                          {r.groups && <div className="small muted">{r.groups}</div>}
                        </td>
                        <td>
                          <div>{tr(r, 'title')}</div>
                          <div className="small muted">{sn(r.subject_name)}</div>
                        </td>
                        <td>{r.attempts_used}</td>
                        <td>
                          <PctBadge value={r.best_percentage} />
                        </td>
                        <td className="small">{f.dateTime(r.created_at)}</td>
                        <td>
                          <Badge tone={REQUEST_TONE[r.status]}>{t(`practice.status.${r.status}`)}</Badge>
                          {r.decided_by_name && <div className="small muted">{r.decided_by_name}</div>}
                        </td>
                        <td>
                          {canDecide && r.status === 'pending' && (
                            <div className="row gap-sm" style={{ justifyContent: 'flex-end' }}>
                              <Button size="sm" variant="primary" onClick={() => decide(r, true)} disabled={busy}>
                                <Check /> {t('practice.approve')}
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => decide(r, false)} disabled={busy}>
                                <X /> {t('practice.reject')}
                              </Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          );
        }}
      </Loader>
    </>
  );
}
