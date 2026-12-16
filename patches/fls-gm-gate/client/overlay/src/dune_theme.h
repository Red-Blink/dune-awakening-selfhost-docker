#pragma once

#include "imgui.h"

namespace DuneTheme {

// ============================================================================
// Authentic Dune Docker Web Console Color Palette
// Source: https://github.com/Red-Blink/dune-awakening-selfhost-docker (styles.css)
// ============================================================================
constexpr ImU32 COL_BG             = IM_COL32(13, 15, 18, 246);   // --bg: #0d0f12
constexpr ImU32 COL_PANEL          = IM_COL32(23, 26, 29, 244);   // --panel: #171a1d
constexpr ImU32 COL_PANEL_SOFT     = IM_COL32(20, 23, 26, 246);   // --panel-soft: #14171a
constexpr ImU32 COL_PANEL_MUTED    = IM_COL32(16, 19, 22, 248);   // --panel-muted: #101316
constexpr ImU32 COL_CARD_BG        = IM_COL32(21, 23, 25, 242);   // --surface-b: #151719
constexpr ImU32 COL_CARD_HOVER     = IM_COL32(37, 32, 27, 248);   // --surface-a: #25201b
constexpr ImU32 COL_CARD_ACTIVE    = IM_COL32(47, 37, 25, 248);   // --surface-ab: #2f2519
constexpr ImU32 COL_INPUT_BG       = IM_COL32(13, 15, 18, 250);   // dark inset input

constexpr ImU32 COL_BORDER         = IM_COL32(48, 43, 37, 255);   // --border: #302b25
constexpr ImU32 COL_BORDER_STRONG  = IM_COL32(77, 64, 50, 255);   // --border-strong: #4d4032
constexpr ImU32 COL_BORDER_SUBTLE  = IM_COL32(48, 43, 37, 210);
constexpr ImU32 COL_BORDER_MED     = IM_COL32(77, 64, 50, 255);
constexpr ImU32 COL_BORDER_BRIGHT  = IM_COL32(212, 154, 92, 255); // --accent-strong: #d49a5c

constexpr ImU32 COL_TITLE          = IM_COL32(255, 208, 138, 255);// --title: #ffd08a
constexpr ImU32 COL_GOLD           = IM_COL32(198, 139, 74, 255); // --accent: #c68b4a
constexpr ImU32 COL_GOLD_BRIGHT    = IM_COL32(255, 208, 138, 255);// --title: #ffd08a
constexpr ImU32 COL_ACCENT_STRONG  = IM_COL32(212, 154, 92, 255); // --accent-strong: #d49a5c
constexpr ImU32 COL_TAB_ACTIVE_BG  = IM_COL32(155, 95, 42, 255);  // button.active: #9b5f2a
constexpr ImU32 COL_BTN_BG         = IM_COL32(37, 32, 27, 255);   // button: #25201b
constexpr ImU32 COL_BTN_TEXT       = IM_COL32(247, 231, 199, 255);// --ink-y: #f7e7c7

constexpr ImU32 COL_TEXT_PRIMARY   = IM_COL32(243, 239, 231, 255);// --text: #f3efe7
constexpr ImU32 COL_TEXT_STRONG    = IM_COL32(255, 241, 212, 255);// --text-strong: #fff1d4
constexpr ImU32 COL_TEXT_SUBTLE    = IM_COL32(190, 188, 182, 255);// --text-subtle: #bebcb6
constexpr ImU32 COL_TEXT_SECONDARY = IM_COL32(173, 159, 137, 255);// --muted: #ad9f89
constexpr ImU32 COL_TEXT_MUTED     = IM_COL32(151, 150, 146, 255);// --text-faint: #979692

constexpr ImU32 COL_OK             = IM_COL32(61, 139, 98, 255);  // --success: #3d8b62
constexpr ImU32 COL_OK_TEXT        = IM_COL32(155, 230, 189, 255);// --success-text: #9be6bd
constexpr ImU32 COL_DANGER         = IM_COL32(224, 90, 79, 255);  // --danger-signal: #e05a4f
constexpr ImU32 COL_DANGER_BORDER  = IM_COL32(141, 52, 52, 255);  // --danger-strong: #8d3434
constexpr ImU32 COL_DANGER_TEXT    = IM_COL32(255, 180, 168, 255);// --danger-text: #ffb4a8
constexpr ImU32 COL_WARNING        = IM_COL32(169, 121, 50, 255); // --warning: #a97932
constexpr ImU32 COL_WATER          = IM_COL32(133, 183, 235, 255);// --state-motion: #85b7eb
constexpr ImU32 COL_UNIQUE         = IM_COL32(176, 138, 230, 255);

struct Fonts {
    ImFont* body = nullptr;
    ImFont* bold = nullptr;
    ImFont* title = nullptr;
    ImFont* mono = nullptr;
    ImFont* small = nullptr;
};

extern Fonts g_Fonts;

void InitStyleAndFonts(ImGuiIO& io);

// Dune Docker Frame & Layout Helpers
void DrawDockerWindowFrame(ImDrawList* dl, ImVec2 p0, ImVec2 p1, float headerH, float tabBarH, float footerH, float opacityMul);
void DrawDockerEmblem(ImDrawList* dl, ImVec2 center, float radius);
void DrawDiamond(ImDrawList* dl, ImVec2 center, float radius, ImU32 fillCol, ImU32 borderCol = 0);
void DrawSectionHeader(const char* title, const char* subtitle = nullptr);
void DrawStatusPill(ImDrawList* dl, ImVec2 pos, const char* text, ImU32 bgCol, ImU32 borderCol, ImU32 textCol, ImU32 dotCol = 0);

// Dune Docker Controls (Horizontal Tabs, Pill Switches, Styled Buttons & Sliders)
enum class BtnTone {
    Default,
    Primary,
    Success,
    Warning,
    Danger
};

bool DockerTabButton(const char* id, const char* label, const char* badge, int iconType, bool active, float width, float height = 34.0f);
bool DuneQuickCard(const char* id, const char* title, const char* sub, int iconType, bool active, bool danger, ImVec2 size);
bool DuneFlagToggleCard(const char* id, const char* label, const char* cmdHint, bool* v, float width, float height = 50.0f);
bool DockerButton(const char* label, ImVec2 size, BtnTone tone = BtnTone::Default, bool active = false);
bool DuneGoldButton(const char* label, ImVec2 size);
bool DuneSecondaryButton(const char* label, ImVec2 size, bool danger = false, bool active = false);
bool DuneDiamondSliderFloat(const char* id, const char* label, float* v, float vMin, float vMax, const char* valText);
bool DuneDiamondSliderInt(const char* id, const char* label, int* v, int vMin, int vMax, const char* valText);

} // namespace DuneTheme
