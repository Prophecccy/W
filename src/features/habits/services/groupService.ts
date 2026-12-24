import { db, auth, collection, doc, getDocs, addDoc, updateDoc, deleteDoc, query, where, orderBy, writeBatch } from "../../../shared/config/firebase";
import { sanitizeText } from "../../../shared/utils/security";
import { HabitGroup } from "../types";

function uid(): string {
  const u = auth.currentUser;
  if (!u) throw new Error("Not authenticated");
  return u.uid;
}

function groupsRef(userId: string) {
  return collection(db, "users", userId, "groups");
}

function hasWrappingOuterBrackets(value: string): boolean {
  if (value.length < 2 || !value.startsWith("[") || !value.endsWith("]")) {
    return false;
  }
  let depth = 0;
  for (let i = 0; i < value.length - 1; i++) {
    if (value[i] === "[") depth++;
    else if (value[i] === "]") depth--;
    if (depth === 0) return false;
  }
  return depth === 1;
}

export function sanitizeGroupName(name: string): string {
  let cleaned = sanitizeText(name, 50);
  while (hasWrappingOuterBrackets(cleaned)) {
    cleaned = sanitizeText(cleaned.substring(1, cleaned.length - 1), 50);
  }
  return cleaned;
}

let groupMutationQueue: Promise<unknown> = Promise.resolve();

function withGroupMutationLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = groupMutationQueue.then(fn, fn);
  groupMutationQueue = next.then(() => {}, () => {});
  return next;
}

export async function createGroup(name: string, order: number): Promise<HabitGroup> {
  return withGroupMutationLock(async () => {
    const userId = uid();
    const sanitized = sanitizeGroupName(name);
    if (!sanitized) {
      throw new Error("Group name cannot be empty");
    }

    const existing = await getGroups();
    const lower = sanitized.toLowerCase();
    if (existing.some((g) => sanitizeGroupName(g.name).toLowerCase() === lower)) {
      throw new Error("Group name already exists");
    }

    const ref = await addDoc(groupsRef(userId), {
      name: sanitized,
      order,
      createdAt: Date.now(),
    });
    return { id: ref.id, name: sanitized, order };
  });
}

export async function getGroups(): Promise<HabitGroup[]> {
  const userId = uid();
  const q = query(groupsRef(userId), orderBy("order", "asc"));
  const snap = await getDocs(q);
  return snap.docs.map(
    (d) =>
      ({
        id: d.id,
        name: d.data().name,
        order: d.data().order,
      } as HabitGroup)
  );
}

export async function updateGroup(id: string, name: string): Promise<void> {
  return withGroupMutationLock(async () => {
    const userId = uid();
    const sanitized = sanitizeGroupName(name);
    if (!sanitized) {
      throw new Error("Group name cannot be empty");
    }

    const existing = await getGroups();
    const lower = sanitized.toLowerCase();
    if (existing.some((g) => g.id !== id && sanitizeGroupName(g.name).toLowerCase() === lower)) {
      throw new Error("Group name already exists");
    }

    await updateDoc(doc(db, "users", userId, "groups", id), { name: sanitized });
  });
}

export async function deleteGroup(id: string): Promise<void> {
  const userId = uid();

  // Clear habit and todo references BEFORE deleting the group; propagate any error
  const habitsColl = collection(db, "users", userId, "habits");
  const habitsSnap = await getDocs(query(habitsColl, where("group", "==", id)));
  if (!habitsSnap.empty) {
    const batch = writeBatch(db);
    habitsSnap.docs.forEach((d) => {
      batch.update(d.ref, { group: null });
    });
    await batch.commit();
  }

  const todosColl = collection(db, "users", userId, "todos");
  const todosSnap = await getDocs(query(todosColl, where("group", "==", id)));
  if (!todosSnap.empty) {
    const batch = writeBatch(db);
    todosSnap.docs.forEach((d) => {
      batch.update(d.ref, { group: null });
    });
    await batch.commit();
  }

  await deleteDoc(doc(db, "users", userId, "groups", id));
}

export async function reorderGroups(groups: HabitGroup[]): Promise<void> {
  const userId = uid();
  const batch = writeBatch(db);

  groups.forEach((g) => {
    const ref = doc(db, "users", userId, "groups", g.id);
    batch.update(ref, { order: g.order });
  });

  await batch.commit();
}
