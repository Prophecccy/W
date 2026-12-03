import { ComponentType, ReactNode, Suspense, lazy } from "react";
import { createBrowserRouter, Navigate } from "react-router-dom";
import { AuthGuard } from "../features/auth/components/AuthGuard";
import { isTauri } from "../shared/utils/tauri";

function lazyElement<T extends Record<string, unknown>>(
  loader: () => Promise<T>,
  exportName: keyof T
) {
  const LazyComponent = lazy(async () => {
    const mod = await loader();
    return { default: mod[exportName] as ComponentType<Record<string, never>> };
  });
  return (
    <Suspense fallback={null}>
      <LazyComponent />
    </Suspense>
  );
}

/**
 * Prevents web/mobile browsers from navigating to desktop-only Tauri sub-window routes.
 */
function DesktopOnlyGuard({ children }: { children: ReactNode }) {
  if (!isTauri()) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

export const router = createBrowserRouter([
  {
    path: "/login",
    element: lazyElement(() => import("../features/auth/components/LoginPage"), "LoginPage"),
  },
  {
    path: "/oauth-complete",
    element: <Navigate to="/" replace />,
  },
  {
    path: "/sticky-canvas",
    element: (
      <DesktopOnlyGuard>
        <AuthGuard>
          {lazyElement(() => import("../features/sticky-notes/components/StickyCanvas"), "StickyCanvas")}
        </AuthGuard>
      </DesktopOnlyGuard>
    ),
  },
  {
    path: "/widget",
    element: (
      <DesktopOnlyGuard>
        <AuthGuard>
          {lazyElement(() => import("../features/widget/components/WidgetApp"), "WidgetApp")}
        </AuthGuard>
      </DesktopOnlyGuard>
    ),
  },
  {
    path: "/block-overlay",
    element: (
      <DesktopOnlyGuard>
        {lazyElement(() => import("../features/lockdown/components/BlockOverlay"), "BlockOverlay")}
      </DesktopOnlyGuard>
    ),
  },
  {
    path: "/tray-menu",
    element: (
      <DesktopOnlyGuard>
        {lazyElement(() => import("../features/tray/components/TrayMenuPage"), "TrayMenuPage")}
      </DesktopOnlyGuard>
    ),
  },
  {
    path: "/todo-creator",
    element: (
      <DesktopOnlyGuard>
        <AuthGuard>
          {lazyElement(() => import("../features/todos/components/TodoCreatorPage"), "TodoCreatorPage")}
        </AuthGuard>
      </DesktopOnlyGuard>
    ),
  },
  {
    path: "/",
    element: (
      <AuthGuard>
        {lazyElement(() => import("./Layout"), "Layout")}
      </AuthGuard>
    ),
    children: [
      {
        index: true,
        element: lazyElement(() => import("../features/dashboard/components/DashboardPage"), "DashboardPage"),
      },
      {
        path: "habits",
        element: lazyElement(() => import("../features/habits/components/HabitsPage"), "HabitsPage"),
      },
      {
        path: "todos",
        element: lazyElement(() => import("../features/todos/components/TodosPage"), "TodosPage"),
      },
      {
        path: "analytics",
        element: lazyElement(() => import("../features/analytics/components/AnalyticsPage"), "AnalyticsPage"),
      },
      {
        path: "logbook",
        element: lazyElement(() => import("../features/logs/components/LogbookPage"), "LogbookPage"),
      },
      {
        path: "settings",
        element: lazyElement(() => import("../features/settings/components/SettingsPage"), "SettingsPage"),
      },
      {
        path: "lockdown",
        element: lazyElement(() => import("../features/lockdown/components/LockdownPage"), "LockdownPage"),
      },
      {
        path: "manual",
        element: lazyElement(() => import("../features/manual"), "ManualPage"),
      },
    ],
  },
  {
    path: "*",
    element: <Navigate to="/" replace />,
  },
]);
