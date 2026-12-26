import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { api } from "../../api/client";
import { IamPolicyEditor } from "./IamPolicyEditor";
// Vite raw-import suffix, resolved by Vite's transform pipeline at build/test
// time. Vite 8's own bundled types now declare "*?raw" as an ambient module
// (confirmed: the @ts-expect-error this line previously needed -- to suppress
// a real TS error under Vite 6 -- became a TS2578 "unused directive" error
// the moment the Vite 6 -> 8 upstream bump landed, since TS no longer errors
// on this import at all).
import iamPolicyEditorSource from "./IamPolicyEditor.tsx?raw";
import stylesheet from "../../styles.css?raw";

// Regression tests for three IAM-editor contract bugs found in review:
//   (a) save issued POST {tier,statements} but the route is PUT {whole store}
//   (b) the Test tab called a server route whose contract it did not match
//   (c) the owner tier's string Action ("*") crashed toggleAction, and a
//       wildcard-granted checkbox silently snapped back
vi.mock("../../api/client", () => ({ api: vi.fn() }));
const mockApi = vi.mocked(api);

const CATALOG = {
  policies: {
    owner: { version: 1, tier: "owner", statements: [{ Effect: "Allow", Action: "*" }] }, // STRING Action -> case (c)
    admin: { version: 1, tier: "admin", statements: [{ Effect: "Allow", Action: ["server:*"] }, { Effect: "Deny", Action: ["settings:*"] }] },
    moderator: { version: 1, tier: "moderator", statements: [{ Effect: "Allow", Action: ["server:read"] }] },
    player: { version: 1, tier: "player", statements: [{ Effect: "Allow", Action: ["server:read"] }] },
  },
  actions: ["POST /api/server/restart", "GET /api/server", "POST /api/settings/admin-password"],
  actionMap: {
    "POST /api/server/restart": "server:restart",
    "GET /api/server": "server:read",
    "POST /api/settings/admin-password": "settings:change-password",
  },
  // players:kick is a parameterized-route action: it has NO literal actionMap
  // key, so it exists only here. regression -- the grid must still show it.
  allActions: ["server:restart", "server:read", "settings:change-password", "players:kick"],
  namespaces: {},
};

function mockLoad() {
  mockApi.mockImplementation((path: string, opts?: RequestInit) => {
    if (path === "/api/settings/iam/policies" && (!opts || opts.method === undefined)) {
      return Promise.resolve(structuredClone(CATALOG) as never);
    }
    if (path === "/api/settings/iam/policy" && opts?.method === "PUT") {
      return Promise.resolve({ ok: true, policies: JSON.parse(String(opts.body)) } as never);
    }
    return Promise.reject(new Error(`unexpected api call: ${opts?.method || "GET"} ${path}`));
  });
}

// Regression test for the exact bug reported on upstream PR #202: when the initial GET /api/settings/iam/policies request
// fails, the component used to `return` its "Failed to load" error section
// immediately after the load effect -- BEFORE the several useMemo Hooks
// declared further down the component body. The very first render (catalog
// and loadError both still their initial falsy values) always fell through
// past that early return and called every Hook; the RE-render triggered by
// the failed fetch's setLoadError(true) then hit the early return and
// called fewer Hooks than the first render did, which React detects and
// throws "Rendered fewer hooks than expected" for -- crashing the one render
// that was supposed to show Retry, instead of showing it.
describe("IamPolicyEditor: a failed initial load shows Retry instead of crashing (review finding)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("renders the Failed-to-load / Retry section, without throwing a hooks-order error, when the policy fetch rejects", async () => {
    mockApi.mockImplementation(() => Promise.reject(new Error("network error")));
    render(<IamPolicyEditor />);
    // Before the fix, this render throws ("Rendered fewer hooks than
    // expected") instead of ever reaching this text.
    expect(await screen.findByText("Could Not Load Access Rules")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});

describe("IamPolicyEditor server contracts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps each access level's draft while switching levels and hides technical action names by default", async () => {
    mockLoad();
    render(<IamPolicyEditor />);
    await screen.findByRole("button", { name: "Admin" });
    expect(screen.queryByText("players:kick")).toBeNull();
    fireEvent.click(screen.getByLabelText("Show Technical Names"));
    expect(screen.getByText("players:kick")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Advanced JSON" }));
    const editor = document.querySelector("textarea.iam-json-textarea") as HTMLTextAreaElement;
    const draft = '[{"Effect":"Allow","Action":["players:kick"]}]';
    fireEvent.change(editor, { target: { value: draft } });
    fireEvent.click(screen.getByRole("button", { name: "Moderator" }));
    fireEvent.click(screen.getByRole("button", { name: "Admin" }));
    expect(editor.value).toBe(draft);
    expect(mockApi).not.toHaveBeenCalledWith("/api/settings/iam/policy", expect.anything());
  });

  it("renders a checkbox for a parameterized-route action present only in allActions (players:kick)", async () => {
    mockLoad();
    render(<IamPolicyEditor />);
    // players:kick has no actionMap route key; before the fix the grid iterated
    // only actionMap values and this action never appeared (raw-JSON only).
    expect(await screen.findByRole("checkbox", { name: /Kick/ })).toBeTruthy();
  });

  it("#5 save PUTs the whole tier-keyed store, not POST {tier, statements}", async () => {
    mockLoad();
    render(<IamPolicyEditor />);
    fireEvent.click(await screen.findByText("Save Admin Access"));

    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith(
        "/api/settings/iam/policy",
        expect.objectContaining({ method: "PUT" })
      )
    );
    const putCall = mockApi.mock.calls.find(([p, o]) => p === "/api/settings/iam/policy" && (o as RequestInit)?.method === "PUT")!;
    const body = JSON.parse(String((putCall[1] as RequestInit).body));
    // Every tier is present (whole store), with admin's edited document in place.
    expect(Object.keys(body).sort()).toEqual(["admin", "moderator", "owner", "player"]);
    expect(body.admin.statements).toEqual(CATALOG.policies.admin.statements);
    // Never the broken POST-single-document shape.
    expect(mockApi).not.toHaveBeenCalledWith("/api/settings/iam/policy", expect.objectContaining({ method: "POST" }));
  });

  it("Test tab evaluates the draft locally and honors Deny, with no /policy/test call", async () => {
    mockLoad();
    render(<IamPolicyEditor />);
    fireEvent.click(await screen.findByText("Preview"));

    // admin: server:* -> server:restart + server:read allowed (2); settings:* Deny -> change-password
    // denied, and players:kick is neither allowed nor denied so it default-denies too (2 denied).
    expect(await screen.findByText("2 Allowed")).toBeTruthy();
    expect(screen.getByText("2 Denied")).toBeTruthy();
    expect(mockApi).not.toHaveBeenCalledWith("/api/settings/iam/policy/test", expect.anything());
  });

  it("#7 the owner tier's string Action does not crash the grid, and a wildcard grant surfaces a hint instead of snapping back", async () => {
    mockLoad();
    render(<IamPolicyEditor />);
    fireEvent.click(await screen.findByText("Owner")); // string Action "*" -> would throw before the fix

    // The grid renders (owner sees everything allowed via "*") without throwing;
    // before the fix, toggleAction's s.Action.filter on the string "*" threw.
    const checkboxes = await screen.findAllByRole("checkbox");
    expect(checkboxes.length).toBeGreaterThan(0);
    fireEvent.click(checkboxes[1]); // wildcard-granted: cannot be toggled off by checkbox
    expect(await screen.findByText(/granted by a wildcard rule/i)).toBeTruthy();
  });

  it("action-centric grid: many routes sharing one IAM action render ONE checkbox (unchecking no longer clears siblings)", async () => {
    // GET /api/server, /status, /health all map to server:read. The old
    // route-centric grid drew THREE "Read" checkboxes and unchecking one cleared
    // the others (the reported bug). Action-centric => one "Read" checkbox.
    const dup = structuredClone(CATALOG) as { policies: typeof CATALOG.policies; actions: string[]; actionMap: Record<string, string>; allActions: string[]; namespaces: Record<string, unknown> };
    dup.actions = ["GET /api/server", "GET /api/server/status", "GET /api/server/health", "POST /api/server/restart"];
    dup.actionMap = {
      "GET /api/server": "server:read",
      "GET /api/server/status": "server:read",
      "GET /api/server/health": "server:read",
      "POST /api/server/restart": "server:restart",
    };
    mockApi.mockImplementation((path: string, opts?: RequestInit) => {
      if (path === "/api/settings/iam/policies" && (!opts || opts.method === undefined)) return Promise.resolve(dup as never);
      if (path === "/api/settings/iam/policy" && opts?.method === "PUT") return Promise.resolve({ ok: true, policies: JSON.parse(String(opts.body)) } as never);
      return Promise.reject(new Error("unexpected"));
    });
    render(<IamPolicyEditor />);
    fireEvent.click(await screen.findByText("Moderator")); // moderator allows exactly server:read (exact literal, toggleable)

    // 3 read routes collapse to ONE "Read" checkbox; one "Restart" too.
    await waitFor(() => expect(screen.getAllByText("Read").length).toBe(1));
    expect(screen.getAllByText("Restart").length).toBe(1);

    // Unchecking Read removes only server:read; save PUTs moderator without it.
    const readRow = screen.getByText("Read").closest("label")!;
    fireEvent.click(readRow.querySelector('input[type="checkbox"]')!);
    fireEvent.click(screen.getByText("Save Moderator Access"));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/settings/iam/policy", expect.objectContaining({ method: "PUT" })));
    const put = mockApi.mock.calls.find(([p, o]) => p === "/api/settings/iam/policy" && (o as RequestInit)?.method === "PUT")!;
    const body = JSON.parse(String((put[1] as RequestInit).body));
    const modActions = body.moderator.statements.flatMap((st: { Action: string[] }) => st.Action);
    expect(modActions).not.toContain("server:read");
  });

  it("#10 toggleAction's grant/revoke branch decision reads the freshly-parsed statements, not the outer allowedActions memo (review finding, source pin)", () => {
    // A DOM-event-timing reproduction of "two toggles fired before React
    // re-renders between them" is not reliably reproducible under jsdom/RTL
    // (each dispatched event is independently flushed by React's per-event
    // batching in this environment, even nested inside one act() call) --
    // actionGrantedByStatements' own behavior across chained statement lists
    // is covered directly in IamPolicyEditor.grouping.test.ts. This pins the
    // actual regression: toggleAction's branch decision must call
    // actionGrantedByStatements(stmts, ...) -- the freshly-parsed, in-flight
    // statement list -- never allowedActions.has(...), the memoized value
    // from the last completed render, which the first fix (c3b416d4) left in
    // place when it moved only the text mutation to a functional update.
    const src = iamPolicyEditorSource as string;
    const toggleActionStart = src.indexOf("const toggleAction = (iamAction: string) => {");
    expect(toggleActionStart).toBeGreaterThan(-1);
    const toggleActionBody = src.slice(toggleActionStart, toggleActionStart + 1200);
    expect(toggleActionBody).toMatch(/actionGrantedByStatements\(stmts,\s*iamAction\)/);
    expect(toggleActionBody).not.toMatch(/allowedActions\.has\(iamAction\)/);
  });
});

describe("IamPolicyEditor: ambiguous action labels get a plain-language explanation (live-testing finding)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("gives the Deny-locked, jargon-adjacent action players:give-item a description tooltip", async () => {
    // players:give-item is one of the players:mutate economy successors
    // (policy.js's CROWN_JEWEL_DENY_ACTIONS) -- its bare mechanical label
    // ("Give Item") is clear enough on its own that it isn't relabeled the
    // way the old, un-split "Mutate" was, but it still gets a tooltip so an
    // operator can see why it's blocked without leaving the grid.
    const dup = structuredClone(CATALOG) as { policies: typeof CATALOG.policies; actions: string[]; actionMap: Record<string, string>; allActions: string[]; namespaces: Record<string, unknown> };
    dup.policies.admin = {
      version: 1, tier: "admin",
      statements: [{ Effect: "Allow", Action: ["players:*"] }, { Effect: "Deny", Action: ["players:give-item"] }],
    };
    dup.actions = ["POST /api/players/give-item"];
    dup.actionMap = { "POST /api/players/give-item": "players:give-item" };
    dup.allActions = ["players:give-item"];
    mockApi.mockImplementation((path: string, opts?: RequestInit) => {
      if (path === "/api/settings/iam/policies" && (!opts || opts.method === undefined)) return Promise.resolve(dup as never);
      return Promise.reject(new Error("unexpected"));
    });
    render(<IamPolicyEditor />);
    fireEvent.click(await screen.findByText("Admin"));

    const label = await screen.findByText("Give Item");
    expect(label.getAttribute("title")).toMatch(/economy-inflation/i);
    const row = label.closest("label")!;
    expect(row.getAttribute("title")).toMatch(/economy-inflation/i);
    expect(row.getAttribute("title")).toMatch(/blocked by a deny rule/i);
  });

  it("relabels admin:vehicles:read so it doesn't read as the unrelated live-Vehicles-panel permission", async () => {
    const dup = structuredClone(CATALOG) as { policies: typeof CATALOG.policies; actions: string[]; actionMap: Record<string, string>; allActions: string[]; namespaces: Record<string, unknown> };
    dup.policies.admin = { version: 1, tier: "admin", statements: [{ Effect: "Allow", Action: ["admin:vehicles:read"] }] };
    dup.actions = ["GET /api/admin/vehicles/structured"];
    dup.actionMap = { "GET /api/admin/vehicles/structured": "admin:vehicles:read" };
    dup.allActions = ["admin:vehicles:read"];
    mockApi.mockImplementation((path: string, opts?: RequestInit) => {
      if (path === "/api/settings/iam/policies" && (!opts || opts.method === undefined)) return Promise.resolve(dup as never);
      return Promise.reject(new Error("unexpected"));
    });
    render(<IamPolicyEditor />);
    fireEvent.click(await screen.findByText("Admin"));

    expect(await screen.findByText("Vehicle Catalog")).toBeTruthy();
    expect(screen.queryByText("Vehicles Read")).toBeNull();
  });
});

describe("IamPolicyEditor: the Permissions grid is read-only while the JSON tab holds invalid JSON", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does not replace the draft with a single Allow when a box is clicked over unparseable JSON", async () => {
    mockLoad();
    render(<IamPolicyEditor />);
    fireEvent.click(await screen.findByText("Admin"));
    fireEvent.click(await screen.findByText("Advanced JSON"));
    const textarea = document.querySelector("textarea.iam-json-textarea") as HTMLTextAreaElement;
    const broken = '[{"Effect":"Allow","Action":["server:*"]},{"Effect":"Deny","Action":["settings:*"]},]'; // trailing comma
    fireEvent.change(textarea, { target: { value: broken } });
    fireEvent.click(screen.getByText("Permissions"));

    expect(await screen.findByRole("alert")).toHaveTextContent(/invalid JSON/i);
    const boxes = document.querySelectorAll('.iam-perm-row input[type="checkbox"]') as NodeListOf<HTMLInputElement>;
    expect(boxes.length).toBeGreaterThan(0);
    for (const box of boxes) expect(box).toBeDisabled();
    fireEvent.click(boxes[0]);

    fireEvent.click(screen.getByText("Advanced JSON"));
    const after = document.querySelector("textarea.iam-json-textarea") as HTMLTextAreaElement;
    expect(after.value).toBe(broken); // the operator's draft -- Deny block included -- is untouched
    expect(mockApi).not.toHaveBeenCalledWith("/api/settings/iam/policy", expect.objectContaining({ method: "PUT" }));
  });
});

// Findings UI-7, UI-8 and UI-9 from the headless UI pass.
describe("IamPolicyEditor: labels, one error message, sticky save bar (UI-7, UI-8, UI-9)", () => {
  beforeEach(() => vi.clearAllMocks());

  // The Settings and Other actions as the API catalog lists them, plus the
  // delete actions that used to collide under Bases and Vehicles.
  const SETTINGS = [
    "settings:read", "settings:write", "settings:change-password", "settings:change-port",
    "settings:enable-totp", "settings:disable-totp", "settings:regenerate-recovery-codes",
    "settings:enable-discord-oauth", "settings:disable-discord-oauth", "settings:forget-discord-oauth",
    "settings:discord-bot-read", "settings:discord-bot-disable", "settings:discord-bot-regenerate-token",
    "settings:discord-bot-oauth-config", "settings:discord-bot-oauth-secret",
    "settings:discord-bot-hosted-oauth", "settings:discord-bot-hosted-register",
  ];
  const OTHER = ["chat:configure", "chat:read", "community:suggest-translation", "realtime:read"];
  const DELETES = ["bases:delete", "bases:delete-item", "bases:bulk-delete-items", "vehicles:delete", "vehicles:delete-item", "vehicles:stored-delete", "vehicles:bulk-delete-items"];

  function mockCatalog(allActions: string[]) {
    const dup = { ...structuredClone(CATALOG), allActions };
    mockApi.mockImplementation((path: string, opts?: RequestInit) => {
      if (path === "/api/settings/iam/policies" && (!opts || opts.method === undefined)) return Promise.resolve(dup as never);
      if (path === "/api/settings/iam/policy" && opts?.method === "PUT") return Promise.reject(new Error("These actions do not exist and would have no effect: admin: nope:nope. The Permissions tab lists every valid action."));
      return Promise.reject(new Error("unexpected"));
    });
  }

  function groupLabels(groupName: string): string[] {
    const card = [...document.querySelectorAll(".iam-ns-card")].find((c) => c.querySelector(".iam-ns-name")?.textContent === groupName)!;
    return [...card.querySelectorAll('input[type="checkbox"]')].map((box) => (box.getAttribute("aria-label") || "").replace(`${groupName}: `, ""));
  }

  it("uses the Console's own words for Two Factor and Discord Sign In, never Totp or Oauth", async () => {
    mockCatalog([...SETTINGS, ...OTHER]);
    render(<IamPolicyEditor />);
    await waitFor(() => expect(document.querySelector(".iam-ns-card")).not.toBeNull());
    const labels = groupLabels("Settings");
    expect(labels).toContain("Turn Off Two Factor");
    expect(labels).toContain("Turn On Two Factor");
    expect(labels).toContain("Turn Off Discord Sign In");
    expect(labels).toContain("Remove Discord Sign In Setup");
    expect(labels.join(" ")).not.toMatch(/totp|oauth/i);
  });

  it("gives every Settings and Other action a one-line description", async () => {
    mockCatalog([...SETTINGS, ...OTHER]);
    render(<IamPolicyEditor />);
    await waitFor(() => expect(document.querySelector(".iam-ns-card")).not.toBeNull());
    for (const name of ["Settings", "Other"]) {
      const card = [...document.querySelectorAll(".iam-ns-card")].find((c) => c.querySelector(".iam-ns-name")?.textContent === name)!;
      const rows = card.querySelectorAll(".iam-perm-row").length;
      expect(rows).toBeGreaterThan(0);
      expect(card.querySelectorAll(".iam-perm-description").length).toBe(rows);
    }
  });

  it("no group shows two rows with the same label (Bases and Vehicles Delete, Other Read)", async () => {
    mockCatalog([...SETTINGS, ...OTHER, ...DELETES]);
    render(<IamPolicyEditor />);
    await waitFor(() => expect(document.querySelector(".iam-ns-card")).not.toBeNull());
    for (const name of ["Settings", "Other", "Bases", "Vehicles"]) {
      const labels = groupLabels(name);
      expect(new Set(labels).size, `${name}: ${labels.join(", ")}`).toBe(labels.length);
    }
    expect(groupLabels("Bases")).toEqual(expect.arrayContaining(["Delete Base", "Delete Container Item"]));
  });

  it("search finds an action by its on-screen label", async () => {
    mockCatalog([...SETTINGS]);
    render(<IamPolicyEditor />);
    fireEvent.change(await screen.findByLabelText("Search permissions"), { target: { value: "two factor" } });
    expect(groupLabels("Settings").sort()).toEqual(["Turn Off Two Factor", "Turn On Two Factor"]);
  });

  it("shows a failed save once, under the JSON box, with no API route in it", async () => {
    mockCatalog(["server:read"]);
    render(<IamPolicyEditor />);
    fireEvent.click(await screen.findByText("Advanced JSON"));
    fireEvent.click(screen.getByText("Save Admin Access"));
    await screen.findByText(/do not exist and would have no effect/);
    expect(screen.getAllByText(/do not exist and would have no effect/)).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/\/api\//);
  });

  it("shows a failed save in the footer when the JSON box is not on screen", async () => {
    mockCatalog(["server:read"]);
    render(<IamPolicyEditor />);
    fireEvent.click(await screen.findByText("Save Admin Access"));
    await screen.findByText(/do not exist and would have no effect/);
    expect(screen.getAllByText(/do not exist and would have no effect/)).toHaveLength(1);
  });

  it("keeps the Save bar in view with a sticky footer that covers the editor padding", () => {
    const rule = [...stylesheet.matchAll(/\.iam-policy-editor \.iam-editor-footer \{([^}]*)\}/g)].map((m) => m[1]).join(" ");
    expect(rule).toMatch(/position:\s*sticky/);
    expect(rule).toMatch(/bottom:\s*0/);
    expect(rule).toMatch(/background:/);
  });
});

describe("Access Control editor navigation", () => {
  it("moves focus between tabs without changing the selected view", async () => {
    mockLoad();
    render(<IamPolicyEditor />);
    const tab = await screen.findByRole("tab", { name: "Permissions" });
    tab.focus();
    fireEvent.keyDown(tab, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Advanced JSON" })).toHaveFocus();
    expect(tab).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(screen.getByRole("tab", { name: "Preview" })).toHaveFocus();
  });

  it("clears the last preview when the current draft cannot be evaluated", async () => {
    mockLoad();
    render(<IamPolicyEditor />);
    fireEvent.click(await screen.findByText("Preview"));
    expect(screen.getByText("Check Again")).toBeVisible();
    fireEvent.click(screen.getByText("Advanced JSON"));
    fireEvent.change(document.querySelector("textarea")!, { target: { value: "[" } });
    fireEvent.click(screen.getByText("Preview"));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByText("Check Again")).not.toBeInTheDocument();
  });
});
