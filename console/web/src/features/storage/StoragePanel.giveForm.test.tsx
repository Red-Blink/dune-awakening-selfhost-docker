import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { worldDataApi } from "../../api/worldData";
import { StoragePanel } from "./StoragePanel";

vi.mock("../../api/worldData", () => ({
  worldDataApi: {
    storage: vi.fn(),
    storageItems: vi.fn(),
    storageGiveItem: vi.fn(),
    storageExportUrl: vi.fn(() => "/export")
  }
}));

const confirmAction = vi.fn<(message: string) => Promise<boolean>>();
const onError = vi.fn();

async function openContainer(label = "Dev-1") {
  fireEvent.click(await screen.findByText(label));
  await screen.findByPlaceholderText("Item name");
}

const nameInput = () => screen.getByPlaceholderText("Item name") as HTMLInputElement;
const giveButton = () => screen.getByRole("button", { name: "Give Item to Storage" });
const typeName = (value: string) => fireEvent.change(nameInput(), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  confirmAction.mockReset();
  confirmAction.mockResolvedValue(true);
  vi.mocked(worldDataApi.storage).mockResolvedValue({
    rows: [{ id: 105, actor_name: "Dev-1" }, { id: 106, actor_name: "Dev-2" }],
    capabilities: { storageGiveItem: true }
  } as never);
  vi.mocked(worldDataApi.storageItems).mockResolvedValue({ rows: [], capabilities: {} } as never);
  vi.mocked(worldDataApi.storageGiveItem).mockReset();
});

function renderPanel() {
  render(<StoragePanel onError={onError} confirmAction={confirmAction} formatMutationResult={() => "done"} />);
}

describe("Storage give form (issue #435)", () => {
  it("empties the item name after a successful give", async () => {
    vi.mocked(worldDataApi.storageGiveItem).mockResolvedValue({ supported: true, result: { given: 1 } } as never);
    renderPanel();
    await openContainer();
    typeName("CopperIngot");
    fireEvent.click(giveButton());
    await waitFor(() => expect(worldDataApi.storageGiveItem).toHaveBeenCalledTimes(1));
    expect(worldDataApi.storageGiveItem).toHaveBeenCalledWith("105", { itemName: "CopperIngot", quantity: 1, confirmation: "GIVE ITEM TO STORAGE" });
    await waitFor(() => expect(nameInput().value).toBe(""));
  });

  it("empties the item name even when the list refresh after the give fails", async () => {
    vi.mocked(worldDataApi.storageGiveItem).mockResolvedValue({ supported: true, result: { given: 1 } } as never);
    renderPanel();
    await openContainer();
    typeName("CopperIngot");
    vi.mocked(worldDataApi.storageItems).mockRejectedValue(new Error("refresh failed"));
    fireEvent.click(giveButton());
    await waitFor(() => expect(onError).toHaveBeenCalledWith("refresh failed"));
    expect(nameInput().value).toBe("");
  });

  it("keeps the name after a failed give, so it can be tried again", async () => {
    vi.mocked(worldDataApi.storageGiveItem).mockRejectedValue(new Error("no room"));
    renderPanel();
    await openContainer();
    typeName("CopperIngot");
    fireEvent.click(giveButton());
    await waitFor(() => expect(onError).toHaveBeenCalledWith("no room"));
    expect(nameInput().value).toBe("CopperIngot");
  });

  it("keeps the name when the container refused the item and nothing was written", async () => {
    vi.mocked(worldDataApi.storageGiveItem).mockResolvedValue({ supported: true, result: { given: 0, skippedNotAccepted: ["CopperIngot"] } } as never);
    renderPanel();
    await openContainer();
    typeName("CopperIngot");
    fireEvent.click(giveButton());
    await waitFor(() => expect(worldDataApi.storageGiveItem).toHaveBeenCalledTimes(1));
    expect(nameInput().value).toBe("CopperIngot");
  });

  it("does not give and keeps the name when the confirmation is declined", async () => {
    confirmAction.mockResolvedValue(false);
    renderPanel();
    await openContainer();
    typeName("CopperIngot");
    fireEvent.click(giveButton());
    await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    expect(worldDataApi.storageGiveItem).not.toHaveBeenCalled();
    expect(nameInput().value).toBe("CopperIngot");
  });

  it("starts with an empty name when another container is opened", async () => {
    renderPanel();
    await openContainer();
    typeName("CopperIngot");
    fireEvent.click(screen.getByText("Dev-2"));
    await waitFor(() => expect(worldDataApi.storageItems).toHaveBeenCalledWith("106"));
    expect(nameInput().value).toBe("");
  });

  it("keeps a name typed while the give is running (issue #1580 review)", async () => {
    let finish: (value: never) => void = () => {};
    vi.mocked(worldDataApi.storageGiveItem).mockReturnValue(new Promise((resolve) => { finish = resolve as never; }));
    renderPanel();
    await openContainer();
    typeName("CopperIngot");
    fireEvent.click(giveButton());
    await waitFor(() => expect(worldDataApi.storageGiveItem).toHaveBeenCalledTimes(1));
    typeName("Sword");
    finish({ supported: true, result: { given: 1 } } as never);
    await waitFor(() => expect(worldDataApi.storageItems).toHaveBeenCalledTimes(2));
    expect(nameInput().value).toBe("Sword");
  });

  it("does not show a list that finished loading for a container that is no longer open (issue #1580 review)", async () => {
    let finishList: (value: never) => void = () => {};
    vi.mocked(worldDataApi.storageGiveItem).mockResolvedValue({ supported: true, result: { given: 1 } } as never);
    renderPanel();
    await openContainer();
    typeName("CopperIngot");
    vi.mocked(worldDataApi.storageItems).mockReturnValueOnce(new Promise((resolve) => { finishList = resolve as never; }));
    fireEvent.click(giveButton());
    await waitFor(() => expect(worldDataApi.storageItems).toHaveBeenCalledTimes(2));
    vi.mocked(worldDataApi.storageItems).mockResolvedValueOnce({ rows: [{ template_id: "SecondContainerItem" }], capabilities: {} } as never);
    fireEvent.click(screen.getByText("Dev-2"));
    await screen.findByText("SecondContainerItem");
    finishList({ rows: [{ template_id: "FirstContainerItem" }], capabilities: {} } as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText("FirstContainerItem")).toBeNull();
    expect(screen.getByText("SecondContainerItem")).toBeTruthy();
  });
});
