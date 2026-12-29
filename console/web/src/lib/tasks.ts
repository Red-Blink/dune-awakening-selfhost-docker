import { setupApi, type Task } from "../api/setup";

export function isTerminalTask(status: string) {
  return ["succeeded", "failed", "cancelled"].includes(status);
}

/** Asks once a second until the task has ended or the polls are used up; the caller sees which from its status. */
export async function finishedTask(task: Task, polls = 180) {
  let current = task;
  for (let count = 0; count < polls && !isTerminalTask(current.status); count += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, 1000));
    current = (await setupApi.task(current.id)).task;
  }
  return current;
}
