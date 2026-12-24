import { useCallback, useEffect, useState } from "react";
import { TodoForm } from "./TodoForm/TodoForm";
import { getGroups } from "../../habits/services/groupService";
import { HabitGroup } from "../../habits/types";
import { SkeletonCard } from "../../../shared/components/Skeleton/Skeleton";
import "./TodoCreatorPage.css";

async function safeStartDragging() {
  const { isTauri } = await import("../../../shared/utils/tauri");
  if (isTauri()) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().startDragging();
  }
}

async function safeClose() {
  const { isTauri } = await import("../../../shared/utils/tauri");
  if (isTauri()) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
  }
}

async function safeShowAndFocus() {
  const { isTauri } = await import("../../../shared/utils/tauri");
  if (isTauri()) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    await win.show().then(() => win.setFocus()).catch(() => {});
  }
}

export function TodoCreatorPage() {
  const [groups, setGroups] = useState<HabitGroup[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [dailyResetTime, setDailyResetTime] = useState("04:00");
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    const cachedTime = localStorage.getItem("w_daily_reset_time") || "04:00";
    setDailyResetTime(cachedTime);

    getGroups()
      .then((res) => {
        setGroups(res);
        setGroupsLoading(false);
      })
      .catch((err) => {
        console.error("Failed to load groups in todo creator:", err);
        setGroupsLoading(false);
      });
  }, []);

  const handleClose = useCallback(async () => {
    try {
      await safeClose();
    } catch (err) {
      console.error("Failed to close window:", err);
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleClose]);

  useEffect(() => {
    if (!groupsLoading) {
      setTimeout(() => {
        safeShowAndFocus();
      }, 50);
    }
  }, [groupsLoading]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (
      target.classList.contains("todo-creator-window-container") ||
      target.classList.contains("todo-creator-window-content")
    ) {
      setIsDragging(true);
      safeStartDragging().catch(() => {});
    }
  };

  const stopDragging = () => {
    if (isDragging) setIsDragging(false);
  };

  useEffect(() => {
    const clear = () => setIsDragging(false);
    window.addEventListener("pointerup", clear);
    window.addEventListener("pointercancel", clear);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("pointerup", clear);
      window.removeEventListener("pointercancel", clear);
      window.removeEventListener("blur", clear);
    };
  }, []);

  if (groupsLoading) {
    return (
      <div
        className="todo-creator-window-container todo-creator-window-container--loading"
        role="status"
        aria-busy="true"
        aria-label="Loading todo creator"
      >
        <div className="todo-creator-window-skeleton">
          <SkeletonCard rows={3} height={180} />
        </div>
      </div>
    );
  }

  return (
    <div
      className={`todo-creator-window-container ${isDragging ? "is-dragging" : ""}`}
      onPointerDown={handlePointerDown}
      onPointerUp={stopDragging}
      onPointerCancel={stopDragging}
    >
      <div className="todo-creator-window-content">
        <TodoForm
          onClose={handleClose}
          onSuccess={handleClose}
          groups={groups}
          dailyResetTime={dailyResetTime}
        />
      </div>
    </div>
  );
}
