export type TodoType = "standard" | "numbered" | "goal";
export type TodoStatus = "active" | "done";
export type SubTodoMode = "sequential" | "random";
export type SequentialUncheckMode = "cascade" | "strict";

export interface SubTodo {
  id: string;
  title: string;
  completed: boolean;
  completedAt: number | null;
  order: number;
  updatedAt?: number; // epoch ms for per-subtodo LWW sync conflict resolution
}

export interface SubTodoConfig {
  mode: SubTodoMode;
  autoCompleteParent: boolean;
  allowEarlyParentCompletion: boolean;
  sequentialUncheckMode: SequentialUncheckMode;
}

export const DEFAULT_SUBTODO_CONFIG: SubTodoConfig = {
  mode: "sequential",
  autoCompleteParent: true,
  allowEarlyParentCompletion: false,
  sequentialUncheckMode: "cascade",
};

export interface NumberedTodoConfig {
  current: number;
  target: number;
}

export interface StickyPosition {
  x: number;
  y: number;
}

export interface Todo {
  id: string;
  uid: string;
  title: string;
  description: string;
  type: TodoType;
  status: TodoStatus;
  color: string;

  // Numbered logic
  numbered?: NumberedTodoConfig;

  // Sub-todo / Goal logic
  subtodos?: SubTodo[];
  subtodoConfig?: SubTodoConfig;

  // Grouping
  group: string | null;

  // Time & scheduling
  deadline: string | null; // ISO 8601 string or timestamp representation chosen for the app usually (in habits it's often epoch or YYYY-MM-DD. Let's use epoch ms for exact time deadlines, or YYYY-MM-DD. The prompt just says "deadline", "future")
  future: string | null;   // YYYY-MM-DD

  // Widget positioning
  stickyPosition?: StickyPosition;

  // Order
  order: number;

  // Post-deadline configuration
  postDeadlineAction?: "keep" | "disappear" | null;
  strikeIssued?: boolean;

  // Lifecycle
  createdAt: number; // epoch ms
  completedAt: number | null; // epoch ms
  updatedAt?: number; // epoch ms for sync conflict resolution
  deleted?: boolean; // tombstone for sync propagation
}
