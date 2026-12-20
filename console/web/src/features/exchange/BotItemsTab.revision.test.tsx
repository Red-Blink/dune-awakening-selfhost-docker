import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { marketBotItemsApi, type MarketBotItemRow } from "../../api/marketBotItems";
import { BotItemsTab } from "./BotItemsTab";
import { ApiError } from "../../api/client";
vi.mock("../../api/marketBotItems", () => ({ marketBotItemsApi: { list: vi.fn(), catalog: vi.fn(), save: vi.fn() } }));

const item = (id: string, patch: Partial<MarketBotItemRow> = {}): MarketBotItemRow => ({
  templateId:id,displayName:id,category:"weapons",qualityLevel:0,price:1000,listings:2,enabled:true,planPrice:1000,planListings:2,planEnabled:true,stackSize:1,inGamePrice:800,priceFactor:0.8,playerPrice:null,overridden:false,isNew:false,unsafe:false,...patch
});
const list = (rows: MarketBotItemRow[], revision = "first") => vi.mocked(marketBotItemsApi.list).mockResolvedValue({capabilities:{exchangeMarket:true},rows,revision,contentPacks:[]});
beforeEach(() => {vi.clearAllMocks();vi.mocked(marketBotItemsApi.save).mockResolvedValue({overrides:{},newItems:{}});});

it("retains the original draft and blocks direct and reviewed saves after a plan refresh", async () => {
  list([item("OldItem")]);
  const onError = vi.fn();
  const {rerender} = render(<BotItemsTab onError={onError} refreshKey={0}/>);
  await screen.findByText("OldItem");
  fireEvent.change(screen.getByRole("spinbutton",{name:"OldItem Price"}),{target:{value:"2000"}});
  expect(await screen.findByText("1 Unsaved Change")).toBeInTheDocument();
  list([item("DifferentItem")], "next");
  rerender(<BotItemsTab onError={onError} refreshKey={1}/>);
  await screen.findByText(/The market plan or saved items changed/);
  expect(screen.getByRole("spinbutton",{name:"OldItem Price"})).toHaveValue(2000);
  expect(screen.getByRole("button",{name:"Save Changes"})).toBeDisabled();
  fireEvent.click(screen.getByRole("button",{name:"Review Changes"}));
  const dialog = screen.getByRole("dialog",{name:"Review Changes"});
  expect(within(dialog).getByText("OldItem")).toBeInTheDocument();
  expect(within(dialog).getByRole("button",{name:"Save Changes"})).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("button",{name:"Back"}));
  expect(marketBotItemsApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"Discard Changes and Reload"}));
  await screen.findByText("DifferentItem");
  expect(screen.queryByText("1 Unsaved Change")).not.toBeInTheDocument();
});

it("retains drafts across a same-revision refresh and submits that revision", async () => {
  list([item("OldItem")]);
  const {rerender} = render(<BotItemsTab onError={vi.fn()} refreshKey={0}/>);
  await screen.findByText("OldItem");
  fireEvent.change(screen.getByRole("spinbutton",{name:"OldItem Price"}),{target:{value:"2000"}});
  list([item("OldItem",{playerPrice:1100})]);
  rerender(<BotItemsTab onError={vi.fn()} refreshKey={1}/>);
  await waitFor(()=>expect(screen.getByRole("button",{name:"Save Changes"})).toBeEnabled());
  fireEvent.click(screen.getByRole("button",{name:"Save Changes"}));
  await waitFor(()=>expect(marketBotItemsApi.save).toHaveBeenCalledWith({revision:"first",overrides:{OldItem:{"0":{price:2000}}},newItems:{},removedNewItems:[]}));
});

it("retains and blocks a draft when the server rejects a concurrent plan revision", async () => {
  list([item("OldItem")]);
  vi.mocked(marketBotItemsApi.save).mockRejectedValue(new ApiError("The plan changed",409));
  render(<BotItemsTab onError={vi.fn()}/>);
  await screen.findByText("OldItem");
  fireEvent.change(screen.getByRole("spinbutton",{name:"OldItem Price"}),{target:{value:"2000"}});
  fireEvent.click(screen.getByRole("button",{name:"Save Changes"}));
  await screen.findByText(/The market plan or saved items changed/);
  expect(screen.getByRole("spinbutton",{name:"OldItem Price"})).toHaveValue(2000);
  expect(screen.getByRole("button",{name:"Save Changes"})).toBeDisabled();
  expect(screen.getByText("1 Unsaved Change")).toBeInTheDocument();
});
