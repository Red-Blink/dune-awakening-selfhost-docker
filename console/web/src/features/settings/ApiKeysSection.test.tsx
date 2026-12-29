import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiKeysSection } from "./ApiKeysSection";
import type { ApiKey, ScopeCatalogEntry } from "../../api/apiKeys";

vi.mock("../../api/apiKeys", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/apiKeys")>();
  return {
    ...actual,
    apiKeysApi: {
      list: vi.fn(),
      catalog: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      revoke: vi.fn()
    }
  };
});

vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn().mockResolvedValue(true) }));

import { apiKeysApi } from "../../api/apiKeys";

const CATALOG: ScopeCatalogEntry[] = [
  { namespace: "players", readActions: ["players:read"], writeActions: ["players:moderate", "players:reset", "players:delete-item"], supportsWrite: true },
  { namespace: "bases", readActions: ["bases:read"], writeActions: ["bases:mutate"], supportsWrite: true },
  // logs has no write action; updates has several but they are denied to keys.
  // Both must render two segments, not three.
  { namespace: "logs", readActions: ["logs:read"], writeActions: [], supportsWrite: false },
  { namespace: "updates", readActions: ["updates:read", "updates:check"], writeActions: [], supportsWrite: false }
];

function makeKey(overrides: Partial<ApiKey> = {}): ApiKey {
  return {
    id: "7f3c1a9b",
    name: "Grafana",
    prefix: "dak_7f3c1a9b",
    scopes: { players: "read" },
    enabled: true,
    createdAt: "2026-08-01T00:00:00.000Z",
    expiresAt: null,
    lastUsedAt: null,
    lastUsedIp: null,
    lastDeniedAt: null,
    lastDeniedAction: null,
    rateLimitPerMinute: 60,
    expired: false,
    ...overrides
  };
}

const mocked = apiKeysApi as unknown as Record<string, ReturnType<typeof vi.fn>>;

function renderSection(keys: ApiKey[] = [], confirmAction = vi.fn().mockResolvedValue(true)) {
  mocked.list.mockResolvedValue({ keys });
  mocked.catalog.mockResolvedValue({ namespaces: CATALOG });
  render(<ApiKeysSection confirmAction={confirmAction} />);
  return { confirmAction };
}

const preset = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Presets" }));
  fireEvent.click(await screen.findByRole("menuitem", { name }));
};

async function openCreateForm() {
  fireEvent.click(await screen.findByRole("button", { name: /create key/i }));
  await screen.findByLabelText("Access level for players");
}

// Revoking lives in the key's details and is held; without a pointer it asks once more.
async function revokeButton(name: string) {
  fireEvent.click(await screen.findByRole("button", { name: `Details for ${name}`, hidden: true }));
  return screen.findByRole("button", { name: `Revoke ${name}` });
}
async function revoke(name: string) {
  const button = await revokeButton(name);
  fireEvent.click(button);
  fireEvent.click(button);
}

beforeEach(() => {
  vi.clearAllMocks();
});

test("shows an empty state before any key exists", async () => {
  renderSection([]);
  expect(await screen.findByText(/No API keys yet/i)).toBeVisible();
});

test("lists keys with their scopes and status", async () => {
  renderSection([
    makeKey({ id: "a1", name: "Grafana", scopes: { players: "read", bases: "write" } }),
    makeKey({ id: "b2", name: "Stats site", enabled: false }),
    makeKey({ id: "c3", name: "Old bot", expiresAt: "2020-01-01T00:00:00.000Z", expired: true })
  ]);
  expect(await screen.findByText("Grafana")).toBeVisible();
  expect(screen.getByText("Bases (Write), Players")).toBeVisible();
  expect(screen.getByText("Enabled")).toBeVisible();
  expect(screen.getByText("Disabled")).toBeVisible();
  // Expiry comes from the server's own verdict, so the UI can never disagree
  // with what the API will actually do with the key.
  expect(screen.getAllByText("Expired")[0]).toBeVisible();
});

describe("the create form", () => {
  test("opens with every namespace on None and Create disabled", async () => {
    renderSection([]);
    await openCreateForm();

    for (const namespace of ["players", "bases", "logs", "updates"]) {
      const group = screen.getByLabelText(`Access level for ${namespace}`);
      expect(within(group).getByLabelText(new RegExp(`no access to ${namespace}`, "i"))).toBeChecked();
      expect(within(group).getByLabelText(`Read ${namespace}`)).not.toBeChecked();
    }

    expect(screen.getByText(/Choose at least one permission/i)).toBeVisible();
    const submit = screen.getAllByRole("button", { name: /^create key$/i }).at(-1)!;
    expect(submit).toBeDisabled();
  });

  test("Create stays disabled with a name but no grant, and enables once one is given", async () => {
    renderSection([]);
    await openCreateForm();
    const submit = () => screen.getAllByRole("button", { name: /^create key$/i }).at(-1)!;

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Grafana" } });
    expect(submit()).toBeDisabled();

    fireEvent.click(screen.getByLabelText("Read players"));
    await waitFor(() => expect(submit()).toBeEnabled());
    expect(screen.queryByText(/Choose at least one permission/i)).toBeNull();
  });

  test("offers no write segment for a namespace that has no write actions", async () => {
    renderSection([]);
    await openCreateForm();

    for (const namespace of ["logs", "updates"]) {
      const group = screen.getByLabelText(`Access level for ${namespace}`);
      expect(within(group).queryByLabelText(new RegExp(`Read\\+write for ${namespace}`, "i"))).toBeNull();
    }

    const players = screen.getByLabelText("Access level for players");
    expect(within(players).getByLabelText(/Read\+write for players/i)).toBeInTheDocument();
  });

  test("offers Custom only where there is more than one action to choose between", async () => {
    renderSection([]);
    await openCreateForm();

    // logs has exactly one action, so Custom there would be Read under another
    // name -- the same catalog-driven rule that hides Read+write.
    const logs = screen.getByLabelText("Access level for logs");
    expect(within(logs).queryByLabelText(/Custom actions for logs/i)).toBeNull();
    expect(within(logs).getAllByRole("radio")).toHaveLength(2);

    // updates has two read actions and no writes: no Read+write segment, but
    // Custom is still meaningful.
    const updates = screen.getByLabelText("Access level for updates");
    expect(within(updates).getByLabelText(/Custom actions for updates/i)).toBeInTheDocument();
    expect(within(updates).getAllByRole("radio")).toHaveLength(3);

    expect(within(screen.getByLabelText("Access level for players")).getAllByRole("radio")).toHaveLength(4);
  });

  test("sends only the granted namespaces, with None as absence", async () => {
    renderSection([]);
    mocked.create.mockResolvedValue({ key: makeKey(), secret: "dak_7f3c1a9b_supersecretvalue" });
    await openCreateForm();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Grafana" } });
    fireEvent.click(screen.getByLabelText("Read players"));
    fireEvent.click(screen.getByLabelText(/Read\+write for bases/i));
    // Granted then taken back: must not appear in the payload at all.
    fireEvent.click(screen.getByLabelText("Read logs"));
    fireEvent.click(screen.getByLabelText(/no access to logs/i));

    fireEvent.click(screen.getAllByRole("button", { name: /^create key$/i }).at(-1)!);

    await waitFor(() => expect(mocked.create).toHaveBeenCalledTimes(1));
    expect(mocked.create.mock.calls[0][0]).toMatchObject({
      name: "Grafana",
      scopes: { players: "read", bases: "write" }
    });
    expect(mocked.create.mock.calls[0][0].scopes).not.toHaveProperty("logs");
    expect(mocked.create.mock.calls[0][0].scopes).not.toHaveProperty("updates");
  });

  test("Clear all returns every namespace to None", async () => {
    renderSection([]);
    await openCreateForm();

    fireEvent.click(screen.getByLabelText("Read players"));
    fireEvent.click(screen.getByLabelText("Read bases"));
    await preset("Clear All");

    await waitFor(() => expect(screen.getByLabelText(/no access to players/i)).toBeChecked());
    expect(screen.getByLabelText(/no access to bases/i)).toBeChecked();
    expect(screen.getByText(/Choose at least one permission/i)).toBeVisible();
  });

  test("offers no bulk-grant control", async () => {
    // Deliberate: a one-click grant-everything button would turn the
    // per-namespace opt-in into a formality.
    renderSection([]);
    await openCreateForm();
    expect(screen.queryByRole("button", { name: /set all|grant all|select all/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Presets" }));
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Status MonitorPlayers, Maps and Logs", "Clear All"]);
    fireEvent.click(screen.getByRole("menuitem", { name: /Status Monitor/ }));
    expect(screen.getByLabelText("Read players")).toBeChecked();
    expect(screen.getByLabelText("Read logs")).toBeChecked();
    expect(screen.getByLabelText(/no access to bases/i)).toBeChecked();
  });

  test("Custom seeds from the level it replaces, so switching does not drop access", async () => {
    renderSection([]);
    await openCreateForm();

    fireEvent.click(screen.getByLabelText(/Read\+write for players/i));
    fireEvent.click(screen.getByLabelText("Custom actions for players"));

    // Seeded from Read+write, which is every action in the namespace.
    for (const action of ["players:read", "players:moderate", "players:reset", "players:delete-item"]) {
      expect(screen.getByRole("checkbox", { name: action })).toBeChecked();
    }
    expect(screen.getByText(/4 of 4 actions selected/i)).toBeInTheDocument();
  });

  test("database downloads require a separate selection when switching to Custom", async () => {
    const backups = {
      namespace: "backups", readActions: ["backups:read"], supportsWrite: true,
      writeActions: ["backups:create", "backups:download-database"],
      explicitActions: ["backups:download-database"]
    };
    mocked.catalog.mockResolvedValueOnce({ namespaces: [...CATALOG, backups] });
    renderSection([makeKey({scopes: {backups: "write"}})]);
    await revokeButton("Grafana");
    expect(screen.getByText("Database downloads excluded")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Close Details" }));
    await openCreateForm();
    fireEvent.click(screen.getByLabelText(/Read\+write for backups/i));
    fireEvent.click(screen.getByLabelText("Custom actions for backups"));
    expect(screen.getByText(/Only the signed-in owner can import or restore/)).toBeVisible();
    expect(screen.getByLabelText("backups:create")).toBeChecked();
    const download = screen.getByRole("checkbox", {name: "Download Database Backup"});
    expect(download).not.toBeChecked();
    fireEvent.click(download);
    expect(download).toBeChecked();
  });

  test("Custom seeded from Read carries only the read actions", async () => {
    renderSection([]);
    await openCreateForm();

    fireEvent.click(screen.getByLabelText("Read players"));
    fireEvent.click(screen.getByLabelText("Custom actions for players"));

    expect(screen.getByRole("checkbox", { name: "players:read" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "players:moderate" })).not.toBeChecked();
    expect(screen.getByText(/1 of 4 actions selected/i)).toBeInTheDocument();
  });

  test("a Custom namespace sends the ticked actions, not a level", async () => {
    renderSection([]);
    await openCreateForm();

    fireEvent.change(screen.getByLabelText(/^Name/i), { target: { value: "moderation bot" } });
    fireEvent.click(screen.getByLabelText("Custom actions for players"));
    fireEvent.click(screen.getByRole("checkbox", { name: "players:read" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "players:moderate" }));

    fireEvent.click(screen.getByRole("button", { name: /Create Key/i }));

    await waitFor(() => expect(mocked.create).toHaveBeenCalled());
    const [sent] = mocked.create.mock.calls[0];
    // The whole point: the destructive actions are absent, not merely unticked.
    expect(sent.scopes.players).toEqual(["players:moderate", "players:read"]);
  });

  test("unticking an action removes it from what is sent", async () => {
    renderSection([]);
    await openCreateForm();

    fireEvent.change(screen.getByLabelText(/^Name/i), { target: { value: "narrower" } });
    fireEvent.click(screen.getByLabelText(/Read\+write for players/i));
    fireEvent.click(screen.getByLabelText("Custom actions for players"));
    fireEvent.click(screen.getByRole("checkbox", { name: "players:reset" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "players:delete-item" }));

    fireEvent.click(screen.getByRole("button", { name: /Create Key/i }));

    await waitFor(() => expect(mocked.create).toHaveBeenCalled());
    const [sent] = mocked.create.mock.calls[0];
    expect(sent.scopes.players).toEqual(["players:moderate", "players:read"]);
  });

  test("a Custom row with nothing ticked does not count as a grant", async () => {
    // The server drops an empty action list, so Create must not be enabled for
    // a key that would reach nothing.
    renderSection([]);
    await openCreateForm();

    fireEvent.change(screen.getByLabelText(/^Name/i), { target: { value: "empty" } });
    fireEvent.click(screen.getByLabelText("Custom actions for players"));

    expect(screen.getByText(/0 of 4 actions selected/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Create Key/i })).toBeDisabled();

    fireEvent.click(screen.getByRole("checkbox", { name: "players:read" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Create Key/i })).toBeEnabled());
  });

  test("an empty Custom row is not highlighted as granted", async () => {
    // The .granted class and grantedCount must agree, or the grid claims
    // access the key does not have. Asserted through the class because that is
    // what paints it -- jsdom has no layout engine, so the rendered colour
    // stays a browser check.
    renderSection([]);
    await openCreateForm();

    const row = () => screen.getByLabelText("Access level for players").closest(".sp-set-scope")!;

    fireEvent.click(screen.getByLabelText("Read players"));
    expect(row().className).toContain("granted");

    // Custom seeds from the level it replaces, so this arrives with
    // players:read already ticked -- still granted, now as a list.
    fireEvent.click(screen.getByLabelText("Custom actions for players"));
    expect(screen.getByRole("checkbox", { name: "players:read" })).toBeChecked();
    expect(row().className).toContain("granted");

    // Untick the only seeded action: still Custom, but reaching nothing.
    fireEvent.click(screen.getByRole("checkbox", { name: "players:read" }));
    expect(screen.getByText(/0 of 4 actions selected/i)).toBeInTheDocument();
    expect(row().className).not.toContain("granted");
    expect(screen.getByRole("button", { name: /Create Key/i })).toBeDisabled();
  });

  test("switching a Custom namespace back to a level sends the level", async () => {
    renderSection([]);
    await openCreateForm();

    fireEvent.change(screen.getByLabelText(/^Name/i), { target: { value: "relevelled" } });
    fireEvent.click(screen.getByLabelText("Custom actions for players"));
    fireEvent.click(screen.getByRole("checkbox", { name: "players:read" }));
    fireEvent.click(screen.getByLabelText("Read players"));

    // The checklist is gone and the stored value is a level again, so the key
    // keeps the auto-covering behaviour a level carries.
    expect(screen.queryByRole("checkbox", { name: "players:read" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Create Key/i }));
    await waitFor(() => expect(mocked.create).toHaveBeenCalled());
    expect(mocked.create.mock.calls[0][0].scopes.players).toBe("read");
  });

  test("Clear All removes a Custom selection too", async () => {
    renderSection([]);
    await openCreateForm();

    fireEvent.click(screen.getByLabelText("Custom actions for players"));
    fireEvent.click(screen.getByRole("checkbox", { name: "players:moderate" }));
    await preset("Clear All");

    expect(screen.queryByRole("checkbox", { name: "players:moderate" })).toBeNull();
    expect(screen.getByRole("button", { name: /Create Key/i })).toBeDisabled();
  });
});

describe("the one-time key reveal", () => {
  test("shows the secret once, with a copy button, then dismisses", async () => {
    renderSection([]);
    mocked.create.mockResolvedValue({ key: makeKey(), secret: "dak_7f3c1a9b_supersecretvalue" });
    await openCreateForm();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Grafana" } });
    fireEvent.click(screen.getByLabelText("Read players"));
    fireEvent.click(screen.getAllByRole("button", { name: /^create key$/i }).at(-1)!);

    const field = await screen.findByLabelText(/API key for Grafana/i);
    expect(field).toHaveValue("dak_7f3c1a9b_supersecretvalue");
    expect(screen.getByText(/will not be shown again/i)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /copy/i }));
    await waitFor(() => expect(screen.getByRole("button", { name: /copied/i })).toBeVisible());

    fireEvent.click(screen.getByRole("button", { name: /saved it/i }));
    await waitFor(() => expect(screen.queryByLabelText(/API key for Grafana/i)).toBeNull());
  });
});

describe("revoking", () => {
  test("names the consequence and only deletes after the second confirmation", async () => {
    renderSection([makeKey({ name: "Grafana" })]);
    mocked.revoke.mockResolvedValue({ ok: true });
    const button = await revokeButton("Grafana");
    expect(screen.getByText(/stops working immediately, and the key cannot be restored/)).toBeVisible();
    fireEvent.click(button);
    expect(mocked.revoke).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(mocked.revoke).toHaveBeenCalledWith("7f3c1a9b"));
  });

  test("does nothing when the operator closes the details", async () => {
    renderSection([makeKey({ name: "Grafana" })]);
    fireEvent.click(await revokeButton("Grafana"));
    fireEvent.click(screen.getByRole("button", { name: "Close Details" }));
    expect(screen.queryByRole("button", { name: "Revoke Grafana" })).toBeNull();
    expect(mocked.revoke).not.toHaveBeenCalled();
  });
});

test("toggling a key enabled sends only the enabled flag", async () => {
  renderSection([makeKey({ name: "Grafana", enabled: true })]);
  mocked.update.mockResolvedValue({ key: makeKey({ enabled: false }) });

  fireEvent.click(await screen.findByRole("button", { name: "Disable Grafana" }));
  await waitFor(() => expect(mocked.update).toHaveBeenCalledWith("7f3c1a9b", { enabled: false }));
});

// The three tests below are regressions. Every outcome the operator can trigger
// has to render somewhere: InlineActionResult only draws when result.key equals
// a mounted resultKey, and these outcomes were keyed by key.id, which nothing
// mounts -- so they silently rendered nothing at all.

test("the key button shows the saved state without a success message", async () => {
  renderSection([makeKey({ name: "Grafana", enabled: true })]);
  mocked.update.mockResolvedValue({ key: makeKey({ enabled: false }) });

  fireEvent.click(await screen.findByRole("button", { name: "Disable Grafana" }));
  expect(await screen.findByRole("button", { name: "Enable Grafana" })).toHaveTextContent("Disabled");
  expect(screen.queryByText(/Grafana disabled/i)).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
});

test("a failed toggle surfaces the server's reason", async () => {
  renderSection([makeKey({ name: "Grafana", enabled: true })]);
  mocked.update.mockRejectedValue(new Error("Key is in use by an active session"));

  fireEvent.click(await screen.findByRole("button", { name: "Disable Grafana" }));
  expect(await screen.findByText(/in use by an active session/i)).toBeVisible();
});

test("a failed revoke surfaces the server's reason after the operator confirmed", async () => {
  // The worst case: the operator cleared a danger dialog, the delete failed,
  // and nothing at all was rendered — so the key looked revoked but was not.
  renderSection([makeKey({ name: "Grafana" })]);
  mocked.revoke.mockRejectedValue(new Error("Key is referenced by a running task"));

  await revoke("Grafana");
  await waitFor(() => expect(mocked.revoke).toHaveBeenCalled());
  expect(await screen.findByText(/referenced by a running task/i)).toBeVisible();
});

test("a refresh failure after a successful create is reported, and the secret is still shown", async () => {
  // create() succeeded, so the key exists on the server and its secret can never
  // be recovered — the reveal must survive, and the stale table must be called
  // out rather than silently left in place.
  mocked.list.mockResolvedValueOnce({ keys: [] });
  mocked.catalog.mockResolvedValue({ namespaces: CATALOG });
  render(<ApiKeysSection confirmAction={vi.fn().mockResolvedValue(true)} />);

  mocked.create.mockResolvedValue({ key: makeKey(), secret: "dak_7f3c1a9b_supersecretvalue" });
  mocked.list.mockRejectedValue(new Error("Postgres is not running"));

  fireEvent.click(await screen.findByRole("button", { name: /create key/i }));
  await screen.findByLabelText("Access level for players");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Grafana" } });
  fireEvent.click(screen.getByLabelText("Read players"));
  fireEvent.click(screen.getAllByRole("button", { name: /^create key$/i }).at(-1)!);

  expect(await screen.findByText(/could not be refreshed/i)).toBeVisible();
  expect(screen.getByLabelText(/API key for Grafana/i)).toHaveValue("dak_7f3c1a9b_supersecretvalue");
});

test("the one-time reveal is announced and takes focus", async () => {
  // The secret cannot be recovered, and the button the operator activated is
  // unmounted at this point — without this the appearance is silent for a
  // screen reader and focus drops to the body.
  renderSection([]);
  mocked.create.mockResolvedValue({ key: makeKey(), secret: "dak_7f3c1a9b_supersecretvalue" });
  await openCreateForm();

  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Grafana" } });
  fireEvent.click(screen.getByLabelText("Read players"));
  fireEvent.click(screen.getAllByRole("button", { name: /^create key$/i }).at(-1)!);

  const field = await screen.findByLabelText(/API key for Grafana/i);
  const region = field.closest(".api-key-reveal") as HTMLElement;
  expect(region).toHaveAttribute("role", "alert");
  expect(region).toHaveAttribute("aria-live", "assertive");
  // The accessible name has to carry the warning: the visible text sits in a
  // sibling node a screen reader will not tie to the field.
  expect(field).toHaveAccessibleName(/will not be shown again/i);
  expect(document.activeElement).toBe(field);
});

test("a refresh failure after a successful revoke still says the key is gone", async () => {
  // The worst case: the revoke is irreversible, so reporting a bare error over
  // a stale table that still lists the key as Active tells the operator the
  // opposite of what happened.
  renderSection([makeKey({ name: "Grafana" })]);
  mocked.revoke.mockResolvedValue({ ok: true });
  mocked.list.mockRejectedValue(new Error("Postgres is not running"));

  await revoke("Grafana");
  await waitFor(() => expect(mocked.revoke).toHaveBeenCalled());
  expect(await screen.findByText(/Grafana revoked/i)).toBeVisible();
  expect(screen.getByText(/could not be refreshed/i)).toBeVisible();
});

test("a successful toggle uses the saved key without requesting the list again", async () => {
  renderSection([makeKey({ name: "Grafana", enabled: true })]);
  mocked.update.mockResolvedValue({ key: makeKey({ enabled: false }) });
  mocked.list.mockRejectedValue(new Error("Postgres is not running"));

  fireEvent.click(await screen.findByRole("button", { name: "Disable Grafana" }));
  await waitFor(() => expect(mocked.update).toHaveBeenCalled());
  expect(await screen.findByRole("button", { name: "Enable Grafana" })).toHaveTextContent("Disabled");
  expect(mocked.list).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/could not be refreshed/i)).toBeNull();
});

test("a failed toggle keeps the original key state", async () => {
  renderSection([makeKey({ name: "Grafana" })]);
  mocked.update.mockRejectedValue(new Error("Could not save this key."));
  fireEvent.click(await screen.findByRole("button", { name: "Disable Grafana" }));
  await screen.findByText("Could not save this key.");
  expect(screen.getByRole("button", { name: "Disable Grafana" })).toHaveTextContent("Enabled");
  expect(screen.getByRole("button", { name: "Disable Grafana" })).toBeEnabled();
});

test("expired keys show their actual state and cannot be re-enabled by the toggle", async () => {
  renderSection([makeKey({ name: "Old bot", expired: true, enabled: false })]);
  expect(await screen.findByRole("button", { name: "Expired Old bot" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Expired Old bot" })).toHaveTextContent("Expired");
  expect(await revokeButton("Old bot")).toBeEnabled();
});

test("the key control shows progress until the saved state is returned", async () => {
  renderSection([makeKey({ name: "Grafana" })]);
  let finish!: (value: { key: ApiKey }) => void;
  mocked.update.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  fireEvent.click(await screen.findByRole("button", { name: "Disable Grafana" }));
  expect(screen.getByRole("button", { name: "Disable Grafana" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Disable Grafana" })).toHaveTextContent("Updating");
  expect(screen.getByRole("button", { name: "Disable Grafana" })).toHaveAttribute("aria-busy", "true");
  await act(async () => { finish({ key: makeKey({ enabled: false }) }); });
  expect(screen.getByRole("button", { name: "Enable Grafana" })).toHaveClass("is-disabled");
  expect(screen.getByRole("button", { name: "Enable Grafana" })).toBeEnabled();
});

test("every segment's accessible name contains its visible label", async () => {
  // WCAG 2.5.3 Label in Name: a voice-control user says what they can see, so
  // "None" must appear in the name, not be replaced by "No access to bases".
  renderSection([]);
  await openCreateForm();

  for (const group of screen.getAllByRole("radiogroup")) {
    for (const radio of within(group).getAllByRole("radio")) {
      const visible = radio.parentElement?.querySelector("span")?.textContent ?? "";
      const accessible = radio.getAttribute("aria-label") ?? "";
      expect(visible.length).toBeGreaterThan(0);
      expect(accessible.toLowerCase()).toContain(visible.toLowerCase());
    }
  }
});

test("the details show when and from where a key was used, and its limit", async () => {
  renderSection([makeKey({ name: "Grafana", scopes: { players: ["players:read"] }, lastUsedIp: "192.0.2.10", rateLimitPerMinute: 45 })]);
  await revokeButton("Grafana");
  const details = screen.getByRole("dialog", { name: "API Key Grafana" });
  expect(within(details).getByText("192.0.2.10")).toBeVisible();
  expect(within(details).getByText("45")).toBeVisible();
  expect(within(details).getByText("players:read")).toBeVisible();
});

test("a catalog failure explains itself instead of leaving the form a dead end", async () => {
  // list and catalog fail for different reasons. Promise.all used to reject the
  // whole refresh on a catalog failure, blank the key list, and leave the create
  // form with an empty scope grid and Create permanently disabled -- with only
  // "Grant at least one namespace first" to explain it.
  mocked.list.mockResolvedValue({ keys: [makeKey({ name: "Grafana" })] });
  mocked.catalog.mockRejectedValue(new Error("Catalog unavailable"));
  render(<ApiKeysSection confirmAction={vi.fn()} />);

  // The key list still renders -- a catalog failure is not a list failure.
  expect(await screen.findByText("Grafana")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: /create key/i }));
  expect(await screen.findByText(/could not be loaded/i)).toBeVisible();
  expect(screen.getByText(/Catalog unavailable/i)).toBeVisible();
});

test("a catalog refresh failure says the list may be stale, not that nothing can be chosen", async () => {
  // Create/revoke refresh the catalog. A failure there leaves the
  // previously loaded catalog fully rendered, so claiming "no permissions can
  // be chosen" while 18 rows sit on screen with Create enabled is simply false.
  renderSection([makeKey({ name: "Grafana", enabled: true })]);
  mocked.revoke.mockResolvedValue({ ok: true });

  fireEvent.click(await screen.findByRole("button", { name: /create key/i }));
  await screen.findByLabelText("Access level for players");

  // Catalog starts healthy, then fails on the post-mutation refresh.
  mocked.catalog.mockRejectedValue(new Error("SIMULATED outage"));
  await revoke("Grafana");

  expect(await screen.findByText(/could not be refreshed, so it may be out of date/i)).toBeVisible();
  expect(screen.queryByText(/no permissions can be chosen/i)).toBeNull();
  // The grid really is still usable, which is why the other wording would lie.
  expect(screen.getByLabelText("Access level for players")).toBeInTheDocument();
});

test("the scopes cell carries a title so long grants stay readable", async () => {
  // The global `td { max-width: 360px }` ellipses this column, and it is the one
  // that says what the key can actually do.
  renderSection([makeKey({ name: "Grafana", scopes: { players: "read", bases: "write", maps: "read" } })]);
  const cell = await screen.findByTitle("Bases RW, Maps R, Players R");
  expect(cell).toBeVisible();
  expect(cell).toHaveTextContent("Bases (Write), Maps, Players");
});

test("surfaces a load failure instead of rendering an empty list as success", async () => {
  mocked.list.mockRejectedValue(new Error("Postgres is not running"));
  mocked.catalog.mockResolvedValue({ namespaces: CATALOG });
  render(<ApiKeysSection confirmAction={vi.fn()} />);
  expect(await screen.findByText(/Postgres is not running/i)).toBeVisible();
});

test("Realtime Data is its own read-only row in the scope grid", async () => {
  mocked.list.mockResolvedValue({ keys: [] });
  mocked.catalog.mockResolvedValue({ namespaces: [
    ...CATALOG,
    { namespace: "realtime", readActions: ["realtime:read"], writeActions: [], supportsWrite: false }
  ] });
  render(<ApiKeysSection confirmAction={vi.fn().mockResolvedValue(true)} />);
  await openCreateForm();
  expect(screen.getByText("Realtime Data")).toBeVisible();
  const group = screen.getByLabelText("Access level for realtime");
  expect(within(group).getByRole("radio", { name: /^None/ })).toBeInTheDocument();
  expect(within(group).getByRole("radio", { name: /^Read realtime/ })).toBeInTheDocument();
  expect(within(group).queryByRole("radio", { name: /Read\+Write/ })).toBeNull();
});

test("searching permissions preserves grants outside the visible results", async () => {
  renderSection([]);
  mocked.create.mockResolvedValue({ key: makeKey(), secret: "test-key-value" });
  await openCreateForm();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Map Viewer" } });
  fireEvent.click(screen.getByLabelText("Read players"));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Permissions" }), { target: { value: "BASES" } });
  expect(screen.queryByLabelText("Access level for players")).toBeNull();
  fireEvent.click(screen.getByLabelText(/Read\+write for bases/i));
  expect(screen.getByText("2 of 4 areas selected.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /^Create Key$/i }));
  await waitFor(() => expect(mocked.create).toHaveBeenCalledWith(expect.objectContaining({ scopes: { players: "read", bases: "write" } })));
});

test("an empty search can be cleared without losing permissions", async () => {
  renderSection([]);
  await openCreateForm();
  fireEvent.click(screen.getByLabelText("Read players"));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Permissions" }), { target: { value: "no-such-permission" } });
  expect(screen.getByText("No permissions match your search.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear Search" }));
  expect(screen.getByLabelText("Read players")).toBeChecked();
});

test("Clear All also removes permissions hidden by a search", async () => {
  renderSection([]);
  await openCreateForm();
  fireEvent.click(screen.getByLabelText("Read players"));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Permissions" }), { target: { value: "bases" } });
  await preset("Clear All");
  expect(screen.getByText(/Nothing selected/)).toBeVisible();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search Permissions" }), { target: { value: "" } });
  expect(screen.getByLabelText(/None.*no access to players/i)).toBeChecked();
});

describe("the refusal row", () => {
const DENIED = { lastDeniedAt: "2026-12-10T08:13:16.000Z", lastDeniedAction: "bases:export-backup" };

test("marks a key with a refused request and names it in the key's details", async () => {
  renderSection([makeKey({ id: "a1", name: "Backup job", ...DENIED }), makeKey({ id: "b2", name: "Grafana" })]);
  expect(await screen.findByText("Refused Request")).toBeVisible();
  expect(within(screen.getByText("Refused Request").closest<HTMLElement>("[role=listitem]")!).getByText("Backup job")).toBeVisible();
  await revokeButton("Backup job");
  const notice = await screen.findByRole("status");
  expect(within(notice).getByText("bases:export-backup")).toBeVisible();
  expect(within(notice).getByText("Last refused request")).toBeVisible();
  expect(within(notice).getByText(new Date(DENIED.lastDeniedAt).toLocaleString())).toBeVisible();
  expect(within(screen.getByRole("dialog", { name: "API Key Backup job" })).getByText("bases:export-backup")).toBeVisible();
  expect(screen.getAllByRole("status")).toHaveLength(1);
});

test("shows no refusal row for a key that was never refused", async () => {
  renderSection([makeKey({ name: "Grafana" })]);
  await screen.findByText("Grafana");
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByText("Last refused request")).toBeNull();
});

test("Dismiss sends only clearLastDenied and removes the row", async () => {
  renderSection([makeKey({ name: "Backup job", ...DENIED })]);
  mocked.update.mockResolvedValue({ key: makeKey({ name: "Backup job" }) });

  await revokeButton("Backup job");
  fireEvent.click(await screen.findByRole("button", { name: "Dismiss the refusal for Backup job" }));
  await waitFor(() => expect(mocked.update).toHaveBeenCalledWith("7f3c1a9b", { clearLastDenied: true }));
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
});

test("a failed Dismiss keeps the row and says why", async () => {
  renderSection([makeKey({ name: "Backup job", ...DENIED })]);
  mocked.update.mockRejectedValue(new Error("That API key no longer exists."));

  await revokeButton("Backup job");
  fireEvent.click(await screen.findByRole("button", { name: "Dismiss the refusal for Backup job" }));
  expect(await screen.findByText("That API key no longer exists.")).toBeVisible();
  expect(screen.getByRole("status")).toBeVisible();
});
});
