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
  const lastClosedTargetRef = useRef<string | null>(null);
  const closeCooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const blockInfoRef = useRef<BlockInfo | null>(null);
  const activeRef = useRef(true);
  const unblockSeqRef = useRef(0);
  blockInfoRef.current = blockInfo;

  useEffect(() => {
    activeRef.current = true;
    let active = true;
    let unsubs: Array<() => void> = [];

    async function setup() {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (!active) return;

        const unsubBlock = await listen<BlockInfo>("lockdown-block", (event) => {
          if (!active) return;
          const targetKey = `${event.payload.pid}:${event.payload.hwnd ?? 0}:${event.payload.matched_rule}`;
          // Only suppress duplicate re-triggers for the exact target just closed
          if (
            lastClosedTargetRef.current === targetKey &&
            Date.now() - lastCloseTimeRef.current < 2500
          ) {
            return;
          }
          unblockSeqRef.current++;
          lastClosedTargetRef.current = null;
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
          unblockSeqRef.current++;
          lastClosedTargetRef.current = null;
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
      activeRef.current = false;
      if (closeCooldownTimerRef.current) {
        clearTimeout(closeCooldownTimerRef.current);
        closeCooldownTimerRef.current = null;
      }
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
    const current = blockInfoRef.current;
    if (!current || closing) return;
    const targetPid = current.pid;
    const targetHwnd = current.hwnd;
    const isBrowser = current.is_browser;
    const targetKey = `${targetPid}:${targetHwnd ?? 0}:${current.matched_rule}`;
    const seqAtStart = unblockSeqRef.current;

    // Immediately disable button and stamp closure time for this target
    setClosing(true);
    setCloseError(null);
    setCloseState("busy");
    lastCloseTimeRef.current = Date.now();
    lastClosedTargetRef.current = targetKey;

    let failed = false;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const { getCurrentWindow } = await import("@tauri-apps/api/window");

      // 1. Hide this overlay window first so the underlying app or browser can receive focus
      const win = getCurrentWindow();
      await win.hide();

      // Clear local block info immediately
      setBlockInfo(null);

      // 2. Either close the specific browser tab or kill the desktop process (targeting exact hwnd for UWP)
      if (isBrowser && targetHwnd) {
        await invoke("close_blocked_tab", { hwnd: targetHwnd, pid: targetPid });
        console.log("[lockdown] Closed blocked browser tab:", targetHwnd);
      } else if (targetPid > 0) {
        await invoke("kill_blocked_process", {
          pid: targetPid,
          hwnd: targetHwnd ?? null,
        });
        console.log("[lockdown] Killed process:", targetPid);
      }
      if (activeRef.current) setCloseState("success");
    } catch (err) {
      failed = true;
      lastClosedTargetRef.current = null;
      const msg = err instanceof Error ? err.message : "IPC command rejected";
      console.error("[lockdown] Close handler error:", err);
      if (!activeRef.current || unblockSeqRef.current !== seqAtStart) return;
      setCloseState("error");
      setCloseError(
        `Could not close ${isBrowser ? "tab" : "app"} (${msg}). Switch to the window manually and close it, or retry.`
      );
      // Restore overlay visibility only if still mounted and not unblocked meanwhile
      setBlockInfo(current);
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        if (activeRef.current && unblockSeqRef.current === seqAtStart) {
          await getCurrentWindow().show();
        }
      } catch {
        /* ignore show fallback failure */
      }
    } finally {
      if (closeCooldownTimerRef.current) clearTimeout(closeCooldownTimerRef.current);
      if (failed) {
        // Allow immediate retry on failure
        if (activeRef.current) setClosing(false);
      } else {
        closeCooldownTimerRef.current = setTimeout(() => {
          closeCooldownTimerRef.current = null;
          if (activeRef.current) setClosing(false);
        }, 2000);
      }
    }
  }, [closing]);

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
