import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../api/setup";
import { TaskProgress } from "./TaskProgress";

const task: Task = { id: "t1", type: "setup", operation: "init", status: "running", currentStep: "", progressMessage: "", logLines: [], warnings: [], startedAt: new Date().toISOString(), finishedAt: null, errorMessage: null };
afterEach(() => vi.unstubAllGlobals());

describe("TaskProgress stream", () => {
  it("keeps the progress when a message is not a whole task and follows the next one", () => {
    const sources: { onmessage?: (event: { data: string }) => void }[] = [];
    vi.stubGlobal("EventSource", class { onmessage?: (event: { data: string }) => void; constructor() { sources.push(this); } close() {} });
    render(<TaskProgress task={task} />);
    const send = (data: unknown) => act(() => sources.at(-1)?.onmessage?.({ data: JSON.stringify(data) }));
    send({ line: "a log line", stream: "stdout" });
    expect(screen.getByText("Preparing deployment.")).toBeInTheDocument();
    send({ ...task, logLines: [{ timestamp: "", stream: "stdout", line: "Starting Dune stack" }] });
    expect(screen.getByText("Starting Dune services.")).toBeInTheDocument();
  });
});
