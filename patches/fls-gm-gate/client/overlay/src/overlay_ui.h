#pragma once

#include "imgui.h"

namespace OverlayUI {

struct UiPrefs {
    bool showHudChips = false; // Default OFF so closing F8 completely hides the overlay window (toggleable in Server & Log)
    float opacity = 0.96f;
    bool resetPosRequested = false;
};

extern UiPrefs g_Prefs;

// Renders the optional floating Top-Right Active Cheat Chips (even when overlay is closed)
void RenderFloatingHudChips(float viewportW, float viewportH);

// Renders the main Dune: Awakening Imperial GM Command window
// Returns true if user requested closing the overlay (via ESC / F8 button)
bool RenderMainOverlay(float viewportW, float viewportH);

} // namespace OverlayUI
