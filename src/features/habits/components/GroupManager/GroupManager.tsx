import { useState, useEffect, FormEvent } from "react";
import { AnimatePresence, Reorder } from "framer-motion";
import { GripVertical, FolderPlus } from "lucide-react";
import { HabitGroup } from "../../types";
import { getGroups, createGroup, updateGroup, deleteGroup, reorderGroups, sanitizeGroupName } from "../../services/groupService";
import { LucideIcon } from "../../../../shared/components/IconPicker/LucideIcon";
import { useToast } from "../../../../shared/components/Toast/Toast";
import { SkeletonCard } from "../../../../shared/components/Skeleton/Skeleton";
import { EmptyState } from "../../../../shared/components/EmptyState/EmptyState";
import { confirmDialog } from "../../../../shared/utils/tauri";
import { DELETE_COLLAPSE_VARIANTS, SPRING_TACTILE } from "../../../../shared/constants/motion";
import "./GroupManager.css";

interface GroupManagerProps {
  onClose?: () => void;
}

export function GroupManager({ onClose }: GroupManagerProps) {
  const [groups, setGroups] = useState<HabitGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const { showToast } = useToast();

  useEffect(() => {
    loadGroups();
  }, []);

  async function loadGroups() {
    setLoading(true);
    try {
      const data = await getGroups();
      setGroups(data);
    } catch (err) {
      console.error(err);
      showToast("[ FAILED TO LOAD GROUPS ]");
    } finally {
      setLoading(false);
    }
  }

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    const sanitized = sanitizeGroupName(newName);
    if (!sanitized) return;
    const lower = sanitized.toLowerCase();
    if (groups.some((g) => sanitizeGroupName(g.name).toLowerCase() === lower)) {
      showToast("[ GROUP ALREADY EXISTS ]");
      return;
    }
    try {
      const g = await createGroup(sanitized, groups.length);
      setGroups((prev) => [...prev, g]);
      setNewName("");
      showToast("[ GROUP CREATED ]");
    } catch (err: any) {
      console.error(err);
      if (err?.message === "Group name already exists") {
        showToast("[ GROUP ALREADY EXISTS ]");
      } else {
        showToast("[ FAILED TO CREATE GROUP ]");
      }
    }
  }

  async function handleDelete(id: string) {
    const confirmed = await confirmDialog("Are you sure you want to delete this group? Habits within it will become ungrouped.");
    if (!confirmed) return;
    try {
      await deleteGroup(id);
      setGroups((prev) => prev.filter((g) => g.id !== id));
      showToast("[ GROUP DELETED ]");
    } catch (err) {
      console.error(err);
      showToast("[ FAILED TO DELETE GROUP ]");
    }
  }

  async function saveEdit() {
    if (!editingId) {
      setEditingId(null);
      return;
    }
    const sanitized = sanitizeGroupName(editName);
    if (!sanitized) {
      setEditingId(null);
      return;
    }
    const lower = sanitized.toLowerCase();
    if (groups.some((g) => g.id !== editingId && sanitizeGroupName(g.name).toLowerCase() === lower)) {
      showToast("[ GROUP NAME ALREADY EXISTS ]");
      setEditingId(null);
      return;
    }
    try {
      await updateGroup(editingId, sanitized);
      setGroups((prev) => prev.map((g) => (g.id === editingId ? { ...g, name: sanitized } : g)));
      setEditingId(null);
      showToast("[ GROUP RENAMED ]");
    } catch (err: any) {
      console.error(err);
      if (err?.message === "Group name already exists") {
        showToast("[ GROUP NAME ALREADY EXISTS ]");
      } else {
        showToast("[ FAILED TO RENAME GROUP ]");
      }
      setEditingId(null);
    }
  }

  async function persistOrder(nextGroups: HabitGroup[]) {
    const normalized = nextGroups.map((g, i) => ({ ...g, order: i }));
    setGroups(normalized);
    try {
      await reorderGroups(normalized);
    } catch (err) {
      console.error(err);
      showToast("[ FAILED TO REORDER ]");
      loadGroups();
    }
  }

  async function handleMove(index: number, direction: -1 | 1) {
    if (index + direction < 0 || index + direction >= groups.length) return;
    const nextGroups = [...groups];
    const temp = nextGroups[index];
    nextGroups[index] = nextGroups[index + direction];
    nextGroups[index + direction] = temp;
    await persistOrder(nextGroups);
  }

  const trimmedNewName = newName.trim();

  if (loading) {
    return (
      <div className="group-manager">
        <SkeletonCard rows={3} height={140} />
      </div>
    );
  }

  return (
    <div className="group-manager">
      <div className="group-manager__header">
        <h2 className="t-display">[ GROUP MANAGER ]</h2>
        {onClose && (
          <button
            type="button"
            className="group-manager__close t-label"
            onClick={onClose}
            aria-label="Close group manager"
          >
            [ CLOSE ]
          </button>
        )}
      </div>
      <p className="t-body group-manager__subtitle">
        Organize your habits into dashboard sections. Drag handles or use arrows to reorder.
      </p>

      <form onSubmit={handleAdd} className="group-manager__add">
        <label htmlFor="group-manager-new-input" className="sr-only">
          New group name
        </label>
        <input
          id="group-manager-new-input"
          type="text"
          className="group-manager__input t-body"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="NEW GROUP NAME..."
          aria-describedby={!trimmedNewName ? "group-add-hint" : undefined}
        />
        <button
          type="submit"
          className="group-manager__btn t-label"
          disabled={!trimmedNewName}
          aria-describedby={!trimmedNewName ? "group-add-hint" : undefined}
        >
          [ ADD ]
        </button>
      </form>
      {!trimmedNewName && (
        <span id="group-add-hint" className="group-manager__hint t-meta">
          Enter a group name to enable [ ADD ].
        </span>
      )}

      {groups.length === 0 ? (
        <EmptyState
          icon={<FolderPlus size={20} strokeWidth={1.6} />}
          title="NO GROUPS CREATED YET"
          description="Type a category name above (like Morning, Focus, or Recovery) to group habits and todos."
        />
      ) : (
        <Reorder.Group
          axis="y"
          values={groups}
          onReorder={persistOrder}
          className="group-manager__list"
        >
          <AnimatePresence mode="popLayout" initial={false}>
            {groups.map((g, index) => (
              <Reorder.Item
                key={g.id}
                value={g}
                variants={DELETE_COLLAPSE_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
                whileDrag={{ scale: 1.02, zIndex: 10 }}
                transition={SPRING_TACTILE}
                className="group-manager__item"
              >
                <div className="group-manager__item-main">
                  <span className="group-manager__drag-handle" aria-hidden="true">
                    <GripVertical size={15} />
                  </span>
                  {editingId === g.id ? (
                    <input
                      type="text"
                      autoFocus
                      className="group-manager__input t-body"
                      aria-label={`Rename group ${g.name}`}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onBlur={saveEdit}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          saveEdit();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setEditingId(null);
                        }
                      }}
                    />
                  ) : (
                    <span className="t-body group-manager__item-name">{g.name}</span>
                  )}
                </div>

                {editingId !== g.id && (
                  <div className="group-manager__actions">
                    <div className="group-manager__reorder-actions">
                      <button
                        type="button"
                        onClick={() => handleMove(index, -1)}
                        disabled={index === 0}
                        title="Move Up"
                        aria-label={`Move ${g.name} up`}
                      >
                        <LucideIcon name="ArrowUp" size={16} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMove(index, 1)}
                        disabled={index === groups.length - 1}
                        title="Move Down"
                        aria-label={`Move ${g.name} down`}
                      >
                        <LucideIcon name="ArrowDown" size={16} />
                      </button>
                    </div>
                    <span className="group-manager__actions-divider" aria-hidden="true" />
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(g.id);
                        setEditName(g.name);
                      }}
                      title="Rename"
                      aria-label={`Rename ${g.name}`}
                    >
                      <LucideIcon name="Edit2" size={16} />
                    </button>
                    <button
                      type="button"
                      className="group-manager__delete-btn"
                      onClick={() => handleDelete(g.id)}
                      title="Delete"
                      aria-label={`Delete ${g.name}`}
                    >
                      <LucideIcon name="Trash2" size={16} />
                    </button>
                  </div>
                )}
              </Reorder.Item>
            ))}
          </AnimatePresence>
        </Reorder.Group>
      )}
    </div>
  );
}
