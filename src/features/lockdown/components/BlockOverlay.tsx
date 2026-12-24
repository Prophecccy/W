// ─── Block Overlay ───────────────────────────────────────────────
// Rendered inside the transparent `block-overlay` Tauri window.
// Displays an ACCESS DENIED screen over banned apps with a Close
// button that kills the banned process and dismisses the overlay.

import { useState, useEffect, useCallback, useRef } from "react";
import { motion } from "framer-motion";
import { X, AlertTriangle } from "lucide-react";
import { LockdownLogo } from "./LockdownLogo";
import { TextDecode } from "../../../shared/components/TextDecode/TextDecode";
import { ProgressActionButton, type ProgressActionState } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { MASK_REVEAL_VARIANTS } from "../../../shared/constants/motion";
import "./BlockOverlay.css";

interface BlockInfo {
  app_title: string;
  matched_rule: string;
  pid: number;
  hwnd?: number;
  is_browser?: boolean;
}

export function BlockOverlay() {
  const [blockInfo, setBlockInfo] = useState<BlockInfo | null>(null);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [closeState, setCloseState] = useState<ProgressActionState>("idle");
  const lastCloseTimeRef = useRef<number>(0);

  useEffect(() => {
    let active = true;
    let unsubs: Array<() => void> = [];

    async function setup() {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (!active) return;

        const unsubBlock = await listen<BlockInfo>("lockdown-block", (event) => {
          if (!active) return;
          // Cooldown guard: suppress block events within 2500ms of closing a tab
          if (Date.now() - lastCloseTimeRef.current < 2500) {
            return;
          }
          setBlockInfo({
            app_title: event.payload.app_title,
            matched_rule: event.payload.matched_rule,
            pid: event.payload.pid,
            hwnd: event.payload.hwnd,
            is_browser: event.payload.is_browser,
          });
          setClosing(false);
          setCloseError(null);
          setCloseState("idle");
        });

        const clearBlock = () => {
          if (!active) return;
          setBlockInfo(null);
          setClosing(false);
          setCloseError(null);
          setCloseState("idle");
        };

        const unsubUnblock = await listen("lockdown-unblock", clearBlock);
        const unsubExpired = await listen("lockdown-expired", clearBlock);

        if (active) {
          unsubs = [unsubBlock, unsubUnblock, unsubExpired];
        } else {
          unsubBlock();
          unsubUnblock();
          unsubExpired();
        }
      } catch {
        // Not running in Tauri event context
      }
    }

    setup();
    return () => {
      active = false;
      unsubs.forEach((unsub) => {
        try {
          unsub();
        } catch {
          /* ignore listener cleanup error */
        }
      });
    };
  }, []);

  const handleClose = useCallback(async () => {
    if (!blockInfo || closing) return;
    const targetPid = blockInfo.pid;
    const targetHwnd = blockInfo.hwnd;
    const isBrowser = blockInfo.is_browser;

    // Immediately disable button and stamp closure time
    setClosing(true);
    setCloseError(null);
    setCloseState("busy");
    lastCloseTimeRef.current = Date.now();

    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const { getCurrentWindow } = await import("@tauri-apps/api/window");

      // 1. Hide this overlay window first so the underlying app or browser can receive focus
      const win = getCurrentWindow();
      await win.hide();

      // Clear local block info immediately
      setBlockInfo(null);

      // 2. Either close the specific browser tab or kill the desktop process
      if (isBrowser && targetHwnd) {
        await invoke("close_blocked_tab", { hwnd: targetHwnd, pid: targetPid });
        console.log("[lockdown] Closed blocked browser tab:", targetHwnd);
      } else if (targetPid > 0) {
        await invoke("kill_blocked_process", { pid: targetPid });
        console.log("[lockdown] Killed process:", targetPid);
      }
      setCloseState("success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "IPC command rejected";
      console.error("[lockdown] Close handler error:", err);
      setCloseState("error");
      setCloseError(
        `Could not close ${isBrowser ? "tab" : "app"} (${msg}). Switch to the window manually and close it, or retry.`
      );
      // Restore overlay visibility if closing failed after win.hide()
      setBlockInfo(blockInfo);
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        await getCurrentWindow().show();
      } catch {
        /* ignore show fallback failure */
      }
    } finally {
      setTimeout(() => {
        setClosing(false);
      }, 2000);
    }
  }, [blockInfo, closing]);

  if (!blockInfo) {
    return null;
  }

  const ruleLabel = blockInfo.matched_rule.toUpperCase().replace(".EXE", "");

  return (
    <div className="block-overlay">
      <motion.div
        className="block-overlay__content"
        variants={MASK_REVEAL_VARIANTS}
        initial="hidden"
        animate="visible"
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
        >
          <LockdownLogo isActive={true} size={80} className="block-overlay__icon" />
        </motion.div>

        <h1 className="block-overlay__title">
          <TextDecode text="[ ACCESS DENIED ]" duration={300} triggerKey={ruleLabel} />
        </h1>

        <motion.p
          className="block-overlay__subtitle"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.08, duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        >
          FOCUS PROTOCOL ACTIVE
        </motion.p>

        <motion.div
          className="block-overlay__app-name"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.14, duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
        >
          <TextDecode text={ruleLabel} duration={260} triggerKey={ruleLabel} />
        </motion.div>

        {closeError && (
          <div role="alert" className="block-overlay__error t-meta prose-measure">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{closeError}</span>
          </div>
        )}

        <ProgressActionButton
          className="block-overlay__close-btn"
          state={closeState}
          busyLabel="CLOSING..."
          successLabel="CLOSED"
          errorLabel="RETRY CLOSE"
          onClick={handleClose}
          disabled={closing}
        >
          <X size={16} />
          <span>{blockInfo.is_browser ? "CLOSE TAB" : "CLOSE APP"}</span>
        </ProgressActionButton>
      </motion.div>
    </div>
  );
}
