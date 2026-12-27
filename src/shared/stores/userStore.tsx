import { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from "react";
import { useAuthContext } from "../../features/auth/context";
import { getUserDoc, updateUserDoc } from "../../features/auth/services/userService";
import { User, Settings } from "../types";
import { db, doc, onSnapshot } from "../config/firebase";


// ─── Context shape ───────────────────────────────────────────────
interface UserStoreContextType {
  userDoc: User | null;
  loading: boolean;

  /** Patch settings on the user doc (Firestore + local state) */
  updateSettings: (patch: Partial<Settings>) => Promise<void>;

  /** Full reload of the user doc from Firestore */
  reload: () => Promise<User | null>;

  /** Set the entire userDoc (used by Layout after onboarding) */
  setUserDoc: (doc: User) => void;
}

export const UserStoreContext = createContext<UserStoreContextType | undefined>(undefined);


// ─── Provider ────────────────────────────────────────────────────
export function UserProvider({ children }: { children: ReactNode }) {
  const { user } = useAuthContext();
  const [userDoc, setUserDocState] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const activeUidRef = useRef<string | null>(null);
  const userDocRef = useRef<User | null>(null);
  const keySeqRef = useRef<Map<keyof Settings, number>>(new Map());

  const setUserDoc = useCallback((docData: User) => {
    userDocRef.current = docData;
    setUserDocState(docData);
  }, []);

  // ── Listen to user doc on auth change (onSnapshot) ───────────
  useEffect(() => {
    activeUidRef.current = user?.uid ?? null;
    keySeqRef.current.clear();

    if (!user) {
      userDocRef.current = null;
      setUserDocState(null);
      if (typeof window !== "undefined") {
        localStorage.removeItem("w_daily_reset_time");
      }
      setLoading(false);
      return;
    }

    const uid = user.uid;
    setLoading(true);
    const userRef = doc(db, "users", uid);
    const unsubscribe = onSnapshot(
      userRef,
      async (snap) => {
        if (activeUidRef.current !== uid) return;
        if (snap.exists()) {
          const docData = snap.data() as User;
          if (typeof window !== "undefined" && docData.settings?.dailyResetTime) {
            localStorage.setItem("w_daily_reset_time", docData.settings.dailyResetTime);
          }
          userDocRef.current = docData;
          setUserDocState(docData);
        } else {
          userDocRef.current = null;
          setUserDocState(null);
        }

        setLoading(false);
      },
      (err) => {
        if (activeUidRef.current !== uid) return;
        console.error("[UserStore] onSnapshot failed:", err);
        userDocRef.current = null;
        setUserDocState(null);
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [user]);

  // ── Actions ──────────────────────────────────────────────────
  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    if (!user) return;
    const reqUid = user.uid;
    const patchedKeys = Object.keys(patch) as (keyof Settings)[];

    // Capture previous values strictly for patched keys OUTSIDE the React state updater
    const currentSettings = userDocRef.current?.uid === reqUid ? userDocRef.current.settings : undefined;
    const previousPatched: Partial<Record<keyof Settings, unknown>> = {};
    const hadKey = new Map<keyof Settings, boolean>();
    const reqSeqByKey = new Map<keyof Settings, number>();

    for (const key of patchedKeys) {
      const present = currentSettings
        ? Object.prototype.hasOwnProperty.call(currentSettings, key)
        : false;
      hadKey.set(key, present);
      if (present && currentSettings) {
        previousPatched[key] = currentSettings[key];
      }
      const nextSeq = (keySeqRef.current.get(key) ?? 0) + 1;
      keySeqRef.current.set(key, nextSeq);
      reqSeqByKey.set(key, nextSeq);
    }

    const settingsUpdatedAt = Date.now();
    const hadUpdatedAt = currentSettings
      ? Object.prototype.hasOwnProperty.call(currentSettings, "updatedAt")
      : false;
    const prevUpdatedAt = currentSettings?.updatedAt;

    if (userDocRef.current && userDocRef.current.uid === reqUid) {
      userDocRef.current = {
        ...userDocRef.current,
        settings: { ...userDocRef.current.settings, ...patch, updatedAt: settingsUpdatedAt },
      };
    }

    setUserDocState((prev) => {
      if (!prev || prev.uid !== reqUid) return prev;
      return {
        ...prev,
        settings: { ...prev.settings, ...patch, updatedAt: settingsUpdatedAt },
      };
    });

    const patchesResetTime = Object.prototype.hasOwnProperty.call(patch, "dailyResetTime");
    const oldDailyReset = typeof window !== "undefined" ? localStorage.getItem("w_daily_reset_time") : null;
    if (typeof window !== "undefined" && patch.dailyResetTime) {
      localStorage.setItem("w_daily_reset_time", patch.dailyResetTime);
    }

    try {
      // Persist to Firestore using dot notation for partial settings update
      const updates: Record<string, unknown> = {
        "settings.updatedAt": settingsUpdatedAt,
      };
      for (const [key, value] of Object.entries(patch)) {
        updates[`settings.${key}`] = value;
      }
      await updateUserDoc(reqUid, updates as any);
    } catch (err) {
      console.error("[UserStore] Failed to persist settings to Firestore. Reverting optimistic update.", err);
      // Only revert if this user is still active and no newer request has touched each key
      if (activeUidRef.current === reqUid) {
        if (
          typeof window !== "undefined" &&
          patchesResetTime &&
          keySeqRef.current.get("dailyResetTime") === reqSeqByKey.get("dailyResetTime")
        ) {
          if (oldDailyReset) {
            localStorage.setItem("w_daily_reset_time", oldDailyReset);
          } else {
            localStorage.removeItem("w_daily_reset_time");
          }
        }

        const revertSettings = (prev: User | null): User | null => {
          if (!prev || prev.uid !== reqUid) return prev;
          const nextSettings: Record<string, unknown> = { ...(prev.settings || {}) };
          let changed = false;
          for (const key of patchedKeys) {
            if (keySeqRef.current.get(key) !== reqSeqByKey.get(key)) continue;
            if (hadKey.get(key)) {
              nextSettings[key] = previousPatched[key];
            } else {
              delete nextSettings[key];
            }
            changed = true;
          }
          if (!changed) return prev;
          if (nextSettings.updatedAt === settingsUpdatedAt) {
            if (hadUpdatedAt) nextSettings.updatedAt = prevUpdatedAt;
            else delete nextSettings.updatedAt;
          }
          return {
            ...prev,
            settings: nextSettings as unknown as Settings,
          };
        };

        if (userDocRef.current?.uid === reqUid) {
          userDocRef.current = revertSettings(userDocRef.current);
        }
        setUserDocState(revertSettings);
      }
      throw err;
    }
  }, [user]);


  const reload = useCallback(async (): Promise<User | null> => {
    if (!user) return null;
    const uid = user.uid;
    try {
      const docData = await getUserDoc(uid);
      if (activeUidRef.current !== uid) return null;
      if (docData) {
        if (typeof window !== "undefined" && docData.settings?.dailyResetTime) {
          localStorage.setItem("w_daily_reset_time", docData.settings.dailyResetTime);
        }
        userDocRef.current = docData;
        setUserDocState(docData);
        return docData;
      }
      return null;
    } catch (err) {
      console.error("[UserStore] reload failed:", err);
      return null;
    }
  }, [user]);


  return (
    <UserStoreContext.Provider
      value={{
        userDoc,
        loading,
        updateSettings,
        reload,
        setUserDoc,
      }}
    >
      {children}
    </UserStoreContext.Provider>
  );
}

// ─── Hook ────────────────────────────────────────────────────────
export function useUserStore() {
  const ctx = useContext(UserStoreContext);
  if (!ctx) {
    throw new Error("useUserStore must be used within a <UserProvider>");
  }
  return ctx;
}
