import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecoveryCodesPanel } from "./RecoveryCodesPanel";
import { copyText } from "../../lib/clipboard";
import { saveDownload } from "../bases/saveDownload";

vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn() }));
vi.mock("../bases/saveDownload", () => ({ saveDownload: vi.fn() }));

afterEach(() => { vi.clearAllMocks(); });

function renderPanel() {
  render(
    <RecoveryCodesPanel
      codes={["aaaa-bbbb", "cccc-dddd"]}
      heading="Save your recovery codes"
      intro="Shown once."
      confirmLabel="Done"
      onConfirm={vi.fn()}
      acknowledged={false}
      onAcknowledgedChange={vi.fn()}
    />
  );
}

describe("RecoveryCodesPanel copy and download", () => {
  it("copies every code, one per line", async () => {
    vi.mocked(copyText).mockResolvedValueOnce(undefined);
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByRole("button", { name: "Copied" });
    expect(copyText).toHaveBeenCalledWith("aaaa-bbbb\ncccc-dddd");
  });

  it("says so when the browser blocks the clipboard", async () => {
    vi.mocked(copyText).mockRejectedValueOnce(new Error("Clipboard access is unavailable"));
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/could not copy automatically/i);
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });

  it("downloads the codes as a text file", async () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(saveDownload).toHaveBeenCalledOnce());
    const [response, name] = vi.mocked(saveDownload).mock.calls[0];
    expect(name).toBe("dune-console-recovery-codes.txt");
    const text = await response.text();
    expect(text).toContain("aaaa-bbbb\ncccc-dddd");
  });
});
