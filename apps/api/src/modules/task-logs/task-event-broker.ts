
import type { TaskLog } from "./task-log.types";

type TaskEventListener = (log: TaskLog) => void;

export class TaskEventBroker {
  private listeners = new Map<string, Set<TaskEventListener>>();

  subscribe(
    taskId: string,
    listener: TaskEventListener,
  ): () => void {
    let taskListeners = this.listeners.get(taskId);

    if (!taskListeners) {
      taskListeners = new Set();
      this.listeners.set(taskId, taskListeners);
    }

    taskListeners.add(listener);

    return () => {
      const currentListeners = this.listeners.get(taskId);

      if (!currentListeners) return;

      currentListeners.delete(listener);

      if (currentListeners.size === 0) {
        this.listeners.delete(taskId);
      }
    };
  }

  publish(log: TaskLog): void {
    const taskListeners = this.listeners.get(log.taskId);

    if (!taskListeners) return;

    for (const listener of taskListeners) {
      try {
        listener(log);
      } catch (error) {
        console.error("Task event listener failed:", error);
      }
    }
  }
}
