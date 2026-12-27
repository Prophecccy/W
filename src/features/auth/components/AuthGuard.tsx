import { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuthContext } from "../context";
import { SkeletonCard } from "../../../shared/components/Skeleton/Skeleton";

const TRANSPARENT_ROUTES = ["/sticky-canvas", "/widget", "/alarm-popup", "/todo-creator"];

export function AuthGuard({ children }: { children: ReactNode }) {
  const { user, loading, signingIn } = useAuthContext();
  const location = useLocation();
  const normalizedPath = location.pathname.replace(/\/+$/, "") || "/";
  const isTransparentWindow = TRANSPARENT_ROUTES.includes(normalizedPath);

  const isPendingOAuth = location.pathname === "/oauth-complete" || signingIn;

  if (loading || (!user && isPendingOAuth)) {
    // For transparent windows, show nothing (invisible) while auth loads
    if (isTransparentWindow) {
      return <div style={{ background: "transparent" }} />;
    }
    return (
      <div
        role="status"
        aria-live="polite"
        style={{
          height: "100dvh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: "14px",
          padding: "24px",
        }}
      >
        <div style={{ width: "100%", maxWidth: "360px" }}>
          <SkeletonCard rows={2} height={96} />
        </div>
        <span className="t-meta">
          {isPendingOAuth ? "AUTHENTICATING CREDENTIALS..." : "LOADING APP..."}
        </span>
      </div>
    );
  }

  if (!user) {
    // Transparent windows can't show login — just render empty
    if (isTransparentWindow) {
      return <div style={{ background: "transparent" }} />;
    }
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <>{children}</>;
}

