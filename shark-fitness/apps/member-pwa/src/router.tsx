import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
} from '@tanstack/react-router';
import { AppHeader, BottomNav, SkipLink } from './ui/shell';
import { OfflineBanner } from './ui/OfflineBanner';
import { UpdateBar } from './ui/UpdateBar';
import { useActiveBranch, useSession } from './lib/store';

// Sign-in stays in the entry chunk. It is the first screen an unauthenticated
// visitor sees, so making them wait on a second request to render it would
// trade a smaller bundle for a slower first paint on the one path everybody
// hits. Every screen behind the session gate is fetched on demand instead,
// and `defaultPreload: 'intent'` warms the chunk as soon as a tab is hovered
// or touched, so navigation still feels immediate.
import SignInScreen from './screens/SignIn';
import { RecoveryScreen } from './ui/ErrorBoundary';
import { LicenceGate } from './ui/NotLicensed';
import { APP_BASE, openingScreen } from './lib/paths';
import { useT } from './lib/i18n';

const loadHome = () => import('./screens/Home');
const loadPass = () => import('./screens/Pass');
const loadWorkout = () => import('./screens/Workout');
const loadBook = () => import('./screens/Book');

/**
 * The screens a member most often opens straight from a link or the home
 * screen icon. Their chunk is otherwise requested only once the router has
 * matched the URL, after the main chunk has run: starting it at boot puts the
 * two downloads side by side (S08; Lighthouse had Book and Workout at 83).
 */
const OPENING_SCREENS: Array<[RegExp, () => Promise<unknown>]> = [
  [/^\/$/, loadHome],
  [/^\/pass\/?$/, loadPass],
  [/^\/book\/?$/, loadBook],
  [/^\/workout\/?$/, loadWorkout],
];

/** Starts the chunk of the screen this URL opens, if it is one of the above. Never throws. */
export function preloadOpeningScreen(pathname: string): void {
  const load = openingScreen(pathname, OPENING_SCREENS);
  if (load) void load().catch(() => undefined);
}

const HomeScreen = lazyRouteComponent(loadHome);
const PassScreen = lazyRouteComponent(loadPass);
const TrainScreen = lazyRouteComponent(() => import('./screens/Train'));
const WorkoutScreen = lazyRouteComponent(loadWorkout);
const SummaryScreen = lazyRouteComponent(() => import('./screens/Summary'));
const ExerciseScreen = lazyRouteComponent(() => import('./screens/Exercise'));
const BookScreen = lazyRouteComponent(loadBook);
const PtScreen = lazyRouteComponent(() => import('./screens/Pt'));
const ProgressScreen = lazyRouteComponent(() => import('./screens/Progress'));
const HabitsScreen = lazyRouteComponent(() => import('./screens/Habits'));
const PackScreen = lazyRouteComponent(() => import('./screens/Pack'));
const ChallengeScreen = lazyRouteComponent(() => import('./screens/Challenge'));
const MessagesScreen = lazyRouteComponent(() => import('./screens/Messages'));
const ConversationScreen = lazyRouteComponent(() => import('./screens/Conversation'));
const NewMessageScreen = lazyRouteComponent(() => import('./screens/NewMessage'));
const BillingScreen = lazyRouteComponent(() => import('./screens/Billing'));
const PauseScreen = lazyRouteComponent(() => import('./screens/membership/Pause'));
const TransferScreen = lazyRouteComponent(() => import('./screens/membership/Transfer'));
const CreditNotesScreen = lazyRouteComponent(() => import('./screens/membership/CreditNotes'));
const FamilyScreen = lazyRouteComponent(() => import('./screens/membership/Family'));
const AutopayScreen = lazyRouteComponent(() => import('./screens/membership/Autopay'));
const LibraryScreen = lazyRouteComponent(() => import('./screens/Library'));
const ProfileScreen = lazyRouteComponent(() => import('./screens/Profile'));
const NotificationsScreen = lazyRouteComponent(() => import('./screens/Notifications'));
const HelpScreen = lazyRouteComponent(() => import('./screens/Help'));
// S08 community and data: each its own lazy, online-only chunk (vite.config.ts).
const BoardScreen = lazyRouteComponent(() => import('./screens/Board'));
const LeaderboardsScreen = lazyRouteComponent(() => import('./screens/Leaderboards'));
const WearablesScreen = lazyRouteComponent(() => import('./screens/Wearables'));
const PrivacyScreen = lazyRouteComponent(() => import('./screens/Privacy'));
const NotificationPreferencesScreen = lazyRouteComponent(() => import('./screens/NotificationPreferences'));

/** Shown while a route chunk is in flight. Mirrors the boot splash so a slow
 *  network looks like the app loading, not the app breaking. */
function RoutePending() {
  const t = useT();
  return (
    <div className="grid min-h-[40vh] place-items-center">
      <span
        aria-hidden="true"
        className="h-1.5 w-16"
        style={{ background: 'repeating-linear-gradient(90deg, var(--sf-sonar) 0 2px, transparent 2px 6px)' }}
      />
      <span className="sr-only">{t('shell.loading')}</span>
    </div>
  );
}

/* The chrome the tabbed screens share. Full-screen surfaces — the workout
   logger, the entry pass — deliberately sit outside it so nothing competes
   with logging a set or getting through a door. */
function TabLayout() {
  const branch = useActiveBranch();
  return (
    <>
      <AppHeader branchName={branch?.name ?? 'Shark Fitness'} />
      <OfflineBanner />
      <UpdateBar />
      <LicenceGate>
        <Outlet />
      </LicenceGate>
      <BottomNav />
    </>
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <div className="sf-device">
      <SkipLink />
      <Outlet />
    </div>
  ),
});

/** Everything below this gate needs a session. */
function requireSession(): void {
  if (useSession.getState().status === 'signed-out') {
    // Keep an activation or recovery fragment: a link to /app/#activationId=…
    // (or one forwarded from the website's /) must reach the sign-in screen
    // with its one-time token intact.
    const hash = window.location.hash.slice(1);
    throw redirect({ to: '/sign-in', ...(/(?:^|&)(?:activationId|recoveryId)=/.test(hash) ? { hash } : {}) });
  }
}

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-in',
  component: SignInScreen,
});

const tabsRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'tabs',
  beforeLoad: requireSession,
  component: TabLayout,
});

const bareRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'bare',
  beforeLoad: requireSession,
  component: () => (
    <LicenceGate fullPage>
      <Outlet />
    </LicenceGate>
  ),
});

const homeRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/', component: HomeScreen });
const trainRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/train', component: TrainScreen });
const exerciseRoute = createRoute({
  getParentRoute: () => tabsRoute,
  path: '/train/exercise/$exerciseId',
  component: ExerciseScreen,
});
const progressRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/progress', component: ProgressScreen });
const packRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/pack', component: PackScreen });
const challengeRoute = createRoute({
  getParentRoute: () => tabsRoute,
  path: '/pack/challenge/$challengeId',
  component: ChallengeScreen,
});
const bookRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/book', component: BookScreen });
// S07: personal training (the pt licence gates it, lib/modules.ts).
const ptRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/pt', component: PtScreen });
const habitsRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/habits', component: HabitsScreen });
const messagesRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/messages', component: MessagesScreen });
const newMessageRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/messages/new', component: NewMessageScreen });
const conversationRoute = createRoute({
  getParentRoute: () => tabsRoute,
  path: '/messages/$conversationId',
  component: ConversationScreen,
});
const billingRoute = createRoute({
  getParentRoute: () => tabsRoute,
  path: '/billing',
  component: BillingScreen,
  // `plan=<productId>`: the public website's "Buy or renew in the app" link
  // (P03) opens the plan sheet with that plan chosen (P02's purchase flow).
  validateSearch: (search: Record<string, unknown>): { plan?: string } =>
    typeof search.plan === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(search.plan) ? { plan: search.plan } : {},
});
// S04: the member's own membership changes, under /billing so the billing
// licence gates them with the rest of billing (moduleForMemberRoute).
const pauseRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/billing/pause', component: PauseScreen });
const transferRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/billing/transfer', component: TransferScreen });
const creditNotesRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/billing/credit-notes', component: CreditNotesScreen });
const familyRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/billing/family', component: FamilyScreen });
const autopayRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/billing/autopay', component: AutopayScreen });
const libraryRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/library', component: LibraryScreen });
const profileRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/profile', component: ProfileScreen });
const notificationsRoute = createRoute({
  getParentRoute: () => tabsRoute,
  path: '/notifications',
  component: NotificationsScreen,
});

const helpRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/help', component: HelpScreen });
// S08: the gym board and leaderboards sit under /pack (engagement licence),
// steps and sleep under /progress (training); the privacy centre and
// notification settings are core (moduleForMemberRoute).
const boardRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/pack/board', component: BoardScreen });
const leaderboardsRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/pack/leaderboards', component: LeaderboardsScreen });
const wearablesRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/progress/wearables', component: WearablesScreen });
const privacyRoute = createRoute({ getParentRoute: () => tabsRoute, path: '/privacy', component: PrivacyScreen });
const notificationPreferencesRoute = createRoute({
  getParentRoute: () => tabsRoute,
  path: '/notifications/preferences',
  component: NotificationPreferencesScreen,
});

const passRoute = createRoute({ getParentRoute: () => bareRoute, path: '/pass', component: PassScreen });
const workoutRoute = createRoute({
  getParentRoute: () => bareRoute,
  path: '/workout',
  component: WorkoutScreen,
  // `mode=freestyle`: build a session from the library instead of today's plan (P05).
  validateSearch: (search: Record<string, unknown>): { mode?: 'freestyle' } => (search.mode === 'freestyle' ? { mode: 'freestyle' } : {}),
});
const summaryRoute = createRoute({
  getParentRoute: () => bareRoute,
  path: '/workout/summary/$workoutId',
  component: SummaryScreen,
});

const routeTree = rootRoute.addChildren([
  signInRoute,
  tabsRoute.addChildren([
    homeRoute,
    trainRoute,
    exerciseRoute,
    progressRoute,
    packRoute,
    challengeRoute,
    bookRoute,
    ptRoute,
    habitsRoute,
    messagesRoute,
    newMessageRoute,
    conversationRoute,
    billingRoute,
    pauseRoute,
    transferRoute,
    creditNotesRoute,
    familyRoute,
    autopayRoute,
    libraryRoute,
    profileRoute,
    notificationsRoute,
    helpRoute,
    boardRoute,
    leaderboardsRoute,
    wearablesRoute,
    privacyRoute,
    notificationPreferencesRoute,
  ]),
  bareRoute.addChildren([passRoute, workoutRoute, summaryRoute]),
]);

export const router = createRouter({
  routeTree,
  // Served under /app/ (lib/paths.ts APP_BASE, vite.config.ts base). Route
  // paths stay '/', '/book', …; links and the address bar carry the prefix.
  basepath: APP_BASE,
  defaultPreload: 'intent',
  defaultPendingComponent: RoutePending,
  // A screen that throws while rendering or loading shows the recovery panel
  // in place of that screen; see ui/ErrorBoundary.
  defaultErrorComponent: ({ error }) => <RecoveryScreen error={error} />,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
