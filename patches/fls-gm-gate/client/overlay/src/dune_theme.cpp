#include "dune_theme.h"
#include "imgui_internal.h"  // MarkItemEdited for the custom slider

#include <windows.h>
#include <cmath>
#include <cstdio>
#include <algorithm>

namespace DuneTheme {

Fonts g_Fonts;

static ImFont* LoadFontFallback(ImGuiIO& io, const char* const* paths, int count, float sizePx, const ImWchar* ranges) {
    ImFontConfig cfg;
    cfg.OversampleH = 2;
    cfg.OversampleV = 2;
    cfg.PixelSnapH = true;
    for (int i = 0; i < count; ++i) {
        if (GetFileAttributesA(paths[i]) != INVALID_FILE_ATTRIBUTES) {
            ImFont* f = io.Fonts->AddFontFromFileTTF(paths[i], sizePx, &cfg, ranges);
            if (f) return f;
        }
    }
    return io.Fonts->AddFontDefault();
}

void InitStyleAndFonts(ImGuiIO& io) {
    static const ImWchar glyphRanges[] = {
        0x0020, 0x00FF, // Basic Latin + German Umlauts
        0x2010, 0x2030, // Bullets, dashes
        0x221E, 0x221E, // Infinity
        0x25A0, 0x25FF, // Geometric shapes
        0
    };

    // Match Dune Docker's clean modern UI sans-serif stack (Segoe UI / Inter)
    const char* bodyPaths[]  = { "C:\\Windows\\Fonts\\segoeui.ttf",  "C:\\Windows\\Fonts\\seguisb.ttf", "C:\\Windows\\Fonts\\bahnschrift.ttf" };
    const char* boldPaths[]  = { "C:\\Windows\\Fonts\\seguisb.ttf",  "C:\\Windows\\Fonts\\segoeuib.ttf", "C:\\Windows\\Fonts\\segoeui.ttf" };
    const char* titlePaths[] = { "C:\\Windows\\Fonts\\segoeuib.ttf", "C:\\Windows\\Fonts\\seguisb.ttf",  "C:\\Windows\\Fonts\\georgia.ttf" };
    const char* monoPaths[]  = { "C:\\Windows\\Fonts\\consola.ttf",  "C:\\Windows\\Fonts\\lucon.ttf",    "C:\\Windows\\Fonts\\cour.ttf" };

    g_Fonts.body  = LoadFontFallback(io, bodyPaths,  3, 14.5f, glyphRanges);
    g_Fonts.bold  = LoadFontFallback(io, boldPaths,  3, 14.5f, glyphRanges);
    g_Fonts.title = LoadFontFallback(io, titlePaths, 3, 20.0f, glyphRanges);
    g_Fonts.mono  = LoadFontFallback(io, monoPaths,  3, 13.0f, glyphRanges);
    g_Fonts.small = LoadFontFallback(io, bodyPaths,  3, 12.5f, glyphRanges);

    ImGuiStyle& s = ImGui::GetStyle();
    s.WindowRounding    = 8.0f;
    s.ChildRounding     = 8.0f;
    s.FrameRounding     = 6.0f;
    s.PopupRounding     = 6.0f;
    s.ScrollbarRounding = 4.0f;
    s.GrabRounding      = 4.0f;
    s.WindowBorderSize  = 0.0f;
    s.ChildBorderSize   = 1.0f;
    s.FrameBorderSize   = 1.0f;
    s.WindowPadding     = ImVec2(0, 0);
    s.FramePadding      = ImVec2(10, 6);
    s.ItemSpacing       = ImVec2(8, 8);
    s.ScrollbarSize     = 7.0f;

    ImVec4* c = s.Colors;
    c[ImGuiCol_Text]                 = ImGui::ColorConvertU32ToFloat4(COL_TEXT_PRIMARY);
    c[ImGuiCol_TextDisabled]         = ImGui::ColorConvertU32ToFloat4(COL_TEXT_MUTED);
    c[ImGuiCol_WindowBg]             = ImVec4(0, 0, 0, 0);
    c[ImGuiCol_ChildBg]              = ImGui::ColorConvertU32ToFloat4(IM_COL32(23, 26, 29, 232));
    c[ImGuiCol_PopupBg]              = ImGui::ColorConvertU32ToFloat4(IM_COL32(20, 23, 26, 250));
    c[ImGuiCol_Border]               = ImGui::ColorConvertU32ToFloat4(COL_BORDER);
    c[ImGuiCol_FrameBg]              = ImGui::ColorConvertU32ToFloat4(COL_INPUT_BG);
    c[ImGuiCol_FrameBgHovered]       = ImGui::ColorConvertU32ToFloat4(IM_COL32(28, 26, 23, 250));
    c[ImGuiCol_FrameBgActive]        = ImGui::ColorConvertU32ToFloat4(IM_COL32(37, 32, 27, 255));
    c[ImGuiCol_Button]               = ImGui::ColorConvertU32ToFloat4(COL_BTN_BG);
    c[ImGuiCol_ButtonHovered]        = ImGui::ColorConvertU32ToFloat4(IM_COL32(47, 37, 25, 255));
    c[ImGuiCol_ButtonActive]         = ImGui::ColorConvertU32ToFloat4(COL_TAB_ACTIVE_BG);
    c[ImGuiCol_ScrollbarBg]          = ImVec4(0.05f, 0.06f, 0.07f, 0.55f);
    c[ImGuiCol_ScrollbarGrab]        = ImVec4(0.38f, 0.31f, 0.23f, 0.72f);
    c[ImGuiCol_ScrollbarGrabHovered] = ImVec4(0.78f, 0.55f, 0.29f, 0.90f);
    c[ImGuiCol_ScrollbarGrabActive]  = ImVec4(0.83f, 0.60f, 0.36f, 1.00f);
    c[ImGuiCol_Separator]            = ImGui::ColorConvertU32ToFloat4(COL_BORDER);
    c[ImGuiCol_CheckMark]            = ImGui::ColorConvertU32ToFloat4(COL_TITLE);
    c[ImGuiCol_Header]               = ImGui::ColorConvertU32ToFloat4(IM_COL32(47, 37, 25, 235));
    c[ImGuiCol_HeaderHovered]        = ImGui::ColorConvertU32ToFloat4(IM_COL32(77, 55, 32, 245));
    c[ImGuiCol_HeaderActive]         = ImGui::ColorConvertU32ToFloat4(COL_TAB_ACTIVE_BG);
}

static ImU32 ScaleAlpha(ImU32 col, float mul) {
    unsigned int a = (col >> 24) & 0xFF;
    a = (unsigned int)std::clamp(a * mul, 0.0f, 255.0f);
    return (col & 0x00FFFFFFu) | (a << 24);
}

void DrawDiamond(ImDrawList* dl, ImVec2 c, float r, ImU32 fillCol, ImU32 borderCol) {
    ImVec2 pts[4] = {
        ImVec2(c.x, c.y - r),
        ImVec2(c.x + r, c.y),
        ImVec2(c.x, c.y + r),
        ImVec2(c.x - r, c.y)
    };
    if (fillCol != 0) dl->AddConvexPolyFilled(pts, 4, fillCol);
    if (borderCol != 0) dl->AddPolyline(pts, 4, borderCol, ImDrawFlags_Closed, 1.2f);
}

void DrawDockerEmblem(ImDrawList* dl, ImVec2 c, float r) {
    // Rounded amber-obsidian container emblem inspired by Dune Docker
    ImVec2 b0(c.x - r, c.y - r);
    ImVec2 b1(c.x + r, c.y + r);
    dl->AddRectFilled(b0, b1, IM_COL32(37, 30, 22, 255), 7.0f);
    dl->AddRect(b0, b1, COL_ACCENT_STRONG, 7.0f, 0, 1.3f);

    // Inner stylized Arrakis dune horizon + sun circle
    dl->AddCircleFilled(ImVec2(c.x, c.y - r * 0.25f), r * 0.28f, COL_TITLE, 16);
    ImVec2 dune[4] = {
        ImVec2(c.x - r * 0.68f, c.y + r * 0.56f),
        ImVec2(c.x - r * 0.12f, c.y + r * 0.05f),
        ImVec2(c.x + r * 0.35f, c.y + r * 0.30f),
        ImVec2(c.x + r * 0.68f, c.y + r * 0.56f),
    };
    dl->AddPolyline(dune, 4, COL_GOLD, ImDrawFlags_None, 2.0f);
    dl->AddLine(ImVec2(c.x - r * 0.58f, c.y + r * 0.56f), ImVec2(c.x + r * 0.58f, c.y + r * 0.56f), COL_ACCENT_STRONG, 1.4f);
}

void DrawDockerWindowFrame(ImDrawList* dl, ImVec2 p0, ImVec2 p1, float headerH, float tabBarH, float footerH, float opacityMul) {
    float rounding = 10.0f;

    // Soft outer elevation shadow (matches box-shadow: 0 16px 60px rgba(0,0,0,.35))
    dl->AddRectFilled(ImVec2(p0.x - 2, p0.y + 8), ImVec2(p1.x + 2, p1.y + 12),
                      IM_COL32(0, 0, 0, (int)(115 * opacityMul)), rounding + 2.0f);

    // Main Dune Docker canvas (--bg: #0d0f12)
    dl->AddRectFilled(p0, p1, ScaleAlpha(COL_BG, opacityMul), rounding);

    dl->PushClipRect(p0, p1, true);
    // Signature Dune Docker top-left warm amber radial glow (rgba(170,111,45,.18))
    dl->AddCircleFilled(ImVec2(p0.x + 120.0f, p0.y + 40.0f), 420.0f, IM_COL32(170, 111, 45, (int)(26 * opacityMul)), 40);
    dl->AddCircleFilled(ImVec2(p1.x - 160.0f, p1.y - 60.0f), 320.0f, IM_COL32(133, 183, 235, (int)(10 * opacityMul)), 32);

    // Top Header Surface (--panel-soft: #14171a)
    dl->AddRectFilled(p0, ImVec2(p1.x, p0.y + headerH), ScaleAlpha(COL_PANEL_SOFT, opacityMul));
    dl->AddLine(ImVec2(p0.x, p0.y + headerH), ImVec2(p1.x, p0.y + headerH), ScaleAlpha(COL_BORDER, opacityMul), 1.0f);

    // Horizontal Tab Bar Strip (--panel-muted: #101316)
    float tabTop = p0.y + headerH + 1.0f;
    float tabBot = p0.y + headerH + tabBarH;
    dl->AddRectFilled(ImVec2(p0.x, tabTop), ImVec2(p1.x, tabBot), ScaleAlpha(COL_PANEL_MUTED, opacityMul));
    dl->AddLine(ImVec2(p0.x, tabBot), ImVec2(p1.x, tabBot), ScaleAlpha(COL_BORDER_STRONG, opacityMul), 1.0f);

    // Subtle warm amber accent line along top edge
    dl->AddLine(ImVec2(p0.x + 14.0f, p0.y + 1.0f), ImVec2(p1.x - 14.0f, p0.y + 1.0f), ScaleAlpha(IM_COL32(255, 208, 138, 95), opacityMul), 1.5f);

    // Footer Bar (--panel-muted: #101316)
    dl->AddRectFilled(ImVec2(p0.x, p1.y - footerH), p1, ScaleAlpha(COL_PANEL_MUTED, opacityMul));
    dl->AddLine(ImVec2(p0.x, p1.y - footerH), ImVec2(p1.x, p1.y - footerH), ScaleAlpha(COL_BORDER, opacityMul), 1.0f);
    dl->PopClipRect();

    // Outer border (--border-strong: #4d4032)
    dl->AddRect(p0, p1, ScaleAlpha(COL_BORDER_STRONG, opacityMul), rounding, 0, 1.2f);
}

void DrawStatusPill(ImDrawList* dl, ImVec2 pos, const char* text, ImU32 bgCol, ImU32 borderCol, ImU32 textCol, ImU32 dotCol) {
    ImGui::PushFont(g_Fonts.small);
    ImVec2 tsz = ImGui::CalcTextSize(text);
    float padX = 10.0f;
    float dotSpace = (dotCol != 0) ? 12.0f : 0.0f;
    ImVec2 p1(pos.x + padX * 2.0f + dotSpace + tsz.x, pos.y + 24.0f);
    dl->AddRectFilled(pos, p1, bgCol, 12.0f);
    dl->AddRect(pos, p1, borderCol, 12.0f, 0, 1.0f);
    if (dotCol != 0) {
        dl->AddCircleFilled(ImVec2(pos.x + padX + 3.0f, pos.y + 12.0f), 3.6f, dotCol, 12);
    }
    dl->AddText(ImVec2(pos.x + padX + dotSpace, pos.y + (24.0f - tsz.y) * 0.5f), textCol, text);
    ImGui::PopFont();
}

void DrawSectionHeader(const char* title, const char* subtitle) {
    ImDrawList* dl = ImGui::GetWindowDrawList();
    ImVec2 cur = ImGui::GetCursorScreenPos();
    float availW = ImGui::GetContentRegionAvail().x;

    // Small warm amber pill accent bar (Dune Docker panel heading style)
    dl->AddRectFilled(ImVec2(cur.x, cur.y + 2.0f), ImVec2(cur.x + 3.5f, cur.y + 17.0f), COL_GOLD, 2.0f);

    ImGui::SetCursorScreenPos(ImVec2(cur.x + 11.0f, cur.y + 1.0f));
    ImGui::PushFont(g_Fonts.bold);
    ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TITLE), "%s", title);
    ImGui::PopFont();

    if (subtitle && subtitle[0]) {
        ImGui::PushFont(g_Fonts.mono);
        ImVec2 subSz = ImGui::CalcTextSize(subtitle);
        if (availW - subSz.x > 220.0f) {
            ImGui::SetCursorScreenPos(ImVec2(cur.x + availW - subSz.x, cur.y + 2.0f));
            ImGui::TextColored(ImGui::ColorConvertU32ToFloat4(COL_TEXT_MUTED), "%s", subtitle);
        }
        ImGui::PopFont();
    }

    float lineY = cur.y + 22.0f;
    dl->AddLine(ImVec2(cur.x, lineY), ImVec2(cur.x + availW, lineY), COL_BORDER, 1.0f);
    ImGui::SetCursorScreenPos(ImVec2(cur.x, lineY + 8.0f));
}

static void DrawSimpleIcon(ImDrawList* dl, ImVec2 c, int iconType, ImU32 col) {
    switch (iconType) {
        case 0: { // Shield (Player)
            ImVec2 pts[5] = { {c.x, c.y - 6}, {c.x + 5.5f, c.y - 3.5f}, {c.x + 4.5f, c.y + 2.5f}, {c.x, c.y + 6}, {c.x - 4.5f, c.y + 2.5f} };
            dl->AddPolyline(pts, 5, col, ImDrawFlags_Closed, 1.4f);
            break;
        }
        case 1: { // Hex / Box (Items & Sets)
            ImVec2 pts[6] = { {c.x, c.y - 6}, {c.x + 5.5f, c.y - 3}, {c.x + 5.5f, c.y + 3}, {c.x, c.y + 6}, {c.x - 5.5f, c.y + 3}, {c.x - 5.5f, c.y - 3} };
            dl->AddPolyline(pts, 6, col, ImDrawFlags_Closed, 1.4f);
            break;
        }
        case 2: { // Arrow (Vehicles & Map)
            ImVec2 pts[4] = { {c.x + 5.5f, c.y - 5.5f}, {c.x - 5.5f, c.y - 1}, {c.x - 1, c.y + 1}, {c.x + 1, c.y + 5.5f} };
            dl->AddPolyline(pts, 4, col, ImDrawFlags_Closed, 1.4f);
            break;
        }
        case 3: { // Sun (World & Weather)
            dl->AddCircle(c, 3.2f, col, 12, 1.4f);
            for (int i = 0; i < 8; ++i) {
                float a = i * 3.1415926f / 4.0f;
                dl->AddLine(ImVec2(c.x + cosf(a) * 4.6f, c.y + sinf(a) * 4.6f),
                            ImVec2(c.x + cosf(a) * 6.4f, c.y + sinf(a) * 6.4f), col, 1.2f);
            }
            break;
        }
        case 4: { // Terminal >_ (Server & Log)
            dl->AddLine(ImVec2(c.x - 5, c.y - 3.5f), ImVec2(c.x - 1, c.y), col, 1.5f);
            dl->AddLine(ImVec2(c.x - 1, c.y), ImVec2(c.x - 5, c.y + 3.5f), col, 1.5f);
            dl->AddLine(ImVec2(c.x + 1, c.y + 3.5f), ImVec2(c.x + 6, c.y + 3.5f), col, 1.5f);
            break;
        }
        case 5: { // Water drop
            ImVec2 pts[4] = { {c.x, c.y - 6}, {c.x + 4.5f, c.y + 1}, {c.x, c.y + 5.5f}, {c.x - 4.5f, c.y + 1} };
            dl->AddPolyline(pts, 4, COL_WATER, ImDrawFlags_Closed, 1.5f);
            break;
        }
        case 6: { // Health cross
            dl->AddLine(ImVec2(c.x, c.y - 5.5f), ImVec2(c.x, c.y + 5.5f), col, 1.8f);
            dl->AddLine(ImVec2(c.x - 5.5f, c.y), ImVec2(c.x + 5.5f, c.y), col, 1.8f);
            break;
        }
        case 7: { // Wings / Fly
            ImVec2 pts[3] = { {c.x, c.y - 5.5f}, {c.x + 6, c.y + 4.5f}, {c.x - 6, c.y + 4.5f} };
            dl->AddPolyline(pts, 3, col, ImDrawFlags_Closed, 1.4f);
            break;
        }
        case 8: { // Pin / Pos
            dl->AddCircle(ImVec2(c.x, c.y - 1.5f), 3.6f, col, 12, 1.4f);
            dl->AddLine(ImVec2(c.x, c.y + 2), ImVec2(c.x, c.y + 6), col, 1.4f);
            break;
        }
        case 13: { // Lightning bolt (Quick Cheats)
            ImVec2 pts[6] = { {c.x + 1.5f, c.y - 6.5f}, {c.x - 4.0f, c.y + 0.5f}, {c.x - 0.2f, c.y + 0.5f},
                              {c.x - 1.5f, c.y + 6.5f}, {c.x + 4.0f, c.y - 0.5f}, {c.x + 0.2f, c.y - 0.5f} };
            dl->AddPolyline(pts, 6, col, ImDrawFlags_Closed, 1.4f);
            break;
        }
        case 9: { // Danger X
            dl->AddLine(ImVec2(c.x - 4.5f, c.y - 4.5f), ImVec2(c.x + 4.5f, c.y + 4.5f), COL_DANGER, 1.7f);
            dl->AddLine(ImVec2(c.x + 4.5f, c.y - 4.5f), ImVec2(c.x - 4.5f, c.y + 4.5f), COL_DANGER, 1.7f);
            break;
        }
        case 10: { // Build / Hammer / Grid
            dl->AddRect(ImVec2(c.x - 5, c.y - 5), ImVec2(c.x + 5, c.y + 5), col, 1.5f, 0, 1.4f);
            dl->AddLine(ImVec2(c.x - 5, c.y), ImVec2(c.x + 5, c.y), col, 1.2f);
            dl->AddLine(ImVec2(c.x, c.y - 5), ImVec2(c.x, c.y + 5), col, 1.2f);
            break;
        }
        case 11: { // Worm / Ring (Worm & Spice)
            dl->AddCircle(c, 5.5f, col, 14, 1.5f);
            dl->AddCircle(c, 2.2f, col, 10, 1.3f);
            break;
        }
        case 12: { // Wrench / Debug
            dl->AddCircle(ImVec2(c.x, c.y), 4.8f, col, 6, 1.4f);
            dl->AddCircleFilled(c, 1.8f, col, 8);
            break;
        }
        default:
            DrawDiamond(dl, c, 4.8f, 0, col);
            break;
    }
}

bool DockerTabButton(const char* id, const char* label, const char* badge, int iconType, bool active, float width, float height) {
    ImVec2 pos = ImGui::GetCursorScreenPos();
    ImVec2 sz(width, height);
    ImGui::InvisibleButton(id, sz);
    bool hovered = ImGui::IsItemHovered();
    bool clicked = ImGui::IsItemClicked();

    ImDrawList* dl = ImGui::GetWindowDrawList();
    ImVec2 p1(pos.x + sz.x, pos.y + sz.y);

    // Matches Dune Docker button & button.active (#9b5f2a / #d49a5c)
    ImU32 bg  = active ? COL_TAB_ACTIVE_BG : (hovered ? COL_CARD_HOVER : IM_COL32(23, 26, 29, 210));
    ImU32 brd = active ? COL_ACCENT_STRONG : (hovered ? COL_GOLD : COL_BORDER);
    ImU32 txt = active ? COL_TEXT_STRONG   : (hovered ? COL_TITLE : COL_TEXT_SUBTLE);

    dl->AddRectFilled(pos, p1, bg, 6.0f);
    dl->AddRect(pos, p1, brd, 6.0f, 0, active ? 1.2f : 1.0f);

    if (active) {
        dl->AddRectFilled(ImVec2(pos.x + 8.0f, p1.y - 2.5f), ImVec2(p1.x - 8.0f, p1.y), COL_TITLE, 1.5f);
    }

    // Center icon + label (+ optional badge) cleanly inside horizontal tab
    ImGui::PushFont(g_Fonts.bold);
    ImVec2 lsz = ImGui::CalcTextSize(label);
    ImGui::PopFont();

    float badgeW = 0.0f;
    ImVec2 bsz(0, 0);
    if (badge && badge[0]) {
        ImGui::PushFont(g_Fonts.small);
        bsz = ImGui::CalcTextSize(badge);
        ImGui::PopFont();
        badgeW = bsz.x + 12.0f;
    }

    float iconW = (width >= 112.0f) ? 16.0f : 0.0f;
    float totalW = iconW + lsz.x + (badgeW > 0 ? (badgeW + 5.0f) : 0.0f);
    float startX = pos.x + std::max(8.0f, (sz.x - totalW) * 0.5f);
    float midY   = pos.y + sz.y * 0.5f;

    if (iconW > 0.0f) {
        DrawSimpleIcon(dl, ImVec2(startX + 5.0f, midY), iconType, active ? COL_TEXT_STRONG : (hovered ? COL_TITLE : COL_GOLD));
        startX += iconW;
    }

    ImGui::PushFont(g_Fonts.bold);
    dl->AddText(ImVec2(startX, midY - lsz.y * 0.5f), txt, label);
    ImGui::PopFont();

    if (badgeW > 0.0f) {
        float bx = startX + lsz.x + 5.0f;
        ImVec2 bp0(bx, midY - 9.0f);
        ImVec2 bp1(bx + badgeW, midY + 9.0f);
        dl->AddRectFilled(bp0, bp1, active ? IM_COL32(13, 15, 18, 120) : IM_COL32(13, 15, 18, 180), 9.0f);
        dl->AddRect(bp0, bp1, active ? IM_COL32(255, 224, 149, 140) : COL_BORDER_STRONG, 9.0f, 0, 1.0f);
        ImGui::PushFont(g_Fonts.small);
        dl->AddText(ImVec2(bp0.x + 6.0f, bp0.y + (18.0f - bsz.y) * 0.5f), active ? COL_TITLE : COL_TEXT_SECONDARY, badge);
        ImGui::PopFont();
    }

    return clicked;
}

bool DuneQuickCard(const char* id, const char* title, const char* sub, int iconType, bool active, bool danger, ImVec2 size) {
    ImVec2 pos = ImGui::GetCursorScreenPos();
    ImGui::InvisibleButton(id, size);
    bool hovered = ImGui::IsItemHovered();
    bool clicked = ImGui::IsItemClicked();

    ImDrawList* dl = ImGui::GetWindowDrawList();
    ImVec2 p1(pos.x + size.x, pos.y + size.y);

    ImU32 bg = COL_CARD_BG;
    ImU32 brd = COL_BORDER;
    if (danger) {
        bg = hovered ? IM_COL32(62, 26, 24, 245) : IM_COL32(40, 20, 20, 235);
        brd = hovered ? COL_DANGER : COL_DANGER_BORDER;
    } else if (active) {
        bg = COL_CARD_ACTIVE;
        brd = COL_ACCENT_STRONG;
    } else if (hovered) {
        bg = COL_CARD_HOVER;
        brd = COL_GOLD;
    }

    dl->AddRectFilled(pos, p1, bg, 8.0f);
    dl->AddRect(pos, p1, brd, 8.0f, 0, active ? 1.3f : 1.0f);

    ImU32 iconCol = danger ? COL_DANGER : (active ? COL_TITLE : COL_GOLD);
    DrawSimpleIcon(dl, ImVec2(pos.x + size.x * 0.5f, pos.y + 19.0f), iconType, iconCol);

    ImGui::PushFont(g_Fonts.bold);
    ImVec2 tsz = ImGui::CalcTextSize(title);
    dl->AddText(ImVec2(pos.x + (size.x - tsz.x) * 0.5f, pos.y + 33.0f),
                danger ? COL_DANGER_TEXT : (active ? COL_TITLE : COL_TEXT_PRIMARY), title);
    ImGui::PopFont();

    if (sub && sub[0]) {
        ImGui::PushFont(g_Fonts.mono);
        ImVec2 ssz = ImGui::CalcTextSize(sub);
        dl->AddText(ImVec2(pos.x + (size.x - ssz.x) * 0.5f, pos.y + 49.0f), COL_TEXT_MUTED, sub);
        ImGui::PopFont();
    }
    return clicked;
}

bool DuneFlagToggleCard(const char* id, const char* label, const char* cmdHint, bool* v, float width, float height) {
    ImVec2 pos = ImGui::GetCursorScreenPos();
    ImVec2 sz(width, height);
    ImGui::InvisibleButton(id, sz);
    bool hovered = ImGui::IsItemHovered();
    bool clicked = ImGui::IsItemClicked();
    if (clicked && v) {
        *v = !(*v);
    }

    bool enabled = v && *v;
    ImDrawList* dl = ImGui::GetWindowDrawList();
    ImVec2 p1(pos.x + sz.x, pos.y + sz.y);

    // Dune Docker .playerAdmin_customizationCard + .switch-toggle aesthetic
    ImU32 bg  = enabled ? COL_CARD_ACTIVE : (hovered ? COL_CARD_HOVER : COL_CARD_BG);
    ImU32 brd = enabled ? COL_GOLD        : (hovered ? COL_BORDER_STRONG : COL_BORDER);
    dl->AddRectFilled(pos, p1, bg, 8.0f);
    dl->AddRect(pos, p1, brd, 8.0f, 0, enabled ? 1.2f : 1.0f);

    if (enabled) {
        dl->AddRectFilled(ImVec2(pos.x, pos.y + 6.0f), ImVec2(pos.x + 3.0f, p1.y - 6.0f), COL_OK, 1.5f);
    }

    ImGui::PushFont(g_Fonts.bold);
    dl->AddText(ImVec2(pos.x + 12.0f, pos.y + 8.0f), enabled ? COL_TEXT_STRONG : COL_TEXT_PRIMARY, label);
    ImGui::PopFont();

    if (cmdHint && cmdHint[0]) {
        ImGui::PushFont(g_Fonts.mono);
        dl->AddText(ImVec2(pos.x + 12.0f, pos.y + 27.0f), enabled ? COL_TEXT_SECONDARY : COL_TEXT_MUTED, cmdHint);
        ImGui::PopFont();
    }

    // Authentic Dune Docker Rounded Pill Switch (ON / OFF)
    float swW = 50.0f, swH = 22.0f;
    ImVec2 sw0(p1.x - swW - 10.0f, pos.y + (sz.y - swH) * 0.5f);
    ImVec2 sw1(sw0.x + swW, sw0.y + swH);
    dl->AddRectFilled(sw0, sw1, enabled ? IM_COL32(30, 68, 49, 255) : IM_COL32(16, 19, 22, 255), 11.0f);
    dl->AddRect(sw0, sw1, enabled ? COL_OK : COL_BORDER_STRONG, 11.0f, 0, 1.1f);

    // Pill knob + state label
    float knobR = 7.5f;
    ImVec2 knobC(enabled ? (sw1.x - 11.0f) : (sw0.x + 11.0f), sw0.y + swH * 0.5f);
    dl->AddCircleFilled(knobC, knobR, enabled ? COL_OK_TEXT : IM_COL32(115, 110, 102, 255), 16);

    ImGui::PushFont(g_Fonts.small);
    const char* st = enabled ? "ON" : "OFF";
    ImVec2 stSz = ImGui::CalcTextSize(st);
    float tx = enabled ? (sw0.x + 7.0f) : (sw1.x - stSz.x - 6.0f);
    dl->AddText(ImVec2(tx, sw0.y + (swH - stSz.y) * 0.5f), enabled ? COL_OK_TEXT : COL_TEXT_MUTED, st);
    ImGui::PopFont();

    return clicked;
}

bool DockerButton(const char* label, ImVec2 size, BtnTone tone, bool active) {
    ImVec2 pos = ImGui::GetCursorScreenPos();
    if (size.x <= 0.0f) size.x = ImGui::GetContentRegionAvail().x;
    if (size.y <= 0.0f) size.y = 32.0f;
    ImGui::InvisibleButton(label, size);
    bool hovered = ImGui::IsItemHovered();
    bool pressed = ImGui::IsItemActive();
    bool clicked = ImGui::IsItemClicked();

    ImDrawList* dl = ImGui::GetWindowDrawList();
    ImVec2 p1(pos.x + size.x, pos.y + size.y);

    ImU32 bg = COL_BTN_BG;
    ImU32 brd = COL_BORDER_STRONG;
    ImU32 txt = COL_BTN_TEXT;

    if (active || tone == BtnTone::Primary) {
        bg  = pressed ? IM_COL32(126, 76, 32, 255) : (hovered ? IM_COL32(178, 111, 50, 255) : COL_TAB_ACTIVE_BG);
        brd = COL_ACCENT_STRONG;
        txt = COL_TEXT_STRONG;
    } else if (tone == BtnTone::Success) {
        bg  = hovered ? IM_COL32(38, 86, 61, 255) : IM_COL32(26, 56, 41, 245);
        brd = hovered ? IM_COL32(99, 181, 127, 255) : COL_OK;
        txt = COL_OK_TEXT;
    } else if (tone == BtnTone::Warning) {
        bg  = hovered ? IM_COL32(78, 54, 24, 255) : IM_COL32(47, 37, 22, 245);
        brd = hovered ? COL_GOLD : COL_WARNING;
        txt = IM_COL32(255, 217, 168, 255);
    } else if (tone == BtnTone::Danger) {
        bg  = hovered ? IM_COL32(74, 29, 29, 255) : IM_COL32(42, 21, 21, 245);
        brd = hovered ? COL_DANGER : COL_DANGER_BORDER;
        txt = COL_DANGER_TEXT;
    } else {
        bg  = pressed ? COL_CARD_ACTIVE : (hovered ? IM_COL32(47, 39, 31, 255) : COL_BTN_BG);
        brd = hovered ? COL_GOLD : COL_BORDER_STRONG;
        txt = hovered ? COL_TEXT_STRONG : COL_BTN_TEXT;
    }

    dl->AddRectFilled(pos, p1, bg, 6.0f);
    dl->AddRect(pos, p1, brd, 6.0f, 0, 1.0f);

    // Strip ImGui ##id suffix for display text
    const char* endDisp = strstr(label, "##");
    ImGui::PushFont(g_Fonts.bold);
    ImVec2 tsz = endDisp ? ImGui::CalcTextSize(label, endDisp) : ImGui::CalcTextSize(label);
    dl->AddText(ImVec2(pos.x + (size.x - tsz.x) * 0.5f, pos.y + (size.y - tsz.y) * 0.5f), txt, label, endDisp);
    ImGui::PopFont();
    return clicked;
}

bool DuneGoldButton(const char* label, ImVec2 size) {
    return DockerButton(label, size, BtnTone::Primary, true);
}

bool DuneSecondaryButton(const char* label, ImVec2 size, bool danger, bool active) {
    return DockerButton(label, size, danger ? BtnTone::Danger : BtnTone::Default, active);
}

bool DuneDiamondSliderFloat(const char* id, const char* label, float* v, float vMin, float vMax, const char* valText) {
    ImDrawList* dl = ImGui::GetWindowDrawList();
    ImVec2 cur = ImGui::GetCursorScreenPos();
    float w = ImGui::GetContentRegionAvail().x;

    ImGui::PushFont(g_Fonts.small);
    dl->AddText(cur, COL_TEXT_SUBTLE, label);
    ImGui::PopFont();

    ImGui::PushFont(g_Fonts.mono);
    ImVec2 vsz = ImGui::CalcTextSize(valText);
    dl->AddText(ImVec2(cur.x + w - vsz.x, cur.y), COL_TITLE, valText);
    ImGui::PopFont();

    ImVec2 trackPos(cur.x, cur.y + 18.0f);
    ImGui::SetCursorScreenPos(trackPos);
    ImGui::InvisibleButton(id, ImVec2(w, 20.0f));

    bool changed = false;
    if (ImGui::IsItemActive()) {
        float t = (ImGui::GetIO().MousePos.x - trackPos.x) / std::max(1.0f, w);
        t = std::clamp(t, 0.0f, 1.0f);
        float nv = vMin + t * (vMax - vMin);
        if (fabsf(nv - *v) > 0.0001f) {
            *v = nv;
            changed = true;
            // An InvisibleButton is never "edited" by ImGui itself, so callers'
            // IsItemDeactivatedAfterEdit() never fired and no slider sent its
            // value. Mark the edit so release-to-apply works.
            ImGui::MarkItemEdited(ImGui::GetItemID());
        }
    }

    float t = std::clamp((*v - vMin) / std::max(0.0001f, vMax - vMin), 0.0f, 1.0f);
    float midY = trackPos.y + 10.0f;
    dl->AddRectFilled(ImVec2(trackPos.x, midY - 3.0f), ImVec2(trackPos.x + w, midY + 3.0f), IM_COL32(32, 35, 39, 255), 3.0f);
    dl->AddRectFilled(ImVec2(trackPos.x, midY - 3.0f), ImVec2(trackPos.x + w * t, midY + 3.0f), COL_GOLD, 3.0f);
    dl->AddCircleFilled(ImVec2(trackPos.x + w * t, midY), 6.5f, COL_TITLE, 16);
    dl->AddCircle(ImVec2(trackPos.x + w * t, midY), 6.5f, IM_COL32(25, 20, 14, 255), 16, 1.3f);

    ImGui::SetCursorScreenPos(ImVec2(cur.x, cur.y + 42.0f));
    return changed;
}

bool DuneDiamondSliderInt(const char* id, const char* label, int* v, int vMin, int vMax, const char* valText) {
    float fv = (float)(*v);
    bool changed = DuneDiamondSliderFloat(id, label, &fv, (float)vMin, (float)vMax, valText);
    int nv = (int)std::lround(fv);
    if (nv != *v) {
        *v = nv;
        return true;
    }
    return changed;
}

} // namespace DuneTheme
