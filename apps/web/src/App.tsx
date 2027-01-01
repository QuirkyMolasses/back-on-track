import { lazy, Suspense, useEffect, useState } from 'react';
import { followStudyTime } from './native-app';
import type { User } from '@supabase/supabase-js';
import {
  Dumbbell,
  FlaskConical,
  Timer,
  CalendarDays,
  CalendarCheck,
  Flag,
  FolderKanban,
  LayoutDashboard,
  Menu,
  MessageCircle,
  Settings,
  Smartphone,
  X,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import {
  calculateProgress,
  todayInBerlin,
  examBufferPaces,
  weightedPace,
  habitProgramBuffer,
  habitProgramOptions,
  type Course,
  type WorkspaceConflict,
} from '../../../packages/domain/src/index';
import { cloud } from './persistence';
import { useWorkspace, WorkspaceContext } from './useWorkspace';
import { translator } from './i18n';
import { Overview } from './Overview';
import { ProjectsPage } from './ProjectsPage';
import { MobilePage } from './MobilePage';
import { AnswerRunner } from './AnswerRunner';
import { MailRunner } from './Mails';
import { DailyRoutineRunner } from './RoutineResults';
import { StatisticsPage, StatisticsToggle } from './StatisticsPage';
import { useFitness } from './useFitness';
import { PomodoroProvider } from './usePomodoro';
import { PomodoroPage, PomodoroMini } from './PomodoroPage';
import { useHabits } from './useHabits';
import { readBufferScenario } from './BufferComparison';
import { NewCourseDialog } from './NewCourseDialog';
import { ExamProgram } from './ExamProgram';
import { showTheme, useTheme } from './theme';
import { Modal, errorText, type Confirm } from './ui';
import { PrivateVaultGate } from './PrivateVault';
import {
  AccessGate,
  forgetApprovals,
  TourBanner,
  TourScope,
  useAccountAccess,
  useTour,
} from './AccessGate';
import { forgetAllDeviceKeys } from './device-key-store';
import {
  dismissAssistantNotices,
  openNotice,
  useAssistantNotices,
} from './assistant-runs';

// Pages that are not the start page load when first opened.
const CourseDetail = lazy(() =>
  import('./CourseDetail').then((module) => ({ default: module.CourseDetail })),
);
const FitnessPage = lazy(() =>
  import('./FitnessPage').then((module) => ({ default: module.FitnessPage })),
);
const HabitsPage = lazy(() =>
  import('./HabitsPage').then((module) => ({ default: module.HabitsPage })),
);
const SettingsPage = lazy(() =>
  import('./SettingsPage').then((module) => ({ default: module.SettingsPage })),
);
const ExperimentsPage = lazy(() =>
  import('./ExperimentsPage').then((module) => ({
    default: module.ExperimentsPage,
  })),
);
const AssistantPage = lazy(() =>
  import('./AssistantPage').then((module) => ({
    default: module.AssistantPage,
  })),
);

const hashPages = [
  'fitness',
  'projects',
  'exams',
  'pomodoro',
  'habits',
  'assistant',
  'mobile',
  'experiments',
  'settings',
] as const;
type Page = (typeof hashPages)[number] | 'overview';

function pageFromHash(hash: string) {
  if (hash === '' || hash === '#overview') return 'overview';
  if (hash === '#settings/ilias' || hash === '#imports') return 'settings';
  // Statistics live inside the Exams page; old links open them there.
  if (hash === '#statistics') return 'exams';
  return hashPages.find((page) => hash === `#${page}`);
}

export function App() {
  const [user, setUser] = useState<User | null | undefined>(
    cloud ? undefined : null,
  );
  const [authError, setAuthError] = useState<string | null>(null);
  useEffect(() => {
    if (!cloud) return;
    const { data } = cloud.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        forgetApprovals();
        followStudyTime(null);
        void forgetAllDeviceKeys().catch(() => {});
      }
      setUser(session?.user ?? null);
    });
    void cloud.auth
      .getSession()
      .then(({ data, error }) => {
        if (error) setAuthError(error.message);
        setUser(data.session?.user ?? null);
      })
      .catch((error: unknown) => {
        // Never leave the app on the loading screen: continue signed out.
        setAuthError(error instanceof Error ? error.message : String(error));
        setUser((current) => (current === undefined ? null : current));
      });
    return () => data.subscription.unsubscribe();
  }, []);
  if (user === undefined)
    return <main className="fatal">Back on Track · Lädt …</main>;
  return (
    <AccessGate key={user?.id ?? 'local'} user={user}>
      {(approved) => (
        // Until the account is approved the app runs signed out, read-only.
        <PrivateVaultGate key={approved?.id ?? 'local'} user={approved}>
          <PomodoroProvider
            key={approved?.id ?? 'local'}
            account={approved?.id}
          >
            <WorkspaceApp user={approved} authError={authError} />
          </PomodoroProvider>
        </PrivateVaultGate>
      )}
    </AccessGate>
  );
}
/** Remembers on this device whether the side menu is collapsed. */
const MENU_CLOSED = 'back-on-track:menu-closed';

function WorkspaceApp({
  user,
  authError,
}: {
  user: User | null;
  authError: string | null;
}) {
  const sync = useWorkspace(user?.id);
  const tour = useTour();
  const { pendingRequests } = useAccountAccess();
  const assistantNotices = useAssistantNotices();
  const { workspace, snapshot } = sync;
  // The tour never changes anything, even the browser's own copy.
  const update: typeof sync.update = tour ? () => false : sync.update;
  const [error, setError] = useState<string | null>(authError);
  const [page, setPage] = useState<Page>(
    () => pageFromHash(location.hash) ?? 'overview',
  );
  const [selected, setSelected] = useState<string | null>(
    location.hash.startsWith('#course/') ? location.hash.slice(8) : null,
  );
  const [newCourse, setNewCourse] = useState(false);
  /** The phone's bottom bar has room for four pages; the rest opens here. */
  const [moreOpen, setMoreOpen] = useState(false);
  const [menuClosed, setMenuClosed] = useState(
    () => localStorage.getItem(MENU_CLOSED) === 'true',
  );
  useEffect(() => {
    localStorage.setItem(MENU_CLOSED, String(menuClosed));
  }, [menuClosed]);
  const [confirmation, setConfirmation] = useState<{
    text: string;
    action: () => void;
  } | null>(null);
  const t = translator(workspace.preferences.locale);
  const confirm: Confirm = (text, action) => setConfirmation({ text, action });
  const updateCourse = (course: Course) =>
    update({
      ...workspace,
      courses: workspace.courses.map((c) => (c.id === course.id ? course : c)),
    });
  const theme = useTheme(workspace.preferences.theme);
  useEffect(() => {
    // Until the account is read, what was shown last stays.
    if (!sync.ready) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () =>
      showTheme(
        theme === 'system' ? (media.matches ? 'dark' : 'light') : theme,
      );
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [sync.ready, theme]);
  useEffect(() => {
    document.documentElement.lang = workspace.preferences.locale;
  }, [workspace.preferences.locale]);
  useEffect(() => {
    const listener = () => {
      setSelected(
        location.hash.startsWith('#course/') ? location.hash.slice(8) : null,
      );
      setPage((previous) => pageFromHash(location.hash) ?? previous);
    };
    window.addEventListener('hashchange', listener);
    return () => window.removeEventListener('hashchange', listener);
  }, []);
  const [today, setToday] = useState(todayInBerlin);
  useEffect(() => {
    const timer = setInterval(() => setToday(todayInBerlin()), 60000);
    return () => clearInterval(timer);
  }, []);
  const habits = useHabits(today, user?.id);
  const fitness = useFitness(user?.id);
  const [legacyProgram] = useState(() =>
    readBufferScenario('back-on-track:overview-buffer:v1', habitProgramOptions),
  );
  const overviewProgram = habits.snapshot.program ?? legacyProgram;
  useEffect(() => {
    if (habits.ready && !habits.snapshot.program)
      void habits.change({ type: 'program', program: legacyProgram }, true);
  }, [habits.ready, habits.snapshot.program, legacyProgram]); // eslint-disable-line react-hooks/exhaustive-deps
  const overviewDays = weightedPace(
    examBufferPaces(
      workspace.courses,
      today,
      habitProgramBuffer(overviewProgram),
      snapshot?.documents,
    ).rows,
  ).days;
  const behind = overviewDays !== null && overviewDays < -1e-9;
  const openCourse = (id: string) => {
    setSelected(id);
    location.hash = `course/${id}`;
  };
  const navigate = (next: Page) => {
    setSelected(null);
    setMoreOpen(false);
    // A new page starts at its top, not where the last one was left.
    if (next !== page || selected) window.scrollTo(0, 0);
    location.hash = next === 'overview' ? '' : next;
    setPage(next);
  };
  const extraPage =
    !selected &&
    !['overview', 'projects', 'pomodoro', 'assistant'].includes(page);
  const selectedCourse = workspace.courses.find((c) => c.id === selected);
  async function run(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    }
  }
  const conflictValue = (conflict: WorkspaceConflict, value: unknown) => {
    if (value === null || value === undefined) return 'Entfernen';
    if (typeof value === 'boolean') return value ? 'Ja' : 'Nein';
    if (conflict.path.at(-1) === 'completion' && typeof value === 'number')
      return `${Math.round(value * 100)} %`;
    if (typeof value === 'object') {
      const entity = value as {
        name?: string;
        title?: string;
        id?: string;
        kind?: string;
        weight?: number;
        startDate?: string;
        deadline?: string | null;
      };
      if (conflict.path[0] === 'projects' && conflict.path[2] === 'dates')
        return `${entity.startDate} · ${entity.deadline ?? t('projectNoDeadline')}`;
      if (conflict.path[0] === 'projects' && conflict.path[2] === 'links') {
        const items =
          entity.kind === 'project' ? workspace.projects : workspace.processes;
        const target = items?.find((item) => item.id === entity.id);
        return `${target?.name ?? t('projectLinkTarget')} · ${t('weight')} ${entity.weight}`;
      }
      return entity.name ?? entity.title ?? 'Gespeicherten Eintrag behalten';
    }
    return String(value);
  };
  return (
    <WorkspaceContext.Provider value={{ snapshot, refresh: sync.refresh }}>
      <div className="app-shell">
        {moreOpen && (
          <div
            className="nav-backdrop"
            aria-hidden="true"
            onClick={() => setMoreOpen(false)}
          />
        )}
        <aside className={menuClosed ? 'sidebar closed' : 'sidebar'}>
          <div className="sidebar-top">
            <a
              className="brand"
              href="#"
              onClick={() => navigate('overview')}
              aria-label="Back on Track"
            >
              <span className="brand-mark">
                <Flag size={21} />
              </span>
              <span>
                back on track<span className="brand-dot">.</span>
              </span>
            </a>
            <button
              className="icon-button menu-toggle"
              aria-label={menuClosed ? t('menuOpen') : t('menuClose')}
              aria-expanded={!menuClosed}
              title={menuClosed ? t('menuOpen') : t('menuClose')}
              onClick={() => setMenuClosed(!menuClosed)}
            >
              {menuClosed ? (
                <PanelLeftOpen size={17} />
              ) : (
                <PanelLeftClose size={17} />
              )}
            </button>
          </div>
          <nav
            aria-label="Hauptnavigation"
            className={moreOpen ? 'more-open' : undefined}
          >
            <button
              className={
                !selected && page === 'overview'
                  ? 'nav-item selected'
                  : 'nav-item'
              }
              onClick={() => navigate('overview')}
            >
              <LayoutDashboard size={18} />
              <span className="nav-label">{t('overview')}</span>
            </button>
            <button
              className={
                !selected && page === 'projects'
                  ? 'nav-item selected'
                  : 'nav-item'
              }
              aria-current={
                !selected && page === 'projects' ? 'page' : undefined
              }
              aria-label={t('projects')}
              onClick={() => navigate('projects')}
            >
              <FolderKanban size={18} />
              <span className="nav-label">{t('projects')}</span>
            </button>
            <button
              className={
                !selected && page === 'exams'
                  ? 'nav-item nav-extra selected'
                  : 'nav-item nav-extra'
              }
              onClick={() => navigate('exams')}
            >
              <CalendarDays size={18} />
              <span className="nav-label">{t('exams')}</span>
            </button>
            <button
              className={
                !selected && page === 'pomodoro'
                  ? 'nav-item selected'
                  : 'nav-item'
              }
              onClick={() => navigate('pomodoro')}
            >
              <Timer size={18} />
              <span className="nav-label">Pomodoro</span>
            </button>
            <button
              className={
                !selected && page === 'habits'
                  ? 'nav-item nav-extra selected'
                  : 'nav-item nav-extra'
              }
              onClick={() => navigate('habits')}
            >
              <CalendarCheck size={18} />
              <span className="nav-label">{t('habits')}</span>
            </button>
            <button
              className={
                !selected && page === 'fitness'
                  ? 'nav-item nav-extra selected'
                  : 'nav-item nav-extra'
              }
              onClick={() => navigate('fitness')}
            >
              <Dumbbell size={18} />
              <span className="nav-label">Fitness</span>
            </button>
            <button
              className={
                !selected && page === 'assistant'
                  ? 'nav-item selected'
                  : 'nav-item'
              }
              aria-current={
                !selected && page === 'assistant' ? 'page' : undefined
              }
              aria-label={t('assistant')}
              onClick={() => navigate('assistant')}
            >
              <MessageCircle size={18} />
              <span className="nav-label">{t('assistant')}</span>
            </button>
            <button
              className={
                !selected && page === 'mobile'
                  ? 'nav-item nav-extra selected'
                  : 'nav-item nav-extra'
              }
              onClick={() => navigate('mobile')}
            >
              <Smartphone size={18} />
              <span className="nav-label">{t('mobile')}</span>
            </button>
            <button
              className={
                !selected && page === 'experiments'
                  ? 'nav-item nav-extra selected'
                  : 'nav-item nav-extra'
              }
              onClick={() => navigate('experiments')}
            >
              <FlaskConical size={18} />
              <span className="nav-label">{t('experiments')}</span>
            </button>
            <button
              className={
                !selected && page === 'settings'
                  ? 'nav-item nav-extra selected'
                  : 'nav-item nav-extra'
              }
              onClick={() => navigate('settings')}
            >
              <Settings size={18} />
              <span className="nav-label">{t('settings')}</span>
            </button>
            <button
              className={
                extraPage ? 'nav-item nav-more selected' : 'nav-item nav-more'
              }
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen(!moreOpen)}
            >
              <Menu size={18} />
              <span className="nav-label">{t('navMore')}</span>
            </button>
          </nav>
          <div className="sidebar-bottom">
            <TourScope>
              <PomodoroMini t={t} />
            </TourScope>
            <button className="account" onClick={() => navigate('settings')}>
              <span className="avatar">
                {user?.email?.[0]?.toUpperCase() ?? 'B'}
              </span>
              <span>
                <strong>{user?.email ?? 'Back on Track'}</strong>
                <small>
                  {user ? t('cloud') : tour ? t('tourBadge') : t('localOnly')}
                </small>
              </span>
              <Settings size={15} />
            </button>
          </div>
        </aside>
        <div className="main-shell">
          <main
            className={
              !selected && page === 'assistant' ? 'assistant-main' : undefined
            }
          >
            <DailyRoutineRunner
              projects={workspace.projects ?? []}
              today={today}
              t={t}
            />
            <MailRunner
              projects={workspace.projects ?? []}
              today={today}
              t={t}
            />
            <AnswerRunner workspace={workspace} today={today} t={t} />
            <TourBanner t={t} />
            {pendingRequests > 0 && page !== 'settings' && (
              <div className="alert" role="status">
                {t('accessRequestsWaiting').replace(
                  '{count}',
                  String(pendingRequests),
                )}
                <button
                  className="secondary"
                  onClick={() => navigate('settings')}
                >
                  {t('accessReview')}
                </button>
              </div>
            )}
            {assistantNotices.map((notice) => (
              <div
                key={notice.chatId}
                className={`alert ${notice.ok ? 'success' : 'warning'} assistant-notice`}
                role="status"
              >
                {t(
                  notice.ok ? 'assistantAnswerReady' : 'assistantAnswerFailed',
                ).replace('{scope}', notice.scopeName)}
                <div className="button-row">
                  <button
                    className="secondary"
                    onClick={() => {
                      openNotice(notice);
                      navigate('assistant');
                    }}
                  >
                    {t('assistantOpen')}
                  </button>
                  <button
                    className="icon-button"
                    aria-label={t('close')}
                    onClick={dismissAssistantNotices}
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>
            ))}
            <TourScope>
              {/* Screen readers always hear the save state; it is only shown
                on screen when something needs the user's attention. */}
              <p
                className={
                  sync.statusProblem ? 'alert warning sync-status' : 'sr-only'
                }
                role="status"
                aria-live="polite"
              >
                {sync.status}
              </p>
              {(error || sync.error) && (
                <div className="alert error" role="alert">
                  {error || sync.error}
                  <button
                    className="icon-button"
                    aria-label={t('close')}
                    onClick={() => {
                      setError(null);
                      sync.setError(null);
                    }}
                  >
                    <X size={16} />
                  </button>
                </div>
              )}
              <Suspense fallback={<p role="status">…</p>}>
                {selected && !selectedCourse ? (
                  <div className="empty-state">
                    <h1>Kurs nicht gefunden</h1>
                    <button onClick={() => navigate('overview')}>
                      {t('back')}
                    </button>
                  </div>
                ) : selectedCourse ? (
                  <CourseDetail
                    key={selectedCourse.id}
                    course={selectedCourse}
                    account={user?.id}
                    onSettings={() => navigate('settings')}
                    update={updateCourse}
                    today={today}
                    t={t}
                    locale={workspace.preferences.locale}
                    confirm={confirm}
                    onBack={() => navigate('overview')}
                    onDelete={() =>
                      confirm(t('deleteCourse'), () => {
                        update({
                          ...workspace,
                          courses: workspace.courses.filter(
                            (c) => c.id !== selectedCourse.id,
                          ),
                        });
                        navigate('overview');
                      })
                    }
                  />
                ) : page === 'overview' ? (
                  <Overview
                    workspace={workspace}
                    today={today}
                    t={t}
                    openCourse={openCourse}
                    onNewCourse={() => setNewCourse(true)}
                    program={overviewProgram}
                    habits={habits}
                    fitness={fitness}
                    programReady={habits.ready}
                    onProgramChange={(program) =>
                      void habits.change({ type: 'program', program })
                    }
                  />
                ) : page === 'projects' ? (
                  <ProjectsPage
                    workspace={workspace}
                    fitness={fitness}
                    save={update}
                    today={today}
                    locale={workspace.preferences.locale}
                    t={t}
                    ready={sync.ready}
                    account={user?.id}
                    onSettings={() => navigate('settings')}
                    confirm={confirm}
                  />
                ) : page === 'exams' ? (
                  <>
                    <ExamProgram
                      courses={workspace.courses}
                      today={today}
                      locale={workspace.preferences.locale}
                      t={t}
                      onOpenCourse={openCourse}
                      onUpdateCourse={updateCourse}
                      onNewCourse={() => setNewCourse(true)}
                    />
                    <StatisticsToggle t={t}>
                      <StatisticsPage
                        workspace={workspace}
                        today={today}
                        account={user?.id}
                        revision={snapshot?.revision}
                        t={t}
                      />
                    </StatisticsToggle>
                  </>
                ) : page === 'fitness' ? (
                  <FitnessPage
                    key={user?.id ?? 'local'}
                    store={fitness}
                    account={user?.id}
                    locale={workspace.preferences.locale}
                    t={t}
                  />
                ) : page === 'mobile' ? (
                  <MobilePage locale={workspace.preferences.locale} t={t} />
                ) : page === 'experiments' ? (
                  <ExperimentsPage
                    projects={workspace.projects ?? []}
                    courses={workspace.courses}
                    today={today}
                    confirm={confirm}
                    onSettings={() => navigate('settings')}
                    locale={workspace.preferences.locale}
                    t={t}
                  />
                ) : page === 'pomodoro' ? (
                  <PomodoroPage t={t} />
                ) : page === 'assistant' ? (
                  <AssistantPage
                    account={user?.id}
                    workspace={workspace}
                    today={today}
                    onCreateProject={(project) =>
                      update({
                        ...workspace,
                        projects: [...(workspace.projects ?? []), project],
                      })
                    }
                    onSettings={() => navigate('settings')}
                    t={t}
                    confirm={confirm}
                  />
                ) : page === 'habits' ? (
                  <HabitsPage
                    key={user?.id ?? 'local'}
                    today={today}
                    locale={workspace.preferences.locale}
                    account={user?.id}
                    store={habits}
                    behind={behind}
                    t={t}
                    confirm={confirm}
                  />
                ) : (
                  <SettingsPage
                    workspace={workspace}
                    update={update}
                    user={user}
                    status={sync.status}
                    run={run}
                    onRefresh={() => void sync.refresh()}
                    t={t}
                    confirm={confirm}
                  />
                )}
              </Suspense>
              {snapshot?.conflicts.map((conflict) => (
                <section className="panel" key={conflict.id}>
                  <h2>Welche Änderung möchtest du behalten?</h2>
                  <p>
                    {(conflict.path[0] === 'projects'
                      ? workspace.projects
                      : conflict.path[0] === 'processes'
                        ? workspace.processes
                        : workspace.courses
                    )?.find((item) => item.id === conflict.path[1])?.name ??
                      'Einstellung'}{' '}
                    ·{' '}
                    {conflict.path[2] === 'links'
                      ? t('projectLinks')
                      : conflict.path[0] === 'processes' && conflict.path[3]
                        ? conflict.path[3]
                        : ((
                            {
                              completion: 'Fortschritt',
                              title: 'Titel',
                              name: 'Name',
                              examDate: 'Prüfungstermin',
                              relevant: 'In Planung berücksichtigen',
                              weight: 'Gewichtung',
                            } as Record<string, string>
                          )[conflict.path.at(-1)!] ?? 'Kursangabe')}
                  </p>
                  <div className="button-row">
                    <button
                      onClick={() => void sync.resolve(conflict.id, 'local')}
                    >
                      Meine Änderung: {conflictValue(conflict, conflict.local)}
                    </button>
                    <button
                      onClick={() => void sync.resolve(conflict.id, 'remote')}
                    >
                      Andere Änderung:{' '}
                      {conflictValue(conflict, conflict.remote)}
                    </button>
                  </div>
                </section>
              ))}
              {page === 'overview' && !selected && (
                <details className="overview-archive">
                  <summary>
                    {t('archivedCourses')} ({snapshot?.archive.length ?? 0})
                  </summary>
                  <p>
                    {snapshot?.archive.length
                      ? t('archivedCoursesHint')
                      : t('archivedCoursesEmpty')}
                  </p>
                  {snapshot?.archive.map(({ course }) => (
                    <details key={course.id}>
                      <summary>
                        {course.name} ·{' '}
                        {Math.round(
                          (calculateProgress(course, today, snapshot?.documents)
                            .actual ?? 0) * 100,
                        )}{' '}
                        %
                      </summary>
                      <ul>
                        {course.items.map((item) => (
                          <li key={item.id}>
                            {item.title} · {Math.round(item.completion * 100)} %
                          </li>
                        ))}
                      </ul>
                      {snapshot.documents
                        .filter((d) => d.courseId === course.id)
                        .map((d) => (
                          <p key={d.id}>
                            <a href={d.url} target="_blank" rel="noreferrer">
                              {d.title}
                            </a>
                          </p>
                        ))}
                    </details>
                  ))}
                </details>
              )}
              <footer className="page-footer">
                <span>back on track.</span>
                <span>{t('datePolicy')}</span>
              </footer>
            </TourScope>
          </main>
        </div>
        {newCourse && (
          <NewCourseDialog
            today={today}
            t={t}
            onClose={() => setNewCourse(false)}
            onCreate={(course) => {
              update({ ...workspace, courses: [...workspace.courses, course] });
              setNewCourse(false);
              openCourse(course.id);
            }}
          />
        )}
        {confirmation && (
          <Modal title={t('review')} onClose={() => setConfirmation(null)}>
            <p>{confirmation.text}</p>
            <div className="modal-actions">
              <button
                className="secondary"
                onClick={() => setConfirmation(null)}
              >
                {t('cancel')}
              </button>
              <button
                className="primary"
                onClick={() => {
                  confirmation.action();
                  setConfirmation(null);
                }}
              >
                {workspace.preferences.locale === 'de'
                  ? 'Bestätigen'
                  : 'Confirm'}
              </button>
            </div>
          </Modal>
        )}
      </div>
    </WorkspaceContext.Provider>
  );
}
