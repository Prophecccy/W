import { useAuthContext } from "../../auth/context";
import { LogOut, User as UserIcon, AlertTriangle } from "lucide-react";
import { GoogleDriveIcon } from "../../../shared/components/GoogleDriveIcon/GoogleDriveIcon";
import { HoldToConfirmButton } from "../../../shared/components/HoldToConfirmButton/HoldToConfirmButton";
import { ProgressActionButton } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { CheckmarkDraw } from "../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import { useUserStore } from "../../../shared/stores/userStore";

function formatAuthErrorHint(rawError: string): string {
  const lower = rawError.toLowerCase();
  if (lower.includes("popup")) return "Allow browser popups for this app and retry sign-in.";
  if (lower.includes("network") || lower.includes("fetch") || lower.includes("offline")) {
    return "Check your internet connection or VPN, then retry.";
  }
  if (lower.includes("expired") || lower.includes("token") || lower.includes("401")) {
    return "Re-link Google Drive below to issue a fresh session token.";
  }
  if (lower.includes("cancel") || lower.includes("closed")) {
    return "Complete the Google consent screen in the popup window.";
  }
  return "Retry Google Drive sign-in, or restart the app if the error persists.";
}

export function AccountSection() {
  const { user, signIn, signOut, error, signingIn, clearError, isDriveLinked, isDriveSessionExpired } = useAuthContext();
  const { userDoc } = useUserStore();
  const needsDriveReauth = Boolean(user?.email && (!isDriveLinked || isDriveSessionExpired));

  return (
    <div className="settings-section" id="settings-account">
      <h2 className="settings-section__header t-label">[ ACCOUNT & STORAGE ]</h2>

      <div className="settings-section__content">
        <div className="settings-account">
          <div className="settings-account__avatar">
            {user?.photoURL ? (
              <img
                src={user.photoURL}
                alt="Profile"
                className="settings-account__photo"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="settings-account__photo-placeholder">
                <UserIcon size={24} strokeWidth={1.5} />
              </div>
            )}
          </div>

          <div className="settings-account__info">
            <p className="t-body">{user?.displayName || (user?.email ? "Authenticated User" : "Dev User")}</p>
            <p className="t-meta">{user?.email || "Offline / Mock Account"}</p>
            {userDoc && (
              <p className="t-meta" style={{ marginTop: 4, color: "var(--text-muted)" }}>
                MEMBER SINCE {new Date(userDoc.createdAt).toLocaleDateString("en-US", { month: "short", year: "numeric" }).toUpperCase()}
              </p>
            )}
          </div>
        </div>

        <HoldToConfirmButton
          variant="danger"
          className="settings-btn settings-btn--danger"
          holdingLabel="HOLD TO DISCONNECT..."
          ariaLabel="Hold to sign out and disconnect Google Drive sync"
          onConfirm={async () => {
            await signOut();
          }}
        >
          <LogOut size={12} strokeWidth={2} />
          <span>[ SIGN OUT / DISCONNECT ]</span>
        </HoldToConfirmButton>
        <p className="t-meta prose-measure" style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "-4px" }}>
          Hold briefly to disconnect Google Drive sync, clear local session cache, and return to sign-in.
        </p>

        <hr className="settings-divider" />

        <div className="settings-row">
          <div className="settings-row__label">
            <div>
              <span className="t-meta" style={{ letterSpacing: "1px", fontWeight: 500 }}>SOVEREIGN CLOUD SYNC</span>
              <span className="t-meta prose-measure" style={{ fontSize: "11px", color: needsDriveReauth ? "var(--strike-red)" : "var(--text-muted)", marginTop: "2px", display: "block" }}>
                {needsDriveReauth
                  ? "Google Drive session expired or needs re-authentication. Re-link to resume cloud synchronization."
                  : user?.email
                  ? `Directly locked & mirrored to ${user.email}'s personal Google Drive container.`
                  : "Offline development mode. Cloud sync is disabled."}
              </span>
            </div>
          </div>
          <div className="settings-row__action">
            {needsDriveReauth ? (
              <ProgressActionButton
                className="settings-btn"
                state={signingIn ? "busy" : "idle"}
                busyLabel="[ CONNECTING... ]"
                onClick={signIn}
                title="Sign in with Google and re-link your Drive container"
              >
                <GoogleDriveIcon size={12} />
                <span>[ RE-LINK GOOGLE DRIVE ]</span>
              </ProgressActionButton>
            ) : user?.email ? (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "#4ade80" }}>
                <CheckmarkDraw size={15} withCircle pulse color="#4ade80" />
                <GoogleDriveIcon size={14} />
                <span className="t-meta" style={{ color: "#4ade80", fontWeight: 600 }}>[ CONNECTED & LOCKED ]</span>
              </div>
            ) : (
              <ProgressActionButton
                className="settings-btn"
                state={signingIn ? "busy" : "idle"}
                busyLabel="[ CONNECTING... ]"
                onClick={signIn}
              >
                <GoogleDriveIcon size={12} />
                <span>[ SIGN IN WITH GOOGLE ]</span>
              </ProgressActionButton>
            )}
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="t-meta"
            style={{
              marginTop: "12px",
              color: "var(--strike-red)",
              border: "1px solid rgba(232, 115, 108, 0.45)",
              background: "rgba(232, 115, 108, 0.06)",
              borderRadius: "6px",
              padding: "10px 12px",
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: "12px",
              fontFamily: "var(--font-mono, monospace)",
            }}
          >
            <div style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: "1px" }} aria-hidden="true" />
              <div>
                <div>ERROR: {error.toUpperCase()}</div>
                <div style={{ color: "var(--text-secondary)", marginTop: "4px", fontSize: "11px" }}>
                  FIX: {formatAuthErrorHint(error)}
                </div>
              </div>
            </div>
            <button
              type="button"
              className="settings-btn"
              onClick={clearError}
              style={{ padding: "4px 8px", flexShrink: 0 }}
            >
              [ DISMISS ]
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

