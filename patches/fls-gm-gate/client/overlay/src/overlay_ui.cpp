#include "overlay_ui.h"
#include "dune_theme.h"
#include "gm_catalog.h"
#include "bridge.h"

#include <cstdio>
#include <cstring>
#include <cmath>
#include <string>
#include <vector>
#include <algorithm>
#include <cctype>
#include <unordered_map>

using namespace DuneTheme;

namespace OverlayUI {

UiPrefs g_Prefs;

namespace {

// 0=Player, 1=Items&Sets, 2=Vehicles&Map, 3=World&Weather, 4=Build&AI, 5=Worm&Spice, 6=Debug&Tools,
// 7=Server&Log, 8=Quick Cheats (shown first and selected when the interface opens).
int  s_ActiveTab = 8;

// ---- Tab 0: Player ----
float s_SpeedMult = 1.0f;
float s_MoveSpeed = 1.0f;
int   s_H2oLevel  = 100;
int   s_HealthVal = 150;
float s_EyesOfIbadVal = 0.0f;
float s_OverrideDmgVal = 100.0f;
char  s_StatNameBuf[96] = "Health";
float s_StatVal = 100.0f;
char  s_AttrNameBuf[96] = "MaxHealth";
float s_AttrVal = 500.0f;

// ---- Tab 1: Items & Sets ----
char s_ItemSearch[128] = "";
int  s_ItemCatIdx = 0;
int  s_ItemTierFilter = -1; // -1=All, 0..6
int  s_ItemSortMode = 0;    // 0=T1->T6, 1=T6->T1, 2=A-Z
int  s_SelectedItemIdx = 0;
int  s_ItemQty = 1;
int  s_ItemQuality = 0;
float s_ItemDurability = 1.0f;
int  s_SelectedSetTier = 0; // 0=All, 1..6
int  s_SelectedSetIdx = 0;

unsigned long long s_CachedCatalogVer = 0;
std::vector<DynamicItem>    s_CachedItems;
std::vector<DynamicSet>     s_CachedSets;
std::vector<DynamicVehicle> s_CachedVehicles;
std::vector<int>            s_FilteredItemIndices;
bool s_ItemFilterDirty = true;

// ---- Tab 2: Vehicles & Map ----
int  s_SelectedVehicleIdx = 0;
char s_VehicleTemplateBuf[96] = "Default";
char s_TpX[32] = "-62220";
char s_TpY[32] = "304371";
char s_TpZ[32] = "1687";
char s_TpPlayer[64] = "";
char s_TpLocBuf[96] = "";
char s_TpMapBuf[96] = "";
float s_PatrolSpeedMult = 1.0f;

// ---- Tab 3: World & Weather ----
float s_TimeOfDay = 12.0f;
float s_TimeSpeed = 1.0f;
int   s_GlobalBiomeIdx = 0;
float s_StormDist = 4000.0f;   // metres, as in the classic admin panel
float s_StormPathStart[3] = { 0.0f, 0.0f, 0.0f };
float s_StormPathEnd[2] = { 0.0f, 0.0f };
float s_StormScale = 1.0f;
float s_StormSpeed = 1.0f;
bool  s_StormLarge = false;
bool  s_StormNoBuildup = false;
bool  s_StormSkipFade = false;
int   s_CoriolisStage = 1;
int   s_CoriolisSkipSec = 0;

// ---- Tab 4: Build & AI ----
char  s_BuildingBpBuf[96] = "";
float s_BuildingX = 0.0f;
float s_BuildingY = 0.0f;
float s_StabTimeLeft = 3600.0f;
char  s_SpawnAiBuf[96] = "";
int   s_SpawnAiCount = 1;
char  s_SpawnActorBuf[96] = "";
char  s_SpawnActorTplBuf[96] = "";
float s_SpawnActorHeight = 600.0f;    // classic panel defaults
float s_SpawnActorMaxDist = 2000.0f;
bool  s_SpawnActorPersistent = true;

// ---- Tab 5: Worm & Spice ----
bool  s_WormSystemEnabled = true;
bool  s_WormImmune = false;
bool  s_WormLoopAnim = false;
float s_WormThreatScore = 100.0f;
int   s_WormIndex = 0;
float s_WormTpHeight = 1500.0f;
int   s_WormBreachIdx = 0;
int   s_WormAttackIdx = 0;
int   s_WormAttackDiff = 0;
int   s_WormAttackEnding = 0;
int   s_WormVertAttackIdx = 0;
int   s_WormIdleIdx = 0;
int   s_SpiceConsumeAmt = 100;
float s_SpiceAddictionLvl = 1.0f;
float s_SpiceExposureVal = 50.0f;
float s_SpiceToleranceVal = 50.0f;
bool  s_SpiceVisionPlayer = false;
char  s_SpiceVisionCue[96] = "";

// ---- Tab 7: Server & Log ----
char s_ConsoleInput[256] = "";
std::vector<std::string> s_CmdHistory;
int  s_HistoryPos = -1;

static std::string ToLowerCopy(const std::string& s) {
    std::string out = s;
    std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) { return (char)std::tolower(c); });
    return out;
}

static const char* TierShortName(int tier) {
    switch (tier) {
        case 1: return "T1";
        case 2: return "T2";
        case 3: return "T3";
        case 4: return "T4";
        case 5: return "T5";
        case 6: return "T6";
        default: return "T0";
    }
}

static ImU32 TierColor(int tier) {
    switch (tier) {
        case 1: return IM_COL32(204, 146, 98, 255);  // Copper
        case 2: return IM_COL32(182, 192, 202, 255); // Iron
        case 3: return IM_COL32(133, 183, 235, 255); // Steel
        case 4: return IM_COL32(155, 230, 189, 255); // Aluminum
        case 5: return IM_COL32(190, 150, 238, 255); // Duraluminum
        case 6: return COL_TITLE;                    // Plastanium
        default: return COL_TEXT_MUTED;
    }
}

static void SyncDynamicCatalogsIfChanged() {
    int ver = g_Bridge.GetCatalogVersion();
    if (ver != (int)s_CachedCatalogVer) {
        s_CachedCatalogVer = (unsigned long long)ver;
        s_CachedItems    = g_Bridge.GetItemsSnapshot();
        s_CachedSets     = g_Bridge.GetSetsSnapshot();
        s_CachedVehicles = g_Bridge.GetVehiclesSnapshot();
        s_ItemFilterDirty = true;
        if (s_SelectedVehicleIdx >= (int)s_CachedVehicles.size()) s_SelectedVehicleIdx = 0;
        if (s_SelectedSetIdx >= (int)s_CachedSets.size()) s_SelectedSetIdx = 0;
    }
}

static void RebuildFilteredItems() {
    static const char* kCatNames[] = {
        "All", "Weapons", "Armor", "Resources", "Tools", "Consumables", "Schematics", "Buildables", "Modules"
    };
    const char* wantedCat = kCatNames[std::clamp(s_ItemCatIdx, 0, 8)];
    std::string q = ToLowerCopy(s_ItemSearch);

    s_FilteredItemIndices.clear();
    s_FilteredItemIndices.reserve(s_CachedItems.size());

    for (int i = 0; i < (int)s_CachedItems.size(); ++i) {
        const auto& it = s_CachedItems[i];
        if (s_ItemCatIdx != 0 && it.category != wantedCat) continue;
        if (s_ItemTierFilter >= 0 && it.tier != s_ItemTierFilter) continue;
        if (!q.empty()) {
            if (ToLowerCopy(it.name).find(q) == std::string::npos &&
                ToLowerCopy(it.id).find(q) == std::string::npos) {
                continue;
            }
        }
        s_FilteredItemIndices.push_back(i);
    }

    std::sort(s_FilteredItemIndices.begin(), s_FilteredItemIndices.end(), [](int a, int b) {
        const auto& ia = s_CachedItems[a];
        const auto& ib = s_CachedItems[b];
        if (s_ItemSortMode == 0) {
            int ta = (ia.tier > 0) ? ia.tier : 99;
            int tb = (ib.tier > 0) ? ib.tier : 99;
            if (ta != tb) return ta < tb;
            return ia.name < ib.name;
        } else if (s_ItemSortMode == 1) {
            if (ia.tier != ib.tier) return ia.tier > ib.tier;
            return ia.name < ib.name;
        }
        return ia.name < ib.name;
    });

    if (s_SelectedItemIdx >= (int)s_FilteredItemIndices.size()) s_SelectedItemIdx = 0;
    s_ItemFilterDirty = false;
}

static void ToggleFlagWithExclusivity(const GmFlagDef& f, bool val) {
    g_Bridge.SetFlagLocal(f.id, val);
    // Keep WeaponInfiniteAmmo (No Reload) and WeaponInfiniteAmmoReload mutually exclusive
    if (val && std::strcmp(f.id, "infammo") == 0 && g_Bridge.GetFlag("infammoreload")) {
        g_Bridge.SetFlagLocal("infammoreload", false);
        g_Bridge.SendCommand("WeaponInfiniteAmmoReload 0");
    } else if (val && std::strcmp(f.id, "infammoreload") == 0 && g_Bridge.GetFlag("infammo")) {
        g_Bridge.SetFlagLocal("infammo", false);
        g_Bridge.SendCommand("WeaponInfiniteAmmo 0");
    }
    g_Bridge.SendCommand(BuildFlagCommand(f, val));
}

// ---- Filterable picker (text field + list that opens on click) -------------
// PickerField draws the text field; PickerList draws the matching options below
// the row (call it after any SameLine siblings). Typing filters the list
// (case-insensitive substring); clicking an entry fills the field. Free text
// still works for values that are not in the list.
static std::unordered_map<std::string, bool> s_PickerOpen;

static void PickerField(const char* id, const char* hint, char* buf, size_t bufSize, float width) {
    ImGui::PushItemWidth(width);
    ImGui::InputTextWithHint(id, hint, buf, bufSize);
    ImGui::PopItemWidth();
    if (ImGui::IsItemActivated()) s_PickerOpen[id] = true;
    if (ImGui::IsItemActive()) s_PickerOpen[std::string(id) + "#active"] = true;
    else s_PickerOpen[std::string(id) + "#active"] = false;
}

static void PickerList(const char* id, char* buf, size_t bufSize, const std::vector<std::string>& options,
                       float width, const char* emptyHint) {
    if (!s_PickerOpen[id]) return;
    std::string filter(buf);
    std::transform(filter.begin(), filter.end(), filter.begin(), [](unsigned char c) { return (char)std::tolower(c); });
    std::vector<const std::string*> matches;
    for (const auto& opt : options) {
        if (!filter.empty()) {
            std::string low(opt);
            std::transform(low.begin(), low.end(), low.begin(), [](unsigned char c) { return (char)std::tolower(c); });
            if (low.find(filter) == std::string::npos) continue;
        }
        matches.push_back(&opt);
        if (matches.size() >= 300) break;
    }
    float rows = matches.empty() ? 1.0f : (float)std::min<size_t>(matches.size(), 8);
    ImGui::BeginChild((std::string(id) + "##list").c_str(), ImVec2(width, rows * 22.0f + 10.0f), true);
    if (options.empty()) {
        ImGui::TextDisabled("%s", emptyHint);
    } else if (matches.empty()) {
        ImGui::TextDisabled("No match - the typed value is sent as is.");
    }
    for (const auto* m : matches) {
        if (ImGui::Selectable(m->c_str())) {
            std::snprintf(buf, bufSize, "%s", m->c_str());
            s_PickerOpen[id] = false;
        }
    }
    bool listHovered = ImGui::IsWindowHovered(ImGuiHoveredFlags_ChildWindows);
    ImGui::EndChild();
    bool fieldActive = s_PickerOpen[std::string(id) + "#active"];
    if (!fieldActive && !listHovered && ImGui::IsMouseClicked(ImGuiMouseButton_Left)) s_PickerOpen[id] = false;
    if (ImGui::IsKeyPressed(ImGuiKey_Escape)) s_PickerOpen[id] = false;
}

static void RenderFlagGrid(const std::vector<GmFlagDef>& flags, float availW, int cols = 3) {
    float gap = 8.0f;
    float colW = (availW - gap * (cols - 1)) / (float)cols;
    for (size_t i = 0; i < flags.size(); ++i) {
        if (i % cols != 0) ImGui::SameLine(0, gap);
        bool val = g_Bridge.GetFlag(flags[i].id);
        char cid[64];
        std::snprintf(cid, sizeof(cid), "##flg_%s", flags[i].id);
        if (DuneFlagToggleCard(cid, flags[i].label, flags[i].cmdHint, &val, colW, 48.0f)) {
            ToggleFlagWithExclusivity(flags[i], val);
        }
    }
}

static int ConsoleInputCallback(ImGuiInputTextCallbackData* data) {
    if (data->EventFlag == ImGuiInputTextFlags_CallbackHistory) {
        if (s_CmdHistory.empty()) return 0;
        if (data->EventKey == ImGuiKey_UpArrow) {
            if (s_HistoryPos == -1) s_HistoryPos = (int)s_CmdHistory.size() - 1;
            else if (s_HistoryPos > 0) s_HistoryPos--;
        } else if (data->EventKey == ImGuiKey_DownArrow) {
            if (s_HistoryPos != -1) {
                s_HistoryPos++;
                if (s_HistoryPos >= (int)s_CmdHistory.size()) s_HistoryPos = -1;
            }
        }
        const char* str = (s_HistoryPos >= 0) ? s_CmdHistory[s_HistoryPos].c_str() : "";
        data->DeleteChars(0, data->BufTextLen);
        data->InsertChars(0, str);
    }
    return 0;
}

// ============================================================================
// TAB 0: PLAYER (Vitals, All Player Flags, Speed/HP/H2O/EyesOfIbad, Stat Overrides, Profiles)
// ============================================================================
static void RenderTabPlayer(float availW) {
    DrawSectionHeader("Quick Player Actions", "Direct ServerExecRPC -> UDuneCheatManager");
    {
        bool flyOn = g_Bridge.GetFlag("fly");
        float gap = 8.0f;
        float cardW = (availW - gap * 5.0f) / 6.0f;
        ImVec2 csz(cardW, 66.0f);

        if (DuneQuickCard("##q_h2o", "Fill H2O", "sethydration 100", 5, false, false, csz)) {
            s_H2oLevel = 100;
            g_Bridge.SendCommand("sethydration 100");
        }
        ImGui::SameLine(0, gap);
        if (DuneQuickCard("##q_hp", "Full Health", "SetPlayerHealth 150", 6, false, false, csz)) {
            s_HealthVal = 150;
            g_Bridge.SendCommand("SetPlayerHealth 150");
        }
        ImGui::SameLine(0, gap);
        if (DuneQuickCard("##q_fly", "Fly Mode", "F9 • Fly / Walk", 7, flyOn, false, csz)) {
            flyOn = !flyOn;
            g_Bridge.SetFlagLocal("fly", flyOn);
            g_Bridge.SendCommand(flyOn ? "Fly" : "Walk");
        }
        ImGui::SameLine(0, gap);
        if (DuneQuickCard("##q_ghost", "Ghost / Noclip", "Ghost", 0, false, false, csz)) {
            g_Bridge.SendCommand("Ghost");
        }
        ImGui::SameLine(0, gap);
        if (DuneQuickCard("##q_pos", "Print Pos", "F10 • PrintPos", 8, false, false, csz)) {
            g_Bridge.SendCommand("PrintPos");
            g_Bridge.SendControl("@REQ_POS");
        }
        ImGui::SameLine(0, gap);
        if (DuneQuickCard("##q_respawn", "Respawn", "Respawn", 9, false, true, csz)) {
            g_Bridge.SendCommand("KillMe"); // no respawn cheat in the game: die and respawn
        }
    }

    ImGui::Dummy(ImVec2(0, 8.0f));
    DrawSectionHeader("Player Flags (ECheatMode)", "Synchronized via UPlayerCheatComponent & FLS-GM-Gate");
    RenderFlagGrid(GetPlayerFlags(), availW, 3);

    ImGui::Dummy(ImVec2(0, 8.0f));
    float gap = 10.0f;
    float halfW = (availW - gap) * 0.5f;

    // Left Card: Movement, Vitals & Eyes of Ibad
    ImGui::BeginChild("##PlayerVitalsPanel", ImVec2(halfW, 244.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 10));
        ImGui::BeginGroup();
        ImGui::PushItemWidth(halfW - 24.0f);
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE), "Movement, Vitals & Eyes of Ibad");
        ImGui::PopFont();
        ImGui::Dummy(ImVec2(0, 4.0f));

        char buf[32];
        std::snprintf(buf, sizeof(buf), "%.1fx", s_SpeedMult);
        if (DuneDiamondSliderFloat("##sld_speed", "SpeedHax Multiplier (ToggleSpeedHax)", &s_SpeedMult, 1.0f, 10.0f, buf))
            s_SpeedMult = std::round(s_SpeedMult * 2.0f) * 0.5f;
        if (ImGui::IsItemDeactivatedAfterEdit()) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "ToggleSpeedHax %.1f", s_SpeedMult);
            g_Bridge.SetFlagLocal("speedhax", s_SpeedMult > 1.05f);
            g_Bridge.SendCommand(cmd);
        }

        std::snprintf(buf, sizeof(buf), "%d%%", s_H2oLevel);
        DuneDiamondSliderInt("##sld_h2o", "Hydration Override (sethydration)", &s_H2oLevel, 0, 100, buf);
        if (ImGui::IsItemDeactivatedAfterEdit()) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "sethydration %d", s_H2oLevel);
            g_Bridge.SendCommand(cmd);
        }

        std::snprintf(buf, sizeof(buf), "%d HP", s_HealthVal);
        DuneDiamondSliderInt("##sld_hp", "Player Health (SetPlayerHealth)", &s_HealthVal, 10, 2000, buf);
        if (ImGui::IsItemDeactivatedAfterEdit()) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "SetPlayerHealth %d", s_HealthVal);
            g_Bridge.SendCommand(cmd);
        }

        std::snprintf(buf, sizeof(buf), "%.2f", s_EyesOfIbadVal);
        DuneDiamondSliderFloat("##sld_ibad", "Eyes of Ibad Intensity (SetEyesOfIbad)", &s_EyesOfIbadVal, 0.0f, 1.0f, buf);
        if (ImGui::IsItemDeactivatedAfterEdit()) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "SetEyesOfIbad %.2f", s_EyesOfIbadVal);
            g_Bridge.SendCommand(cmd);
        }

        ImGui::PopItemWidth();
        ImGui::EndGroup();
    }
    ImGui::EndChild();

    ImGui::SameLine(0, gap);

    // Right Card: One-Click Profiles & Stat / Damage Overrides
    ImGui::BeginChild("##PlayerProfilesPanel", ImVec2(halfW, 244.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 10));
        ImGui::BeginGroup();
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE), "Testing Profiles & Stat Overrides");
        ImGui::PopFont();
        ImGui::Dummy(ImVec2(0, 4.0f));

        float bw = (halfW - 32.0f) * 0.5f;
        if (DockerButton("Full Mod-Test Kit", ImVec2(bw, 32.0f), BtnTone::Primary)) {
            if (g_Bridge.GetFlag("infammoreload")) {
                g_Bridge.SetFlagLocal("infammoreload", false);
                g_Bridge.SendCommand("WeaponInfiniteAmmoReload 0");
            }
            const char* ids[] = { "god", "infammo", "infdur", "noability", "stamina", "power", "dehyd", "invrest" };
            for (const char* fid : ids) {
                for (const auto& f : GetPlayerFlags()) {
                    if (std::strcmp(f.id, fid) == 0 && !g_Bridge.GetFlag(fid)) ToggleFlagWithExclusivity(f, true);
                }
            }
            g_Bridge.SendCommand("sethydration 100");
        }
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Combat Sandbox", ImVec2(bw, 32.0f), BtnTone::Success)) {
            if (g_Bridge.GetFlag("infammoreload")) {
                g_Bridge.SetFlagLocal("infammoreload", false);
                g_Bridge.SendCommand("WeaponInfiniteAmmoReload 0");
            }
            const char* ids[] = { "demigod", "infammo", "infdur", "noability", "stamina", "power" };
            for (const char* fid : ids) {
                for (const auto& f : GetPlayerFlags()) {
                    if (std::strcmp(f.id, fid) == 0 && !g_Bridge.GetFlag(fid)) ToggleFlagWithExclusivity(f, true);
                }
            }
        }

        if (DockerButton("Architect Mode", ImVec2(bw, 32.0f), BtnTone::Warning)) {
            g_Bridge.SetFlagLocal("fly", true);
            g_Bridge.SetFlagLocal("nobuild", true);
            g_Bridge.SetFlagLocal("invrest", true);
            g_Bridge.SendCommand("Fly");
            g_Bridge.SendCommand("SetNoBuildingCostsCheat 1");
            g_Bridge.SendCommand("InventoryEnableRestrictions 0");
        }
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Reset All Flags", ImVec2(bw, 32.0f), BtnTone::Danger)) {
            for (const auto& f : GetPlayerFlags()) {
                if (g_Bridge.GetFlag(f.id)) {
                    g_Bridge.SetFlagLocal(f.id, false);
                    g_Bridge.SendCommand(BuildFlagCommand(f, false));
                }
            }
            // Architect Mode turns free building on; it is a build flag, so the
            // player-flag loop above does not cover it.
            if (g_Bridge.GetFlag("nobuild")) g_Bridge.SetFlagLocal("nobuild", false);
            g_Bridge.SendCommand("SetNoBuildingCostsCheat 0");
            g_Bridge.SendCommand("Walk");
            g_Bridge.SendCommand("ToggleSpeedHax 1.0");
            s_SpeedMult = 1.0f;
        }

        ImGui::Dummy(ImVec2(0, 6.0f));
        ImGui::PushFont(g_Fonts.small);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TEXT_SECONDARY), "Character Stat / Damage / Movement Override");
        ImGui::PopFont();

        ImGui::PushItemWidth(115.0f);
        ImGui::InputFloat("##mvspd", &s_MoveSpeed, 0.5f, 1.0f, "%.1f");
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        // SetMovementSpeed is no command of the game; ToggleSpeedHax <factor>
        // is the movement speed cheat.
        if (DockerButton("Set Move Speed", ImVec2(126.0f, 26.0f))) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "ToggleSpeedHax %.2f", s_MoveSpeed);
            g_Bridge.SendCommand(cmd);
        }
        ImGui::SameLine(0, 8.0f);
        ImGui::PushItemWidth(112.0f);
        ImGui::InputFloat("##ovdmg", &s_OverrideDmgVal, 10.0f, 50.0f, "%.0f");
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Override Dmg", ImVec2(halfW - 397.0f > 95.0f ? halfW - 397.0f : 105.0f, 26.0f), BtnTone::Warning)) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "DebugOverrideDamage %.1f", s_OverrideDmgVal);
            g_Bridge.SendCommand(cmd);
        }

        ImGui::PushItemWidth(135.0f);
        ImGui::InputTextWithHint("##stat_n", "Stat Name", s_StatNameBuf, sizeof(s_StatNameBuf));
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        ImGui::PushItemWidth(76.0f);
        ImGui::InputFloat("##stat_v", &s_StatVal, 0, 0, "%.1f");
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Override Stat", ImVec2(108.0f, 26.0f))) {
            if (s_StatNameBuf[0]) {
                char cmd[160]; std::snprintf(cmd, sizeof(cmd), "SetCharacterFloatStat %s %.2f", s_StatNameBuf, s_StatVal);
                g_Bridge.SendCommand(cmd);
            }
        }
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Override Attr", ImVec2(halfW - 365.0f > 95.0f ? halfW - 365.0f : 105.0f, 26.0f))) {
            if (s_StatNameBuf[0]) {
                char cmd[160]; std::snprintf(cmd, sizeof(cmd), "SetGASAttribute %s %.2f", s_StatNameBuf, s_StatVal);
                g_Bridge.SendCommand(cmd);
            }
        }
        ImGui::EndGroup();
    }
    ImGui::EndChild();
}

// ============================================================================
// TAB 1: ITEMS & SETS (Tier 1-6 Gear Sets + Full 6,172+ Live Item Catalog)
// ============================================================================
static void RenderTabItems(float availW, float availH) {
    SyncDynamicCatalogsIfChanged();
    if (s_ItemFilterDirty) RebuildFilteredItems();

    // Top Card: Tier 1-6 Gear Sets (AddBasicInventoryToCharacter)
    ImGui::BeginChild("##TierSetsPanel", ImVec2(availW, 88.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 8));
        ImGui::BeginGroup();
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE),
                           "Tier 1–6 Gear Set Spawner (%zu Live Sets from CDT_InventoryItems)", s_CachedSets.size());
        ImGui::PopFont();
        ImGui::SameLine(0, 12.0f);
        ImGui::PushFont(g_Fonts.mono);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TEXT_MUTED), "AddBasicInventoryToCharacter <Preset>");
        ImGui::PopFont();

        static const char* kTierPills[] = { "ALL", "T1", "T2", "T3", "T4", "T5", "T6" };
        for (int t = 0; t <= 6; ++t) {
            if (t > 0) ImGui::SameLine(0, 5.0f);
            char pid[32]; std::snprintf(pid, sizeof(pid), "%s##st_%d", kTierPills[t], t);
            if (DockerButton(pid, ImVec2(46.0f, 28.0f), BtnTone::Default, s_SelectedSetTier == t)) {
                s_SelectedSetTier = t;
                s_SelectedSetIdx = 0;
            }
        }

        std::vector<int> matchingSets;
        for (int i = 0; i < (int)s_CachedSets.size(); ++i) {
            if (s_SelectedSetTier == 0 || s_CachedSets[i].tier == s_SelectedSetTier) matchingSets.push_back(i);
        }
        if (matchingSets.empty()) {
            for (int i = 0; i < (int)s_CachedSets.size(); ++i) matchingSets.push_back(i);
        }
        if (s_SelectedSetIdx >= (int)matchingSets.size()) s_SelectedSetIdx = 0;

        ImGui::SameLine(0, 10.0f);
        float comboW = std::max(240.0f, availW - 555.0f);
        ImGui::PushItemWidth(comboW);
        const char* curSetLabel = (!matchingSets.empty()) ? s_CachedSets[matchingSets[s_SelectedSetIdx]].label.c_str() : "No sets loaded";
        if (ImGui::BeginCombo("##SetCombo", curSetLabel)) {
            for (int k = 0; k < (int)matchingSets.size(); ++k) {
                const auto& st = s_CachedSets[matchingSets[k]];
                bool sel = (k == s_SelectedSetIdx);
                char opt[192];
                std::snprintf(opt, sizeof(opt), "[%s] %s (%s)", TierShortName(st.tier), st.label.c_str(), st.id.c_str());
                if (ImGui::Selectable(opt, sel)) s_SelectedSetIdx = k;
                if (sel) ImGui::SetItemDefaultFocus();
            }
            ImGui::EndCombo();
        }
        ImGui::PopItemWidth();

        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Spawn Gear Set", ImVec2(148.0f, 28.0f), BtnTone::Primary)) {
            if (!matchingSets.empty()) {
                g_Bridge.SendCommand("AddBasicInventoryToCharacter " + s_CachedSets[matchingSets[s_SelectedSetIdx]].id);
            }
        }
        ImGui::EndGroup();
    }
    ImGui::EndChild();

    ImGui::Dummy(ImVec2(0, 6.0f));

    char subBuf[128];
    std::snprintf(subBuf, sizeof(subBuf), "%zu / %zu items shown • AddItemToInventory <ID> <Qty> <Dur> <Qual>",
                  s_FilteredItemIndices.size(), s_CachedItems.size());
    DrawSectionHeader("Complete Live Item Catalog", subBuf);

    // Search + Sort + Sync
    ImGui::PushItemWidth(availW - 310.0f);
    if (ImGui::InputTextWithHint("##item_search", "Search all 6,000+ items by name or DataTable ID...", s_ItemSearch, sizeof(s_ItemSearch))) {
        s_ItemFilterDirty = true;
    }
    ImGui::PopItemWidth();
    ImGui::SameLine(0, 6.0f);
    if (DockerButton("Clear##iclr", ImVec2(64.0f, 28.0f))) { s_ItemSearch[0] = '\0'; s_ItemFilterDirty = true; }
    ImGui::SameLine(0, 6.0f);
    static const char* kSortLbl[] = { "Sort: T1->T6", "Sort: T6->T1", "Sort: A->Z" };
    if (DockerButton(kSortLbl[s_ItemSortMode], ImVec2(110.0f, 28.0f))) {
        s_ItemSortMode = (s_ItemSortMode + 1) % 3;
        s_ItemFilterDirty = true;
    }
    ImGui::SameLine(0, 6.0f);
    if (DockerButton("Sync Catalog", ImVec2(116.0f, 28.0f), BtnTone::Success)) {
        g_Bridge.SendControl("@REFRESH_CATALOG");
    }

    // Category Filter Row
    static const char* kCatLabels[] = { "All", "Weapons", "Armor", "Resources", "Tools", "Consumables", "Schematics", "Buildables", "Modules" };
    float catW = (availW - 8.0f * 4.0f) / 9.0f;
    for (int i = 0; i < 9; ++i) {
        if (i > 0) ImGui::SameLine(0, 4.0f);
        char cid[48]; std::snprintf(cid, sizeof(cid), "%s##cat_%d", kCatLabels[i], i);
        if (DockerButton(cid, ImVec2(catW, 25.0f), BtnTone::Default, s_ItemCatIdx == i)) {
            s_ItemCatIdx = i;
            s_ItemFilterDirty = true;
        }
    }

    // Tier Filter Row
    static const char* kTierFilterLbl[] = { "All Tiers", "T0 Salvage", "T1 Copper", "T2 Iron", "T3 Steel", "T4 Aluminum", "T5 Duralum", "T6 Plastanium" };
    float tfW = (availW - 7.0f * 4.0f) / 8.0f;
    for (int t = -1; t <= 6; ++t) {
        if (t > -1) ImGui::SameLine(0, 4.0f);
        char tid[48]; std::snprintf(tid, sizeof(tid), "%s##tf_%d", kTierFilterLbl[t + 1], t + 1);
        if (DockerButton(tid, ImVec2(tfW, 24.0f), BtnTone::Default, s_ItemTierFilter == t)) {
            s_ItemTierFilter = t;
            s_ItemFilterDirty = true;
        }
    }

    if (s_ItemFilterDirty) RebuildFilteredItems();
    ImGui::Dummy(ImVec2(0, 4.0f));

    float bodyH = std::max(210.0f, availH - 256.0f);
    float leftW = availW * 0.62f;
    float rightW = availW - leftW - 10.0f;

    // Virtualized Item List
    ImGui::BeginChild("##ItemsList", ImVec2(leftW, bodyH), true);
    {
        if (s_FilteredItemIndices.empty()) {
            ImGui::SetCursorPos(ImVec2(14, 14));
            ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TEXT_MUTED), "No items match the current filters.");
        } else {
            ImGuiListClipper clipper;
            clipper.Begin((int)s_FilteredItemIndices.size(), 34.0f);
            while (clipper.Step()) {
                for (int row = clipper.DisplayStart; row < clipper.DisplayEnd; ++row) {
                    const auto& it = s_CachedItems[s_FilteredItemIndices[row]];
                    bool sel = (row == s_SelectedItemIdx);

                    ImVec2 pos = ImGui::GetCursorScreenPos();
                    ImVec2 sz(leftW - 16.0f, 30.0f);
                    char bid[64]; std::snprintf(bid, sizeof(bid), "##itm_%d", row);
                    ImGui::InvisibleButton(bid, sz);
                    bool hov = ImGui::IsItemHovered();
                    if (ImGui::IsItemClicked()) s_SelectedItemIdx = row;

                    ImDrawList* dl = ImGui::GetWindowDrawList();
                    ImVec2 p1(pos.x + sz.x, pos.y + sz.y);
                    dl->AddRectFilled(pos, p1, sel ? COL_CARD_ACTIVE : (hov ? COL_CARD_HOVER : COL_CARD_BG), 5.0f);
                    dl->AddRect(pos, p1, sel ? COL_ACCENT_STRONG : (hov ? COL_GOLD : COL_BORDER), 5.0f, 0, 1.0f);

                    ImU32 tCol = TierColor(it.tier);
                    dl->AddRectFilled(ImVec2(pos.x + 6, pos.y + 5), ImVec2(pos.x + 36, pos.y + 25), IM_COL32(13, 15, 18, 220), 4.0f);
                    dl->AddRect(ImVec2(pos.x + 6, pos.y + 5), ImVec2(pos.x + 36, pos.y + 25), tCol, 4.0f, 0, 1.0f);
                    ImGui::PushFont(g_Fonts.mono);
                    dl->AddText(ImVec2(pos.x + 12, pos.y + 8), tCol, TierShortName(it.tier));
                    ImGui::PopFont();

                    ImGui::PushFont(g_Fonts.bold);
                    dl->AddText(ImVec2(pos.x + 44, pos.y + 7), sel ? COL_TEXT_STRONG : COL_TEXT_PRIMARY, it.name.c_str());
                    ImGui::PopFont();

                    ImGui::PushFont(g_Fonts.mono);
                    ImVec2 idSz = ImGui::CalcTextSize(it.id.c_str());
                    float idX = p1.x - idSz.x - 10.0f;
                    if (idX > pos.x + 210.0f) {
                        dl->AddText(ImVec2(idX, pos.y + 8), COL_TEXT_MUTED, it.id.c_str());
                    }
                    ImGui::PopFont();
                }
            }
        }
    }
    ImGui::EndChild();

    ImGui::SameLine(0, 10.0f);

    // Right Inspector & Spawn Controls
    ImGui::BeginChild("##ItemInspector", ImVec2(rightW, bodyH), true);
    {
        ImGui::SetCursorPos(ImVec2(14, 12));
        ImGui::BeginGroup();
        if (!s_FilteredItemIndices.empty()) {
            const auto& cur = s_CachedItems[s_FilteredItemIndices[std::clamp(s_SelectedItemIdx, 0, (int)s_FilteredItemIndices.size() - 1)]];

            ImGui::PushFont(g_Fonts.bold);
            ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE), "%s", cur.name.c_str());
            ImGui::PopFont();

            ImGui::PushFont(g_Fonts.mono);
            ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(TierColor(cur.tier)),
                               "%s  •  %s  •  ID: %s", TierShortName(cur.tier), cur.category.c_str(), cur.id.c_str());
            ImGui::PopFont();

            ImGui::Dummy(ImVec2(0, 6.0f));
            ImGui::Separator();
            ImGui::Dummy(ImVec2(0, 6.0f));

            // Quantity
            ImGui::PushFont(g_Fonts.small);
            ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TEXT_SECONDARY), "Quantity");
            ImGui::PopFont();
            ImGui::PushItemWidth(rightW - 28.0f);
            ImGui::InputInt("##qty", &s_ItemQty, 1, 10);
            if (s_ItemQty < 1) s_ItemQty = 1;
            if (s_ItemQty > 9999) s_ItemQty = 9999;
            ImGui::PopItemWidth();

            int presets[] = { 1, 5, 10, 50, 100, 500 };
            float pbw = (rightW - 28.0f - 25.0f) / 6.0f;
            for (int k = 0; k < 6; ++k) {
                if (k > 0) ImGui::SameLine(0, 5.0f);
                char pl[24]; std::snprintf(pl, sizeof(pl), "%d##qp%d", presets[k], k);
                if (DockerButton(pl, ImVec2(pbw, 24.0f), BtnTone::Default, s_ItemQty == presets[k])) s_ItemQty = presets[k];
            }

            ImGui::Dummy(ImVec2(0, 4.0f));
            ImGui::PushItemWidth(rightW - 28.0f);
            char qTxt[32]; std::snprintf(qTxt, sizeof(qTxt), "Quality %d", s_ItemQuality);
            DuneDiamondSliderInt("##sld_qual", "Item Quality (0 = Default .. 5 = Max)", &s_ItemQuality, 0, 5, qTxt);

            char dTxt[32]; std::snprintf(dTxt, sizeof(dTxt), "%.0f%%", s_ItemDurability * 100.0f);
            DuneDiamondSliderFloat("##sld_dur", "Durability (0.0 - 1.0)", &s_ItemDurability, 0.1f, 1.0f, dTxt);
            ImGui::PopItemWidth();

            ImGui::Dummy(ImVec2(0, 6.0f));
            if (DockerButton("Spawn Into Inventory", ImVec2(rightW - 28.0f, 38.0f), BtnTone::Primary)) {
                char cmd[256];
                std::snprintf(cmd, sizeof(cmd), "AddItemToInventory %s %d %.2f %d", cur.id.c_str(), s_ItemQty, s_ItemDurability, s_ItemQuality);
                g_Bridge.SendCommand(cmd);
            }
            if (DockerButton("Spawn x10 Quick", ImVec2(rightW - 28.0f, 28.0f), BtnTone::Success)) {
                char cmd[256];
                std::snprintf(cmd, sizeof(cmd), "AddItemToInventory %s 10 %.2f %d", cur.id.c_str(), s_ItemDurability, s_ItemQuality);
                g_Bridge.SendCommand(cmd);
            }
        } else {
            ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TEXT_MUTED), "Select an item to inspect & spawn.");
        }
        ImGui::EndGroup();
    }
    ImGui::EndChild();
}

// ============================================================================
// TAB 2: VEHICLES & MAP (Vehicles, Patrol Ships, Tactical Map, All Teleports)
// ============================================================================
static void RenderTabVehiclesMap(float availW, float availH) {
    SyncDynamicCatalogsIfChanged();
    const BridgeState st = g_Bridge.GetStateSnapshot();

    char vSub[128];
    std::snprintf(vSub, sizeof(vSub), "%zu live templates • SpawnVehicle <VehicleRow> <TemplateName>", s_CachedVehicles.size());
    DrawSectionHeader("Vehicle & Patrol Ship Spawner", vSub);

    // Live Vehicle Grid (5 per row)
    {
        float gap = 8.0f;
        int cols = 5;
        float cw = (availW - gap * (cols - 1)) / (float)cols;
        for (int i = 0; i < (int)s_CachedVehicles.size(); ++i) {
            if (i % cols != 0) ImGui::SameLine(0, gap);
            const auto& v = s_CachedVehicles[i];
            char cid[64]; std::snprintf(cid, sizeof(cid), "##veh_%d", i);
            bool sel = (i == s_SelectedVehicleIdx);
            if (DuneQuickCard(cid, v.label.c_str(), v.templateName.c_str(), 2, sel, false, ImVec2(cw, 58.0f))) {
                s_SelectedVehicleIdx = i;
                std::snprintf(s_VehicleTemplateBuf, sizeof(s_VehicleTemplateBuf), "%s", v.templateName.c_str());
                g_Bridge.SendCommand("SpawnVehicle " + v.vehicleRow + " " + v.templateName);
            }
        }
    }

    ImGui::Dummy(ImVec2(0, 6.0f));
    // Vehicle Actions + Patrol Ship Row
    ImGui::BeginChild("##VehPatrolBar", ImVec2(availW, 44.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(10, 8));
        ImGui::PushItemWidth(130.0f);
        ImGui::InputTextWithHint("##vtpl", "Template", s_VehicleTemplateBuf, sizeof(s_VehicleTemplateBuf));
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Spawn Selected", ImVec2(130.0f, 28.0f), BtnTone::Primary)) {
            if (!s_CachedVehicles.empty()) {
                const auto& v = s_CachedVehicles[std::clamp(s_SelectedVehicleIdx, 0, (int)s_CachedVehicles.size() - 1)];
                const char* tpl = s_VehicleTemplateBuf[0] ? s_VehicleTemplateBuf : v.templateName.c_str();
                g_Bridge.SendCommand("SpawnVehicle " + v.vehicleRow + " " + tpl);
            }
        }
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Fill Vehicle H2O", ImVec2(126.0f, 28.0f), BtnTone::Success)) {
            g_Bridge.SendCommand("FillDockedVehicleWaterStorageForWaterCrisisEvent");
        }
        // "Destroy Target Veh" removed: DestroyTargetVehicle does nothing on a
        // dedicated server. Delete vehicles from the Dune Docker Console.
        ImGui::SameLine(0, 12.0f);
        if (DockerButton("TP Patrol Ship", ImVec2(122.0f, 28.0f))) {
            g_Bridge.SendCommand("PatrolShipTeleportToNearest");
        }
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Toggle Ship Spline", ImVec2(138.0f, 28.0f))) {
            g_Bridge.SendCommand("PatrolShipToggleSplineOfNearest");
        }
        ImGui::SameLine(0, 6.0f);
        ImGui::PushItemWidth(56.0f);
        ImGui::InputFloat("##pspd", &s_PatrolSpeedMult, 0, 0, "%.1f");
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 4.0f);
        if (DockerButton("Ship Spd", ImVec2(80.0f, 28.0f))) {
            char cmd[96]; std::snprintf(cmd, sizeof(cmd), "PatrolShipSetMovementSpeedMultiplierOnNearest %.2f", s_PatrolSpeedMult);
            g_Bridge.SendCommand(cmd);
        }
    }
    ImGui::EndChild();

    ImGui::Dummy(ImVec2(0, 8.0f));
    DrawSectionHeader("Tactical Map & Teleportation", "Hagga Basin POIs • Exact Coords • Player / Marker / Map Travel");

    float lowerH = std::max(230.0f, availH - 270.0f);
    float mapW = availW * 0.56f;
    float tpW = availW - mapW - 10.0f;

    // Interactive Tactical Map
    ImGui::BeginChild("##TacMap", ImVec2(mapW, lowerH), true);
    {
        ImDrawList* dl = ImGui::GetWindowDrawList();
        ImVec2 p0 = ImGui::GetWindowPos();
        ImVec2 sz = ImGui::GetWindowSize();
        ImVec2 p1(p0.x + sz.x, p0.y + sz.y);

        // Tactical grid
        for (float x = p0.x + 28.0f; x < p1.x; x += 28.0f) dl->AddLine(ImVec2(x, p0.y), ImVec2(x, p1.y), IM_COL32(198, 139, 74, 18));
        for (float y = p0.y + 28.0f; y < p1.y; y += 28.0f) dl->AddLine(ImVec2(p0.x, y), ImVec2(p1.x, y), IM_COL32(198, 139, 74, 18));

        ImGui::PushFont(g_Fonts.mono);
        dl->AddText(ImVec2(p0.x + 10, p0.y + 8), COL_TITLE, "HAGGA BASIN // CLICK POI TO TELEPORT");
        char posTxt[96];
        std::snprintf(posTxt, sizeof(posTxt), "LIVE: X %.0f  Y %.0f  Z %.0f", st.posX, st.posY, st.posZ);
        dl->AddText(ImVec2(p0.x + 10, p1.y - 22), COL_WATER, posTxt);
        ImGui::PopFont();

        for (size_t i = 0; i < GetHaggaBasinPois().size(); ++i) {
            const auto& poi = GetHaggaBasinPois()[i];
            ImVec2 pt(p0.x + poi.mapU * sz.x, p0.y + poi.mapV * sz.y);
            ImGui::SetCursorScreenPos(ImVec2(pt.x - 10, pt.y - 10));
            char pid[32]; std::snprintf(pid, sizeof(pid), "##poi_%zu", i);
            ImGui::InvisibleButton(pid, ImVec2(20, 20));
            bool hov = ImGui::IsItemHovered();
            if (ImGui::IsItemClicked()) {
                std::snprintf(s_TpX, sizeof(s_TpX), "%.0f", poi.x);
                std::snprintf(s_TpY, sizeof(s_TpY), "%.0f", poi.y);
                std::snprintf(s_TpZ, sizeof(s_TpZ), "%.0f", poi.z);
                char cmd[128]; std::snprintf(cmd, sizeof(cmd), "TeleportToExact %.0f %.0f %.0f", poi.x, poi.y, poi.z);
                g_Bridge.SendCommand(cmd);
            }
            ImU32 col = poi.danger ? COL_DANGER : (hov ? COL_TITLE : COL_GOLD);
            dl->AddCircleFilled(pt, hov ? 6.5f : 5.0f, col, 16);
            dl->AddCircle(pt, hov ? 10.0f : 7.5f, IM_COL32(255, 208, 138, hov ? 200 : 80), 16, 1.2f);
            ImGui::PushFont(g_Fonts.small);
            dl->AddText(ImVec2(pt.x + 10, pt.y - 7), hov ? COL_TEXT_STRONG : COL_TEXT_SUBTLE, poi.name);
            ImGui::PopFont();
        }
    }
    ImGui::EndChild();

    ImGui::SameLine(0, 10.0f);

    // Right: All Teleport & Travel Controls
    ImGui::BeginChild("##TpControls", ImVec2(tpW, lowerH), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 10));
        ImGui::BeginGroup();
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE), "Coordinates & Quick Teleports");
        ImGui::PopFont();
        ImGui::Dummy(ImVec2(0, 4.0f));

        float fw = (tpW - 36.0f) / 3.0f;
        ImGui::PushItemWidth(fw); ImGui::InputTextWithHint("##tpx", "X", s_TpX, sizeof(s_TpX)); ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        ImGui::PushItemWidth(fw); ImGui::InputTextWithHint("##tpy", "Y", s_TpY, sizeof(s_TpY)); ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        ImGui::PushItemWidth(fw); ImGui::InputTextWithHint("##tpz", "Z", s_TpZ, sizeof(s_TpZ)); ImGui::PopItemWidth();

        float bw = (tpW - 30.0f) * 0.5f;
        if (DockerButton("TeleportToExact", ImVec2(bw, 28.0f), BtnTone::Primary)) {
            char cmd[128]; std::snprintf(cmd, sizeof(cmd), "TeleportToExact %s %s %s", s_TpX, s_TpY, s_TpZ);
            g_Bridge.SendCommand(cmd);
        }
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Use Current Pos", ImVec2(bw, 28.0f))) {
            std::snprintf(s_TpX, sizeof(s_TpX), "%.0f", st.posX);
            std::snprintf(s_TpY, sizeof(s_TpY), "%.0f", st.posY);
            std::snprintf(s_TpZ, sizeof(s_TpZ), "%.0f", st.posZ);
            g_Bridge.SendControl("@REQ_POS");
        }

        if (DockerButton("TP Personal Marker", ImVec2(bw, 26.0f))) g_Bridge.SendCommand("TeleportToPersonalMarker");
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("TP Vehicle Spawner", ImVec2(bw, 26.0f))) g_Bridge.SendCommand("TeleportToVehicleSpawner");

        ImGui::Dummy(ImVec2(0, 4.0f));
        ImGui::PushItemWidth(tpW - 144.0f);
        ImGui::InputTextWithHint("##tpp", "Player name...", s_TpPlayer, sizeof(s_TpPlayer));
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("TP to Player", ImVec2(114.0f, 26.0f))) {
            if (s_TpPlayer[0]) g_Bridge.SendCommand(std::string("TeleportToPlayer ") + s_TpPlayer);
        }

        ImGui::PushItemWidth(tpW - 144.0f);
        ImGui::InputTextWithHint("##tploc", "Location / POI ID...", s_TpLocBuf, sizeof(s_TpLocBuf));
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("TeleportTo", ImVec2(114.0f, 26.0f))) {
            if (s_TpLocBuf[0]) g_Bridge.SendCommand(std::string("TeleportTo ") + s_TpLocBuf);
        }

        ImGui::PushItemWidth(tpW - 144.0f);
        ImGui::InputTextWithHint("##tpmap", "Map / Dimension...", s_TpMapBuf, sizeof(s_TpMapBuf));
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("TravelTo", ImVec2(114.0f, 26.0f), BtnTone::Warning)) {
            if (s_TpMapBuf[0]) g_Bridge.SendCommand(std::string("TravelTo ") + s_TpMapBuf);
        }
        ImGui::EndGroup();
    }
    ImGui::EndChild();
}

// ============================================================================
// TAB 3: WORLD & WEATHER (Time of Day, Biomes, Sandstorm, Coriolis, Fog, Treasure)
// ============================================================================
static void RenderTabWorldWeather(float availW) {
    DrawSectionHeader("World & Environment Flags", "Fog of War • Time Freeze • Storm & Patrol Automation");
    RenderFlagGrid(GetWorldFlags(), availW, 3);

    ImGui::Dummy(ImVec2(0, 8.0f));
    float gap = 10.0f;
    float halfW = (availW - gap) * 0.5f;

    // Left: Time of Day & Global Biome
    ImGui::BeginChild("##TodPanel", ImVec2(halfW, 250.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 10));
        ImGui::BeginGroup();
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE), "Time of Day & Global Biome");
        ImGui::PopFont();
        ImGui::Dummy(ImVec2(0, 6.0f));

        float pbw = (halfW - 42.0f) / 4.0f;
        if (DockerButton("Dawn 06:00",  ImVec2(pbw, 28.0f))) { s_TimeOfDay = 6.0f;  g_Bridge.SendCommand("SetTimeOfDay 6.0"); }
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Midday 12:00",ImVec2(pbw, 28.0f))) { s_TimeOfDay = 12.0f; g_Bridge.SendCommand("SetTimeOfDay 12.0"); }
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Dusk 18:00",  ImVec2(pbw, 28.0f))) { s_TimeOfDay = 18.0f; g_Bridge.SendCommand("SetTimeOfDay 18.0"); }
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Night 00:00", ImVec2(pbw, 28.0f))) { s_TimeOfDay = 0.0f;  g_Bridge.SendCommand("SetTimeOfDay 0.0"); }

        ImGui::Dummy(ImVec2(0, 4.0f));
        ImGui::PushItemWidth(halfW - 24.0f);
        char tBuf[32]; std::snprintf(tBuf, sizeof(tBuf), "%.1f h", s_TimeOfDay);
        DuneDiamondSliderFloat("##sld_tod", "Time of Day (SetTimeOfDay)", &s_TimeOfDay, 0.0f, 24.0f, tBuf);
        if (ImGui::IsItemDeactivatedAfterEdit()) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "SetTimeOfDay %.2f", s_TimeOfDay);
            g_Bridge.SendCommand(cmd);
        }

        std::snprintf(tBuf, sizeof(tBuf), "%.1fx", s_TimeSpeed);
        DuneDiamondSliderFloat("##sld_tspd", "Time Speed Multiplier (SetTimeOfDaySpeed)", &s_TimeSpeed, 0.0f, 50.0f, tBuf);
        if (ImGui::IsItemDeactivatedAfterEdit()) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "SetTimeOfDaySpeed %.2f", s_TimeSpeed);
            g_Bridge.SendCommand(cmd);
        }
        ImGui::PopItemWidth();

        // ServerSetTimeOfDayRegionBiomeIndex is an RPC name the server ignores
        // as a console command; the cheat takes a biome name.
        static const char* kBiomes[] = {
            "Arrakis_Day_01", "Biome_Oodham_Day_02", "Biome_RedD_Day_01",
            "Biome_ShieldWall_Day_01_Peak", "Biome_ShieldWall_Day_01_Valley",
            "Biome_Sheol_day_01_Radiation_Low", "Biome_Sheol_day_01_Radiation_High",
            "Biome_SpiceBloom_01", "Biome_Sandstorm_BuildUp_BI", "Biome_Sandstorm_Body_L1",
            "Biome_Coriolis1_HB", "Biome_Coriolis2_HB" };
        if (s_GlobalBiomeIdx < 0 || s_GlobalBiomeIdx >= IM_ARRAYSIZE(kBiomes)) s_GlobalBiomeIdx = 0;
        ImGui::PushItemWidth(halfW - 190.0f);
        ImGui::Combo("##gbiome", &s_GlobalBiomeIdx, kBiomes, IM_ARRAYSIZE(kBiomes));
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Set Region Biome", ImVec2(145.0f, 26.0f))) {
            g_Bridge.SendCommand(std::string("SetTimeOfDayRegionBiomeWithName ") + kBiomes[s_GlobalBiomeIdx]);
        }
        ImGui::EndGroup();
    }
    ImGui::EndChild();

    ImGui::SameLine(0, gap);

    // Right: Sandstorm, Coriolis & Buried Treasure
    ImGui::BeginChild("##WeatherPanel", ImVec2(halfW, 250.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 10));
        ImGui::BeginGroup();
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE), "Sandstorm, Coriolis & Buried Treasure");
        ImGui::PopFont();
        ImGui::Dummy(ImVec2(0, 4.0f));

        ImGui::PushItemWidth(84.0f);
        ImGui::InputFloat("Dist (m)##sd", &s_StormDist, 0, 0, "%.0f"); ImGui::SameLine(0, 8.0f);
        ImGui::InputFloat("Speed##sp", &s_StormSpeed, 0, 0, "%.1f"); ImGui::SameLine(0, 8.0f);
        ImGui::InputFloat("Scale##ss", &s_StormScale, 0, 0, "%.1f");
        ImGui::PopItemWidth();

        ImGui::Checkbox("Large Storm", &s_StormLarge); ImGui::SameLine(0, 12.0f);
        ImGui::Checkbox("No Buildup", &s_StormNoBuildup); ImGui::SameLine(0, 12.0f);
        ImGui::Checkbox("Skip to Fade", &s_StormSkipFade);

        float bw = (halfW - 32.0f) * 0.5f;
        if (DockerButton("Spawn Sandstorm at Player", ImVec2(bw, 30.0f), BtnTone::Warning)) {
            // Exactly what the classic admin panel sends:
            // SpawnSandStorm <large> <speed> <scale> <noBuildup> <skipToFade> <distance m>
            char cmd[160];
            std::snprintf(cmd, sizeof(cmd), "SpawnSandStorm %.1f %.1f %.1f %.1f %.1f %.1f",
                          s_StormLarge ? 1.0f : 0.0f, s_StormSpeed, s_StormScale,
                          s_StormNoBuildup ? 1.0f : 0.0f, s_StormSkipFade ? 1.0f : 0.0f, s_StormDist);
            g_Bridge.SendCommand(cmd);
        }
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Spawn Sandstorm at Path", ImVec2(bw, 30.0f))) {
            // As the classic admin panel: storm options, then start X Y Z and end X Y.
            char cmd[256];
            std::snprintf(cmd, sizeof(cmd), "SpawnSandStormPath %.1f %.1f %.1f %.1f %.1f %.1f %.1f %.1f %.1f %.1f",
                          s_StormLarge ? 1.0f : 0.0f, s_StormSpeed, s_StormScale,
                          s_StormNoBuildup ? 1.0f : 0.0f, s_StormSkipFade ? 1.0f : 0.0f,
                          s_StormPathStart[0], s_StormPathStart[1], s_StormPathStart[2], s_StormPathEnd[0], s_StormPathEnd[1]);
            g_Bridge.SendCommand(cmd);
        }
        ImGui::PushItemWidth((halfW - 60.0f) / 5.0f);
        ImGui::InputFloat3("Start##sps", s_StormPathStart, "%.0f"); ImGui::SameLine(0, 8.0f);
        ImGui::InputFloat2("End##spe", s_StormPathEnd, "%.0f");
        ImGui::PopItemWidth();

        // Coriolis exactly as the classic admin panel sends it: SpawnCoriolis
        // <skip seconds> False False, and the stage buttons with 30 s.
        ImGui::Dummy(ImVec2(0, 6.0f));
        ImGui::PushItemWidth(76.0f);
        ImGui::InputInt("Skip(s)##cskp", &s_CoriolisSkipSec, 60, 300);
        ImGui::PopItemWidth();
        if (s_CoriolisSkipSec < 0) s_CoriolisSkipSec = 0;
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Spawn Coriolis", ImVec2(130.0f, 26.0f), BtnTone::Danger)) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "SpawnCoriolis %d.0 False False", s_CoriolisSkipSec);
            g_Bridge.SendCommand(cmd);
        }
        float cbw = (halfW - 40.0f) / 3.0f;
        if (DockerButton("Coriolis Stage 2", ImVec2(cbw, 26.0f), BtnTone::Danger)) g_Bridge.SendCommand("SpawnCoriolisStage2 30");
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Coriolis Stage 3", ImVec2(cbw, 26.0f), BtnTone::Danger)) g_Bridge.SendCommand("SpawnCoriolisStage3 30");
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Coriolis End", ImVec2(cbw, 26.0f))) g_Bridge.SendCommand("SpawnCoriolisEnd 30");

        ImGui::Dummy(ImVec2(0, 6.0f));
        if (DockerButton("Buried Treasure: Force Visible", ImVec2(bw, 28.0f), BtnTone::Success)) {
            g_Bridge.SendCommand("TempBuriedTreasureForceVisible");
        }
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Buried Treasure: Debug Info", ImVec2(bw, 28.0f))) {
            g_Bridge.SendCommand("TempBuriedTreasureGetDebugInfo");
        }
        ImGui::EndGroup();
    }
    ImGui::EndChild();
}

// ============================================================================
// TAB 4: BUILD & AI (Building Flags, Blueprint Spawner, AI/Actor Spawner, Moderation)
// ============================================================================
static void RenderTabBuildAi(float availW) {
    DrawSectionHeader("Building & Construction Flags", "No Costs • Test Sets • Stabilization • Build & Fill");
    RenderFlagGrid(GetBuildFlags(), availW, 3);

    ImGui::Dummy(ImVec2(0, 8.0f));
    float gap = 10.0f;
    float halfW = (availW - gap) * 0.5f;

    // Left: Building Spawner & Structure Moderation
    ImGui::BeginChild("##BuildSpawnPanel", ImVec2(halfW, 250.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 10));
        ImGui::BeginGroup();
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE), "Building Blueprints & Stabilization");
        ImGui::PopFont();
        ImGui::Dummy(ImVec2(0, 4.0f));

        PickerField("##bpname", "Building Blueprint (click for list)...", s_BuildingBpBuf, sizeof(s_BuildingBpBuf), halfW - 175.0f);
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Spawn Building", ImVec2(142.0f, 26.0f), BtnTone::Primary)) {
            if (s_BuildingBpBuf[0]) {
                // As the classic admin panel: SpawnBuildingBlueprint <blueprint>
                char cmd[200]; std::snprintf(cmd, sizeof(cmd), "SpawnBuildingBlueprint %s", s_BuildingBpBuf);
                g_Bridge.SendCommand(cmd);
            }
        }
        PickerList("##bpname", s_BuildingBpBuf, sizeof(s_BuildingBpBuf), g_Bridge.GetSpawnListSnapshot("buildings"), halfW - 24.0f,
                   "List empty: open the classic panel once (Shift+F8) to load it.");

        ImGui::PushItemWidth(95.0f);
        ImGui::InputFloat("Stab Time(s)##stbt", &s_StabTimeLeft, 60.0f, 600.0f, "%.0f");
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Update Stabilization", ImVec2(150.0f, 26.0f))) {
            char cmd[96]; std::snprintf(cmd, sizeof(cmd), "BuildingStabilizationUpdateTimeLeft %.1f", s_StabTimeLeft);
            g_Bridge.SendCommand(cmd);
        }
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Print Perms", ImVec2(105.0f, 26.0f))) {
            g_Bridge.SendCommand("PrintBuildingPermissions");
        }

        ImGui::Dummy(ImVec2(0, 8.0f));
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_DANGER_TEXT), "Structure Moderation (Target Under Crosshair)");
        ImGui::PopFont();
        ImGui::Dummy(ImVec2(0, 4.0f));

        float bw = (halfW - 32.0f) * 0.5f;
        if (DockerButton("Destroy Building Piece", ImVec2(bw, 32.0f), BtnTone::Danger)) g_Bridge.SendCommand("DestroyBuildingPiece");
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Destroy Placeable", ImVec2(bw, 32.0f), BtnTone::Danger)) g_Bridge.SendCommand("DestroyPlaceable");
        if (DockerButton("Destroy Totem / Sub-Fief", ImVec2(bw, 32.0f), BtnTone::Danger)) g_Bridge.SendCommand("DestroyTotem");
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Destroy Entire Building", ImVec2(bw, 32.0f), BtnTone::Danger)) g_Bridge.SendCommand("DestroyEntireBuilding");
        ImGui::EndGroup();
    }
    ImGui::EndChild();

    ImGui::SameLine(0, gap);

    // Right: AI & Actor Spawner
    ImGui::BeginChild("##AiActorPanel", ImVec2(halfW, 250.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 10));
        ImGui::BeginGroup();
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE), "AI & Actor Spawner");
        ImGui::PopFont();
        ImGui::Dummy(ImVec2(0, 4.0f));

        static const char* kSpawnListHint = "List empty: open the classic panel once (Shift+F8) to load it.";
        PickerField("##ai_n", "AI Preset / NPC Row Name (click for list)...", s_SpawnAiBuf, sizeof(s_SpawnAiBuf), halfW - 195.0f);
        ImGui::SameLine(0, 6.0f);
        ImGui::PushItemWidth(58.0f);
        ImGui::InputInt("##ai_c", &s_SpawnAiCount, 0, 0);
        if (s_SpawnAiCount < 1) s_SpawnAiCount = 1;
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Spawn AI", ImVec2(100.0f, 26.0f), BtnTone::Primary)) {
            if (s_SpawnAiBuf[0]) {
                // As the classic admin panel: SpawnAi <preset> <count>
                char cmd[160]; std::snprintf(cmd, sizeof(cmd), "SpawnAi %s %d.0", s_SpawnAiBuf, s_SpawnAiCount);
                g_Bridge.SendCommand(cmd);
            }
        }
        PickerList("##ai_n", s_SpawnAiBuf, sizeof(s_SpawnAiBuf), g_Bridge.GetSpawnListSnapshot("ai"), halfW - 24.0f, kSpawnListHint);

        ImGui::Dummy(ImVec2(0, 8.0f));
        ImGui::Separator();
        ImGui::Dummy(ImVec2(0, 6.0f));
        ImGui::PushFont(g_Fonts.small);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TEXT_SECONDARY), "Actor Spawner (Class / Template / Offset / Distance)");
        ImGui::PopFont();

        float iw = (halfW - 32.0f) * 0.5f;
        PickerField("##act_c", "Actor Class (click for list)...", s_SpawnActorBuf, sizeof(s_SpawnActorBuf), iw);
        ImGui::SameLine(0, 8.0f);
        PickerField("##act_t", "Template (optional, click for list)...", s_SpawnActorTplBuf, sizeof(s_SpawnActorTplBuf), iw);
        PickerList("##act_c", s_SpawnActorBuf, sizeof(s_SpawnActorBuf), g_Bridge.GetSpawnListSnapshot("actors"), halfW - 24.0f, kSpawnListHint);
        {
            // catalog_actor_templates.tsv holds "class<TAB>template" pairs: offer
            // the templates of the chosen class (all of them while it is empty).
            std::vector<std::string> tpls;
            for (const auto& line : g_Bridge.GetSpawnListSnapshot("templates")) {
                size_t tab = line.find('\t');
                std::string cls = tab == std::string::npos ? std::string() : line.substr(0, tab);
                std::string tpl = tab == std::string::npos ? line : line.substr(tab + 1);
                if (s_SpawnActorBuf[0] && !cls.empty() && cls != s_SpawnActorBuf) continue;
                if (std::find(tpls.begin(), tpls.end(), tpl) == tpls.end()) tpls.push_back(tpl);
            }
            PickerList("##act_t", s_SpawnActorTplBuf, sizeof(s_SpawnActorTplBuf), tpls, halfW - 24.0f, kSpawnListHint);
        }

        ImGui::PushItemWidth(92.0f);
        ImGui::InputFloat("MaxDist##ad", &s_SpawnActorMaxDist, 0, 0, "%.0f"); ImGui::SameLine(0, 8.0f);
        ImGui::InputFloat("Height##ah", &s_SpawnActorHeight, 0, 0, "%.0f"); ImGui::SameLine(0, 10.0f);
        ImGui::PopItemWidth();
        ImGui::Checkbox("Persistent##ap", &s_SpawnActorPersistent);

        // The classic panel's actor spawner sends
        //   SpawnVehicle <class> <template> 0 <max distance> <height> <persistent>
        // ("SpawnActor" is no console command). Vehicles spawned this way have
        // no owner; the Dune Docker Console's Spawn Vehicle sets the owner.
        if (DockerButton("Spawn Actor (Vehicle)", ImVec2(halfW - 24.0f, 32.0f), BtnTone::Warning)) {
            if (s_SpawnActorBuf[0]) {
                char cmd[256];
                std::snprintf(cmd, sizeof(cmd), "SpawnVehicle %s %s 0 %.1f %.1f %d", s_SpawnActorBuf,
                              s_SpawnActorTplBuf[0] ? s_SpawnActorTplBuf : "Default",
                              s_SpawnActorMaxDist, s_SpawnActorHeight, s_SpawnActorPersistent ? 1 : 0);
                g_Bridge.SendCommand(cmd);
            }
        }
        ImGui::EndGroup();
    }
    ImGui::EndChild();
}

// ============================================================================
// TAB 5: WORM & SPICE (Complete Sandworm System, Animations, Spice Fields, Addiction & Visions)
// ============================================================================
static void RenderTabWormSpice(float availW) {
    DrawSectionHeader("Shai-Hulud Sandworm Control", "System • Threat • Target • Teleport • Animations");

    float gap = 10.0f;
    float halfW = (availW - gap) * 0.5f;

    // Sandworm Left Card: Targeting & Threat
    ImGui::BeginChild("##WormMainCard", ImVec2(halfW, 240.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 10));
        ImGui::BeginGroup();
        float swW = (halfW - 32.0f) * 0.5f;
        // No console command: the classic admin panel's check box handler sets
        // sandworm.dune.Enabled on the server; main.lua calls that handler.
        if (DuneFlagToggleCard("##worm_sys", "Sandworm System", "Admin panel switch", &s_WormSystemEnabled, swW, 44.0f)) {
            g_Bridge.SendCommand(s_WormSystemEnabled ? "panel EnableSandwormSystemCheckboxChanged true"
                                                     : "panel EnableSandwormSystemCheckboxChanged false");
        }
        ImGui::SameLine(0, 8.0f);
        if (DuneFlagToggleCard("##worm_imm", "Worm Immune", "CanBeTargeted 0", &s_WormImmune, swW, 44.0f)) {
            g_Bridge.SetFlagLocal("wormimmune", s_WormImmune);
            g_Bridge.SendCommand(s_WormImmune ? "SandwormSetCanBeTargeted 0" : "SandwormSetCanBeTargeted 1");
        }

        float bw3 = (halfW - 40.0f) / 3.0f;
        if (DockerButton("Target Me", ImVec2(bw3, 28.0f), BtnTone::Danger)) g_Bridge.SendCommand("SandwormTargetMe");
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Clear Threat", ImVec2(bw3, 28.0f), BtnTone::Success)) g_Bridge.SendCommand("SandwormClearTargetAndThreatScore");
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Delete Blobs", ImVec2(bw3, 28.0f))) g_Bridge.SendCommand("SandwormDeleteAllThreatBlobs");

        // As the classic admin panel: SandwormSetEnableMovement 1 / 0.
        if (DockerButton("Start Movement", ImVec2(bw3, 28.0f))) g_Bridge.SendCommand("SandwormSetEnableMovement 1");
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Stop Movement", ImVec2(bw3, 28.0f), BtnTone::Warning)) g_Bridge.SendCommand("SandwormSetEnableMovement 0");
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Print Locations", ImVec2(bw3, 28.0f))) g_Bridge.SendCommand("SandwormPrintLocations");

        // SandwormTargetPlayer <name> finds no player on dedicated servers. The
        // aggro bar is the threat score (0..10000): a full bar makes the worm
        // hunt the player, exactly as in normal play.
        if (DockerButton("Full Aggro (Worm Hunts Me)", ImVec2(halfW - 24.0f, 26.0f), BtnTone::Danger)) {
            g_Bridge.SendCommand("SandwormSetMyThreatScore 10000");
        }

        ImGui::PushItemWidth(80.0f);
        ImGui::InputFloat("Threat##wth", &s_WormThreatScore, 0, 0, "%.0f"); ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Set Threat", ImVec2(92.0f, 26.0f))) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "SandwormSetMyThreatScore %.0f", s_WormThreatScore);
            g_Bridge.SendCommand(cmd);
        }
        ImGui::SameLine(0, 8.0f);
        ImGui::PushItemWidth(44.0f); ImGui::InputInt("Idx##widx", &s_WormIndex, 0, 0); ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("TP to Worm", ImVec2(halfW - 350.0f > 90.0f ? halfW - 350.0f : 102.0f, 26.0f), BtnTone::Primary)) {
            char cmd[96]; std::snprintf(cmd, sizeof(cmd), "TeleportToSandworm %d %.0f", s_WormIndex, s_WormTpHeight);
            g_Bridge.SendCommand(cmd);
        }
        ImGui::EndGroup();
    }
    ImGui::EndChild();

    ImGui::SameLine(0, gap);

    // Sandworm Right Card: Animations (All Original SpinBoxes)
    ImGui::BeginChild("##WormAnimCard", ImVec2(halfW, 240.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 10));
        ImGui::BeginGroup();
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE), "Sandworm Animation Triggers");
        ImGui::PopFont();
        ImGui::SameLine(0, 14.0f);
        ImGui::Checkbox("Loop Anim##wloop", &s_WormLoopAnim);
        ImGui::Dummy(ImVec2(0, 4.0f));

        ImGui::PushItemWidth(96.0f);
        ImGui::InputInt("Breach##wb", &s_WormBreachIdx, 1, 1); ImGui::SameLine(0, 10.0f);
        ImGui::InputInt("Vert##wv", &s_WormVertAttackIdx, 1, 1); ImGui::SameLine(0, 10.0f);
        ImGui::InputInt("Idle##wi", &s_WormIdleIdx, 1, 1);
        ImGui::InputInt("Atk Idx##wa", &s_WormAttackIdx, 1, 1); ImGui::SameLine(0, 10.0f);
        ImGui::InputInt("Diff##wad", &s_WormAttackDiff, 1, 1); ImGui::SameLine(0, 10.0f);
        ImGui::InputInt("End##wae", &s_WormAttackEnding, 1, 1);
        ImGui::PopItemWidth();

        ImGui::Dummy(ImVec2(0, 4.0f));
        float bw2 = (halfW - 32.0f) * 0.5f;
        int lp = s_WormLoopAnim ? 1 : 0;
        if (DockerButton("Play Breach Anim", ImVec2(bw2, 30.0f), BtnTone::Warning)) {
            char cmd[96]; std::snprintf(cmd, sizeof(cmd), "SandwormActivateBreachAnimation %d %d", s_WormBreachIdx, lp);
            g_Bridge.SendCommand(cmd);
        }
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Play Vertical Attack", ImVec2(bw2, 30.0f), BtnTone::Danger)) {
            char cmd[96]; std::snprintf(cmd, sizeof(cmd), "SandwormActivateVerticalAttackAnimation %d %d", s_WormVertAttackIdx, lp);
            g_Bridge.SendCommand(cmd);
        }
        if (DockerButton("Play Attack Anim", ImVec2(bw2, 30.0f), BtnTone::Danger)) {
            char cmd[96]; std::snprintf(cmd, sizeof(cmd), "SandwormActivateAttackAnimation %d %d %d %d", s_WormAttackIdx, s_WormAttackDiff, s_WormAttackEnding, lp);
            g_Bridge.SendCommand(cmd);
        }
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Stop Looping Anim", ImVec2(bw2, 30.0f), BtnTone::Success)) {
            g_Bridge.SendCommand("SandwormDeactivateLoopingAnimation");
        }
        if (DockerButton("Play Idle Animation", ImVec2(bw2, 30.0f))) {
            // As the classic admin panel's idle animation button.
            g_Bridge.SendCommand("SandwormActivateIdleAnimation");
        }
        ImGui::EndGroup();
    }
    ImGui::EndChild();

    ImGui::Dummy(ImVec2(0, 8.0f));
    DrawSectionHeader("Spice Fields, Addiction & Spice Visions", "UResourceFieldCheatManager • SpiceAddiction • SpiceVision");

    // Bottom Left: Spice Fields
    ImGui::BeginChild("##SpiceFieldCard", ImVec2(halfW, 195.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 10));
        ImGui::BeginGroup();
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE), "Spice Fields (ResourceField)");
        ImGui::PopFont();
        ImGui::Dummy(ImVec2(0, 6.0f));

        float bw = (halfW - 32.0f) * 0.5f;
        if (DockerButton("Activate Nearest Field",   ImVec2(bw, 30.0f), BtnTone::Primary)) g_Bridge.SendCommand("ResourceFieldActivateNearestField");
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Replenish Nearest Field",  ImVec2(bw, 30.0f), BtnTone::Success)) g_Bridge.SendCommand("ResourceFieldReplenishNearestField");
        // Field types are DA_FieldType_* data assets; medium / large spice
        // fields only exist in the Deep Desert.
        static const char* kFieldTypes[] = { "DA_FieldType_Spice_Small", "DA_FieldType_Spice_Medium", "DA_FieldType_Spice_Large", "DA_FieldType_FlourSand_Small" };
        static int s_FieldType = 0;
        ImGui::PushItemWidth(bw - 96.0f);
        ImGui::Combo("##fieldtype", &s_FieldType, kFieldTypes, IM_ARRAYSIZE(kFieldTypes));
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Activate##ftype", ImVec2(90.0f, 30.0f), BtnTone::Warning)) {
            g_Bridge.SendCommand(std::string("ResourceFieldActivateNearestFieldOfType ") + kFieldTypes[s_FieldType]);
        }
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("TP Nearest Active Field",  ImVec2(bw, 30.0f))) g_Bridge.SendCommand("ResourceFieldTeleportToNearestActiveField");
        if (DockerButton("TP Nearest Inactive Field",ImVec2(bw, 30.0f))) g_Bridge.SendCommand("ResourceFieldTeleportToNearestInactiveField");
        ImGui::SameLine(0, 8.0f);
        if (DockerButton("Deactivate Nearest Field", ImVec2(bw, 30.0f), BtnTone::Danger)) g_Bridge.SendCommand("ResourceFieldDeactivateNearestField");
        if (DockerButton("Deactivate ALL Fields",    ImVec2(halfW - 24.0f, 28.0f), BtnTone::Danger)) g_Bridge.SendCommand("ResourceFieldDeactivateAllFields");
        ImGui::EndGroup();
    }
    ImGui::EndChild();

    ImGui::SameLine(0, gap);

    // Bottom Right: Spice Addiction & Visions
    ImGui::BeginChild("##SpiceAddictCard", ImVec2(halfW, 195.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 10));
        ImGui::BeginGroup();
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE), "Spice Addiction & Spice Visions");
        ImGui::PopFont();
        ImGui::Dummy(ImVec2(0, 4.0f));

        ImGui::PushItemWidth(104.0f);
        ImGui::InputInt("Amt##spamt", &s_SpiceConsumeAmt, 25, 100); ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Consume", ImVec2(78.0f, 26.0f), BtnTone::Warning)) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "SpiceAddictionConsumeSpice %d", s_SpiceConsumeAmt); g_Bridge.SendCommand(cmd);
        }
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Clear Spice", ImVec2(88.0f, 26.0f))) g_Bridge.SendCommand("SpiceAddictionSetConsumedSpice 0");
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Reset Addiction", ImVec2(halfW - 336.0f > 105.0f ? halfW - 336.0f : 112.0f, 26.0f), BtnTone::Success)) {
            g_Bridge.SendCommand("SpiceAddictionResetSpiceAddiction");
        }

        ImGui::PushItemWidth(62.0f);
        ImGui::InputFloat("Lvl##sal", &s_SpiceAddictionLvl, 0, 0, "%.1f"); ImGui::SameLine(0, 6.0f);
        if (DockerButton("Set Lvl", ImVec2(64.0f, 24.0f))) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "SpiceAddictionSetAddictionLevel %.1f", s_SpiceAddictionLvl); g_Bridge.SendCommand(cmd);
        }
        ImGui::SameLine(0, 8.0f);
        ImGui::InputFloat("Exp##sae", &s_SpiceExposureVal, 0, 0, "%.0f"); ImGui::SameLine(0, 6.0f);
        if (DockerButton("Set Exp", ImVec2(64.0f, 24.0f))) {
            char cmd[64]; std::snprintf(cmd, sizeof(cmd), "SpiceAddictionSetSpiceExposure %.1f", s_SpiceExposureVal); g_Bridge.SendCommand(cmd);
        }
        ImGui::PopItemWidth();

        ImGui::Dummy(ImVec2(0, 4.0f));
        if (ImGui::Checkbox("Vision (Player)", &s_SpiceVisionPlayer)) {
            g_Bridge.SendCommand(s_SpiceVisionPlayer ? "SpiceVisionSetEnabledOnPlayer 1" : "SpiceVisionSetEnabledOnPlayer 0");
        }
        // "Vision (Server)" removed: SpiceVisionSetEnabledOnServer sent through
        // ServerExecRPC never reaches the game server.

        ImGui::PushItemWidth(halfW - 210.0f);
        ImGui::InputTextWithHint("##svcue", "Spice Vision Cue...", s_SpiceVisionCue, sizeof(s_SpiceVisionCue));
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Trigger", ImVec2(82.0f, 26.0f), BtnTone::Primary)) {
            g_Bridge.SendCommand(s_SpiceVisionCue[0] ? (std::string("TriggerSpiceVision ") + s_SpiceVisionCue) : "TriggerSpiceVision");
        }
        ImGui::SameLine(0, 6.0f);
        if (DockerButton("Remove", ImVec2(82.0f, 26.0f), BtnTone::Danger)) g_Bridge.SendCommand("RemoveSpiceVision");
        ImGui::EndGroup();
    }
    ImGui::EndChild();
}

// ============================================================================
// TAB 8: QUICK CHEATS (the classic admin panel's "Quick Cheats Setup" column)
// ============================================================================
// Every button calls the game's own click handler of the matching button in
// W_AdminPanel_QuickCheats (main.lua: "panel W_AdminPanel_QuickCheats.<handler>"),
// so it does exactly what the classic panel does; main.lua forwards the
// commands those handlers run to the server.
static void QuickCheatButton(const char* label, const char* button, int boundEvent, float w, BtnTone tone = BtnTone::Default) {
    if (DockerButton(label, ImVec2(w, 30.0f), tone)) {
        char cmd[256];
        std::snprintf(cmd, sizeof(cmd),
                      "panel W_AdminPanel_QuickCheats.BndEvt__W_AdminPanel_QuickCheats_%s_K2Node_ComponentBoundEvent_%d_OnButtonClickedEvent__DelegateSignature",
                      button, boundEvent);
        g_Bridge.SendCommand(cmd, "QuickCheat");
    }
}

static void RenderTabQuickCheats(float availW) {
    float gap = 8.0f;
    float w2 = (availW - gap) * 0.5f;
    float w3 = (availW - gap * 2.0f) / 3.0f;

    DrawSectionHeader("Quick Cheats Setup", "One click - the same presets as the classic admin panel (Shift+F8)");
    QuickCheatButton("Quick Gameplay", "B_QuickGameplay_1", 3, w2, BtnTone::Success); ImGui::SameLine(0, gap);
    QuickCheatButton("No Cheats", "B_NoCheats", 20, w2, BtnTone::Danger);
    QuickCheatButton("Gameplay W/ Cold/Heat", "B_QuickGameplay", 2, w2); ImGui::SameLine(0, gap);
    QuickCheatButton("Quick Art", "B_QuickArt", 5, w2);

    ImGui::Dummy(ImVec2(0, 6.0f));
    DrawSectionHeader("Ready for Location", "Landsraad locations force-reveal missions - accept them in the Landsraad tab");
    QuickCheatButton("Polar Cap Journey", "B_ReadyPolarcap", 6, w3); ImGui::SameLine(0, gap);
    QuickCheatButton("Hagga Landsraad", "B_ReadySurvival1Landsraad", 26, w3, BtnTone::Primary); ImGui::SameLine(0, gap);
    QuickCheatButton("The Broodworks", "B_ReadyBroodworks", 14, w3);
    QuickCheatButton("Ready For Polar Cap", "B_ReadyForPolarCap", 28, w3, BtnTone::Success); ImGui::SameLine(0, gap);
    QuickCheatButton("Blushing Cavern", "B_ReadyBlushing", 12, w3); ImGui::SameLine(0, gap);
    QuickCheatButton("Wind Pass", "B_ReadyWindPass", 10, w3);
    QuickCheatButton("Ruins of Tsimpo", "B_ReadyTsimpo", 11, w3); ImGui::SameLine(0, gap);
    QuickCheatButton("Wreck of Tyche", "B_ReadyWreck", 15, w3); ImGui::SameLine(0, gap);
    QuickCheatButton("Smuggler's Run", "B_ReadySmugglersRun", 13, w3);

    ImGui::Dummy(ImVec2(0, 6.0f));
    DrawSectionHeader("Gear", "Gear sets and supplies");
    QuickCheatButton("Polar Light", "B_ScoutPolar", 16, w2); ImGui::SameLine(0, gap);
    QuickCheatButton("Polar Heavy", "B_HeavyPolar", 17, w2);
    QuickCheatButton("T6 Light", "B_ScoutT6", 18, w2); ImGui::SameLine(0, gap);
    QuickCheatButton("T6 Heavy", "B_HeavyT6", 19, w2);
    QuickCheatButton("Healkits", "B_Healkits", 21, w3, BtnTone::Success); ImGui::SameLine(0, gap);
    QuickCheatButton("Ammo", "B_Ammo", 22, w3, BtnTone::Warning); ImGui::SameLine(0, gap);
    QuickCheatButton("Refill All Water Containers", "B_RefiillWater", 25, w3, BtnTone::Success);

    ImGui::Dummy(ImVec2(0, 6.0f));
    DrawSectionHeader("Skills and Techs", "Unlocks");
    QuickCheatButton("Unlock Everything", "B_UnlockEverything", 23, w2, BtnTone::Success); ImGui::SameLine(0, gap);
    QuickCheatButton("Unlock All Max Tier Skills", "B_AllSkills_1", 1, w2);
    QuickCheatButton("Unlock All Technologies", "B_AllTechs", 0, w2); ImGui::SameLine(0, gap);
    QuickCheatButton("Unlock Third Ability Slot", "CheatButton_119", 29, w2);

    ImGui::Dummy(ImVec2(0, 6.0f));
    DrawSectionHeader("Ready for Landsraad", "Landsraad helpers");
    QuickCheatButton("Landsraad - Atreides", "B_ReadyLandsraad", 7, w2); ImGui::SameLine(0, gap);
    QuickCheatButton("Landsraad - Harkonnen", "B_ReadyLandsraad_1", 8, w2);
    QuickCheatButton("Reveal All Tasks", "B_LandsraadDebug_RevealAll", 9, w2); ImGui::SameLine(0, gap);
    QuickCheatButton("Clear Abandon Cooldown", "B_LandsraadDebug_ClearCooldown", 24, w2);

    ImGui::Dummy(ImVec2(0, 6.0f));
    DrawSectionHeader("Extras", "Endgame presets change the character a lot");
    QuickCheatButton("Dismiss All Tutorials", "B_ClearTutorials", 27, w3, BtnTone::Warning); ImGui::SameLine(0, gap);
    QuickCheatButton("Harkonnen - Endgame", "B_HarkonnenEndgame", 30, w3, BtnTone::Danger);
}

// ============================================================================
// TAB 6: DEBUG & TOOLS (Original GM Debug Flags, Utility Actions, Classic Fallback)
// ============================================================================
static void RenderTabDebugTools(float availW) {
    DrawSectionHeader("Debug & Diagnostic Flags", "Audio • Action System • Damage Override • Visuals");
    RenderFlagGrid(GetDebugFlags(), availW, 3);

    ImGui::Dummy(ImVec2(0, 10.0f));
    DrawSectionHeader("GM Utility & Server Maintenance Actions", "Original W_AdminPanel Utility Buttons");

    float gap = 8.0f;
    float bw = (availW - gap * 3.0f) / 4.0f;
    if (DockerButton("Fill All Water",      ImVec2(bw, 38.0f), BtnTone::Success)) g_Bridge.SendCommand("sethydration 100");
    ImGui::SameLine(0, gap);
    if (DockerButton("Refuel Generators",   ImVec2(bw, 38.0f))) g_Bridge.SendCommand("AddRequiredItemsToAllInventoryGeneratorsInClosestBase");
    ImGui::SameLine(0, gap);
    if (DockerButton("Reset Detection",     ImVec2(bw, 38.0f))) g_Bridge.SendCommand("PatrolShipResetDetectionOnNearest");
    ImGui::SameLine(0, gap);
    // "ResetLandsraad" is no command of the game (only DebugLandsraad* cheats).
    if (DockerButton("Fill Water Fillables", ImVec2(bw, 38.0f), BtnTone::Success)) g_Bridge.SendCommand("UpdateAllWaterFillables");

    if (DockerButton("Component Audit",     ImVec2(bw, 38.0f))) g_Bridge.SendCommand("FGL.ComponentAuditRequested");
    ImGui::SameLine(0, gap);
    if (DockerButton("Print Position (F10)",ImVec2(bw, 38.0f))) { g_Bridge.SendCommand("PrintPos"); g_Bridge.SendControl("@REQ_POS"); }
    ImGui::SameLine(0, gap);
    if (DockerButton("Sync Live Catalogs",  ImVec2(bw, 38.0f), BtnTone::Success)) g_Bridge.SendControl("@REFRESH_CATALOG");
    ImGui::SameLine(0, gap);
    if (DockerButton("Classic W_AdminPanel",ImVec2(bw, 38.0f), BtnTone::Primary)) {
        g_Bridge.SetVisibleLocal(false, true);
        g_Bridge.SendControl("@OPEN_CLASSIC");
    }
}

// ============================================================================
// TAB 7: SERVER & LOG (Dune Docker Telemetry, Overlay Prefs, Live RPC Console)
// ============================================================================
static void RenderTabServerLog(float availW, float availH) {
    const BridgeState st = g_Bridge.GetStateSnapshot();
    const auto logs = g_Bridge.GetLogsSnapshot();

    DrawSectionHeader("Dune Docker Server & FLS-GM-Gate Telemetry", "Dual FLS Authorization • Live Security Status");

    float gap = 10.0f;
    float cw = (availW - gap * 3.0f) / 4.0f;
    auto DrawStatCard = [&](const char* id, const char* label, const char* value, const char* sub, ImU32 valCol) {
        ImGui::BeginChild(id, ImVec2(cw, 74.0f), true);
        ImGui::SetCursorPos(ImVec2(12, 10));
        ImGui::BeginGroup();
        ImGui::PushFont(g_Fonts.small);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TEXT_MUTED), "%s", label);
        ImGui::PopFont();
        ImGui::PushFont(g_Fonts.bold);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(valCol), "%s", value);
        ImGui::PopFont();
        ImGui::PushFont(g_Fonts.mono);
        ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TEXT_SECONDARY), "%s", sub);
        ImGui::PopFont();
        ImGui::EndGroup();
        ImGui::EndChild();
    };

    DrawStatCard("##sc1", "SERVER INSTANCE", st.serverAddr.c_str(), "Dune Docker", COL_TITLE);
    ImGui::SameLine(0, gap);
    DrawStatCard("##sc2", "AUTHORIZED FLS ID", st.flsId.c_str(), st.playerName.c_str(), COL_OK_TEXT);
    ImGui::SameLine(0, gap);
    DrawStatCard("##sc3", "PRIVILEGE ROLE", st.privilegeLabel.c_str(), st.cheatMgr.c_str(), COL_WATER);
    ImGui::SameLine(0, gap);
    DrawStatCard("##sc4", "LIVE CATALOGS", std::to_string(s_CachedItems.size()).c_str(), "Items • 118 Sets • 10 Veh", COL_TEXT_STRONG);

    ImGui::Dummy(ImVec2(0, 8.0f));
    ImGui::BeginChild("##UiPrefsBar", ImVec2(availW, 46.0f), true);
    {
        ImGui::SetCursorPos(ImVec2(12, 11));
        ImGui::Checkbox("Show Floating Active-Cheat HUD Chips when menu is closed", &g_Prefs.showHudChips);
        ImGui::SameLine(0, 28.0f);
        ImGui::PushItemWidth(170.0f);
        ImGui::SliderFloat("Panel Opacity", &g_Prefs.opacity, 0.72f, 1.00f, "%.2f");
        ImGui::PopItemWidth();
        ImGui::SameLine(0, 18.0f);
        if (DockerButton("Clear Log", ImVec2(92.0f, 24.0f))) g_Bridge.ClearLogs();
    }
    ImGui::EndChild();

    ImGui::Dummy(ImVec2(0, 8.0f));
    DrawSectionHeader("Live ServerExecRPC Console", "Execute any UE5 CheatManager / ServerExec command");

    float logH = std::max(140.0f, availH - 295.0f);
    ImGui::BeginChild("##ConsoleFeed", ImVec2(availW, logH), true);
    {
        ImGui::PushFont(g_Fonts.mono);
        for (const auto& entry : logs) {
            ImU32 col = COL_TEXT_SUBTLE;
            if (entry.kind == 1) col = COL_OK_TEXT;
            else if (entry.kind == 2) col = COL_TITLE;
            else if (entry.kind == 3) col = COL_DANGER_TEXT;
            ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TEXT_MUTED), "[%s]", entry.timestamp.c_str());
            ImGui::SameLine();
            ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_GOLD), "[%s]", entry.tag.c_str());
            ImGui::SameLine();
            ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(col), "%s", entry.message.c_str());
        }
        if (ImGui::GetScrollY() >= ImGui::GetScrollMaxY() - 20.0f) ImGui::SetScrollHereY(1.0f);
        ImGui::PopFont();
    }
    ImGui::EndChild();

    ImGui::Dummy(ImVec2(0, 4.0f));
    ImGui::PushItemWidth(availW - 118.0f);
    bool submit = ImGui::InputTextWithHint("##cmd_in", "Enter console command (e.g. Fly, sethydration 100, SpawnVehicle Sandbike Default)...",
                                           s_ConsoleInput, sizeof(s_ConsoleInput),
                                           ImGuiInputTextFlags_EnterReturnsTrue | ImGuiInputTextFlags_CallbackHistory,
                                           ConsoleInputCallback);
    ImGui::PopItemWidth();
    ImGui::SameLine(0, 6.0f);
    if (DockerButton("Execute", ImVec2(110.0f, 28.0f), BtnTone::Primary) || submit) {
        if (s_ConsoleInput[0]) {
            std::string cmd = s_ConsoleInput;
            s_CmdHistory.push_back(cmd);
            s_HistoryPos = -1;
            g_Bridge.SendCommand(cmd);
            s_ConsoleInput[0] = '\0';
        }
    }
}

} // anonymous namespace

// ============================================================================
// Optional Floating HUD Chips (Top-Right, Default OFF)
// ============================================================================
void RenderFloatingHudChips(float viewportW, float /*viewportH*/) {
    if (!g_Prefs.showHudChips) return;

    std::vector<const char*> activeChips;
    for (const auto& f : GetPlayerFlags()) {
        if (f.chipLabel && f.chipLabel[0] && g_Bridge.GetFlag(f.id)) activeChips.push_back(f.chipLabel);
    }
    for (const auto& f : GetBuildFlags()) {
        if (f.chipLabel && f.chipLabel[0] && g_Bridge.GetFlag(f.id)) activeChips.push_back(f.chipLabel);
    }
    if (activeChips.empty()) return;

    ImGui::SetNextWindowPos(ImVec2(viewportW - 16.0f, 16.0f), ImGuiCond_Always, ImVec2(1.0f, 0.0f));
    ImGui::SetNextWindowBgAlpha(0.0f);
    ImGuiWindowFlags flags = ImGuiWindowFlags_NoDecoration | ImGuiWindowFlags_NoInputs |
                             ImGuiWindowFlags_AlwaysAutoResize | ImGuiWindowFlags_NoFocusOnAppearing |
                             ImGuiWindowFlags_NoNav | ImGuiWindowFlags_NoSavedSettings;
    if (ImGui::Begin("##DuneDockerHudChips", nullptr, flags)) {
        ImDrawList* dl = ImGui::GetWindowDrawList();
        ImVec2 cur = ImGui::GetCursorScreenPos();
        float x = cur.x;
        for (const char* lbl : activeChips) {
            DrawStatusPill(dl, ImVec2(x, cur.y), lbl, IM_COL32(20, 23, 26, 230), COL_OK, COL_OK_TEXT, COL_OK);
            ImGui::PushFont(g_Fonts.small);
            x += ImGui::CalcTextSize(lbl).x + 38.0f;
            ImGui::PopFont();
        }
        ImGui::Dummy(ImVec2(x - cur.x, 26.0f));
    }
    ImGui::End();
}

// ============================================================================
// Main Window: "Dune Docker GM Interface" (Horizontal Tab Navigation)
// ============================================================================
bool RenderMainOverlay(float viewportW, float viewportH) {
    SyncDynamicCatalogsIfChanged();
    const BridgeState st = g_Bridge.GetStateSnapshot();
    bool closeRequested = false;

    float winW = std::clamp(viewportW * 0.84f, 960.0f, 1340.0f);
    float winH = std::clamp(viewportH * 0.84f, 640.0f, 820.0f);
    ImVec2 winPos((viewportW - winW) * 0.5f, (viewportH - winH) * 0.5f);

    ImGui::SetNextWindowPos(winPos, ImGuiCond_Always);
    ImGui::SetNextWindowSize(ImVec2(winW, winH), ImGuiCond_Always);

    ImGuiWindowFlags wflags = ImGuiWindowFlags_NoDecoration | ImGuiWindowFlags_NoMove |
                              ImGuiWindowFlags_NoResize | ImGuiWindowFlags_NoSavedSettings |
                              ImGuiWindowFlags_NoBringToFrontOnFocus;

    if (ImGui::Begin("##DuneDockerGMInterface", nullptr, wflags)) {
        ImDrawList* dl = ImGui::GetWindowDrawList();
        ImVec2 p0 = ImGui::GetWindowPos();
        ImVec2 p1(p0.x + winW, p0.y + winH);

        constexpr float headerH = 58.0f;
        constexpr float tabBarH = 48.0f;
        constexpr float footerH = 34.0f;

        DrawDockerWindowFrame(dl, p0, p1, headerH, tabBarH, footerH, g_Prefs.opacity);

        // ---- 1. TOPBAR (Dune Docker Brand + Live Auth Pills + Close) ----
        DrawDockerEmblem(dl, ImVec2(p0.x + 30.0f, p0.y + headerH * 0.5f), 17.0f);

        ImGui::PushFont(g_Fonts.title);
        dl->AddText(ImVec2(p0.x + 56.0f, p0.y + 10.0f), COL_TITLE, "Dune Docker GM Interface");
        ImGui::PopFont();

        ImGui::PushFont(g_Fonts.small);
        char brandSub[128];
        std::snprintf(brandSub, sizeof(brandSub), "Self-Hosted GM Console  •  %s", st.serverAddr.c_str());
        dl->AddText(ImVec2(p0.x + 56.0f, p0.y + 34.0f), COL_TEXT_SECONDARY, brandSub);
        ImGui::PopFont();

        // Right-aligned Dune Docker Status Badges + Close button
        float closeW = 78.0f;
        ImGui::SetCursorScreenPos(ImVec2(p1.x - closeW - 14.0f, p0.y + 15.0f));
        if (DockerButton("Close  F8", ImVec2(closeW, 28.0f), BtnTone::Danger)) {
            closeRequested = true;
        }

        char roleBadge[96];
        std::snprintf(roleBadge, sizeof(roleBadge), "%s  •  %s", st.playerName.c_str(), st.privilegeLabel.c_str());
        ImGui::PushFont(g_Fonts.small);
        float roleW = ImGui::CalcTextSize(roleBadge).x + 22.0f;
        char flsBadge[64];
        std::snprintf(flsBadge, sizeof(flsBadge), "FLS %s", st.flsId.c_str());
        float flsW = ImGui::CalcTextSize(flsBadge).x + 34.0f;
        ImGui::PopFont();

        float roleX = p1.x - closeW - 24.0f - roleW;
        DrawStatusPill(dl, ImVec2(roleX, p0.y + 17.0f), roleBadge,
                       IM_COL32(240, 199, 96, 26), IM_COL32(240, 199, 96, 130), IM_COL32(255, 224, 149, 255));

        float flsX = roleX - 8.0f - flsW;
        DrawStatusPill(dl, ImVec2(flsX, p0.y + 17.0f), flsBadge,
                       IM_COL32(26, 56, 41, 210), COL_OK, COL_OK_TEXT, COL_OK_TEXT);

        // ---- 2. HORIZONTAL TAB NAVIGATION BAR (8 Full-Parity Modules) ----
        struct TabDef { const char* id; const char* label; int icon; int index; };
        static const TabDef kTabs[] = {
            { "##tab_8", "Quick Cheats",    13, 8 },
            { "##tab_0", "Player",          0,  0 },
            { "##tab_1", "Items & Sets",    1,  1 },
            { "##tab_2", "Vehicles & Map",  2,  2 },
            { "##tab_3", "World & Weather", 3,  3 },
            { "##tab_4", "Build & AI",      10, 4 },
            { "##tab_5", "Worm & Spice",    11, 5 },
            { "##tab_6", "Debug & Tools",   12, 6 },
            { "##tab_7", "Server & Log",    4,  7 },
        };
        constexpr int kTabCount = 9;
        float padX = 14.0f;
        float tabGap = 6.0f;
        float tabW = (winW - padX * 2.0f - tabGap * (kTabCount - 1)) / (float)kTabCount;
        float tabY = p0.y + headerH + 7.0f;

        for (int i = 0; i < kTabCount; ++i) {
            ImGui::SetCursorScreenPos(ImVec2(p0.x + padX + i * (tabW + tabGap), tabY));
            if (DockerTabButton(kTabs[i].id, kTabs[i].label, nullptr, kTabs[i].icon, s_ActiveTab == kTabs[i].index, tabW, 34.0f)) {
                s_ActiveTab = kTabs[i].index;
            }
        }

        // ---- 3. MAIN FULL-WIDTH CONTENT WORKSPACE ----
        float contentTop = p0.y + headerH + tabBarH + 10.0f;
        float contentH   = winH - headerH - tabBarH - footerH - 18.0f;
        float contentW   = winW - padX * 2.0f;

        ImGui::SetCursorScreenPos(ImVec2(p0.x + padX, contentTop));
        ImGui::PushStyleColor(ImGuiCol_ChildBg, ImVec4(0, 0, 0, 0));
        ImGui::PushStyleVar(ImGuiStyleVar_ChildBorderSize, 0.0f);
        ImGui::BeginChild("##MainWorkspace", ImVec2(contentW, contentH), false);
        {
            float innerW = ImGui::GetContentRegionAvail().x;
            float innerH = ImGui::GetContentRegionAvail().y;
            switch (s_ActiveTab) {
                case 0: RenderTabPlayer(innerW); break;
                case 1: RenderTabItems(innerW, innerH); break;
                case 2: RenderTabVehiclesMap(innerW, innerH); break;
                case 3: RenderTabWorldWeather(innerW); break;
                case 4: RenderTabBuildAi(innerW); break;
                case 5: RenderTabWormSpice(innerW); break;
                case 6: RenderTabDebugTools(innerW); break;
                case 7: RenderTabServerLog(innerW, innerH); break;
                case 8: RenderTabQuickCheats(innerW); break;
            }
        }
        ImGui::EndChild();
        ImGui::PopStyleVar();
        ImGui::PopStyleColor();

        // ---- 4. FOOTER STATUS BAR ----
        float footY = p1.y - footerH + 9.0f;
        ImGui::PushFont(g_Fonts.mono);
        char footLeft[160];
        std::snprintf(footLeft, sizeof(footLeft), "POS: X %.0f  Y %.0f  Z %.0f   |   F8 Toggle  •  F9 Fly  •  F10 Pos  •  Shift+F8 Classic",
                      st.posX, st.posY, st.posZ);
        dl->AddText(ImVec2(p0.x + padX, footY), COL_TEXT_MUTED, footLeft);

        const char* footRight = "Dune Docker GM Interface • FLS-GM-Gate Active";
        ImVec2 frSz = ImGui::CalcTextSize(footRight);
        dl->AddText(ImVec2(p1.x - padX - frSz.x, footY), COL_GOLD, footRight);
        ImGui::PopFont();
    }
    ImGui::End();

    return closeRequested;
}

} // namespace OverlayUI
