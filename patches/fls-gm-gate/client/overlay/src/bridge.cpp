#include "bridge.h"
#include "gm_catalog.h"

#include <windows.h>
#include <fstream>
#include <sstream>
#include <cstdio>
#include <ctime>
#include <algorithm>

OverlayBridge g_Bridge;

static std::string TrimStr(const std::string& s) {
    size_t a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return "";
    size_t b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

static std::vector<std::string> SplitTab(const std::string& line) {
    std::vector<std::string> parts;
    size_t start = 0;
    while (true) {
        size_t pos = line.find('\t', start);
        if (pos == std::string::npos) {
            parts.push_back(TrimStr(line.substr(start)));
            break;
        }
        parts.push_back(TrimStr(line.substr(start, pos - start)));
        start = pos + 1;
    }
    return parts;
}

std::string OverlayBridge::CurrentTimeStr() {
    SYSTEMTIME st;
    GetLocalTime(&st);
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%02u:%02u:%02u", st.wHour, st.wMinute, st.wSecond);
    return std::string(buf);
}

void OverlayBridge::EnsureBridgeDir() {
    char tempPath[MAX_PATH] = {};
    DWORD len = GetTempPathA(MAX_PATH, tempPath);
    if (len == 0 || len >= MAX_PATH) {
        m_bridgeDir = "C:\\Windows\\Temp\\DuneImperialGM";
    } else {
        m_bridgeDir = std::string(tempPath) + "DuneImperialGM";
    }
    CreateDirectoryA(m_bridgeDir.c_str(), nullptr);
    m_statePath       = m_bridgeDir + "\\state.ini";
    m_cmdOutPath      = m_bridgeDir + "\\cmd_in.txt";
    m_cmdTmpPath      = m_bridgeDir + "\\cmd_in.tmp";
    m_luaLogPath      = m_bridgeDir + "\\lua_events.txt";
    m_itemsTsvPath    = m_bridgeDir + "\\catalog_items.tsv";
    m_setsTsvPath     = m_bridgeDir + "\\catalog_sets.tsv";
    m_vehiclesTsvPath = m_bridgeDir + "\\catalog_vehicles.tsv";
}

void OverlayBridge::SeedFallbackCatalogsLocked() {
    if (m_items.empty()) {
        for (const auto& it : GetItemCatalog()) {
            DynamicItem d;
            d.id = it.id;
            d.name = it.name;
            d.category = it.category;
            d.tier = 5;
            d.rarity = it.rarity;
            m_items.push_back(std::move(d));
        }
    }
    if (m_sets.empty()) {
        m_sets = {
            { "Tier1", "Tier 1 (Copper) Basic Set",      1 },
            { "Tier2", "Tier 2 (Iron) Basic Set",        2 },
            { "Tier3", "Tier 3 (Steel) Basic Set",       3 },
            { "Tier4", "Tier 4 (Aluminum) Basic Set",    4 },
            { "Tier5", "Tier 5 (Duraluminum) Basic Set", 5 },
            { "Tier6", "Tier 6 (Plastanium) Basic Set",  6 },
        };
    }
    if (m_vehicles.empty()) {
        m_vehicles = {
            { "Sandbike",            "Default", "Sandbike (Default)" },
            { "Buggy",               "Default", "Buggy (Default)" },
            { "LightOrnithopter",    "Default", "Light Ornithopter (Default)" },
            { "MediumOrnithopter",   "Default", "Medium Ornithopter (Default)" },
            { "Carrier",             "Default", "Carrier Ornithopter (Default)" },
            { "Sandcrawler",         "Default", "Sandcrawler (Default)" },
        };
    }
}

void OverlayBridge::Init(bool previewMode) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_previewMode = previewMode;
    EnsureBridgeDir();
    SeedFallbackCatalogsLocked();
    m_catalogVersion = 1;

    m_logs.clear();
    if (previewMode) {
        m_state.authorized = true;
        m_state.overlayVisible = true;
        m_state.hasPos = true;
        // Fictional sample identity for the standalone preview / screenshots.
        m_state.flsId = "A1B2C3D4E5F60718";
        m_state.playerName = "Aster Vale";
        m_state.serverAddr = "203.0.113.10";
        m_state.privilegeLabel = "ADMIN";
        m_logs.push_back({CurrentTimeStr(), "FLS-GM-Gate", "Preview Mode active • DirectComposition Per-Pixel Alpha", 1});
        m_logs.push_back({CurrentTimeStr(), "AUTH", "Verified FLS=A1B2C3D4E5F60718 (Aster Vale) -> ADMIN (preview)", 1});
    } else {
        m_state.authorized = false;
        m_state.overlayVisible = false;
        m_state.privilegeLabel = "ADMIN";
        m_logs.push_back({CurrentTimeStr(), "OVERLAY", "DuneImperialOverlay.dll attached • Waiting for F8 FLS verification", 2});
    }
}

void OverlayBridge::Tick() {
    unsigned long long now = GetTickCount64();
    if (!m_previewMode && (now - m_lastStateTick) >= 40) {
        m_lastStateTick = now;
        ReadStateIni();
    }
    if (!m_previewMode && (now - m_lastFlushTick) >= 25) {
        m_lastFlushTick = now;
        FlushPendingCommands();
    }
}

void OverlayBridge::LoadCatalogFiles() {
    std::vector<DynamicItem> loadedItems;
    {
        std::ifstream ifs(m_itemsTsvPath, std::ios::in | std::ios::binary);
        if (ifs.is_open()) {
            std::string line;
            while (std::getline(ifs, line)) {
                line = TrimStr(line);
                if (line.empty()) continue;
                auto cols = SplitTab(line);
                if (cols.empty() || cols[0].empty()) continue;
                DynamicItem it;
                it.id = cols[0];
                it.name = (cols.size() > 1 && !cols[1].empty()) ? cols[1] : cols[0];
                it.category = (cols.size() > 2 && !cols[2].empty()) ? cols[2] : "Resources";
                if (cols.size() > 3) { try { it.tier = std::stoi(cols[3]); } catch (...) { it.tier = 0; } }
                if (cols.size() > 4) { try { it.rarity = std::stoi(cols[4]); } catch (...) { it.rarity = 0; } }
                loadedItems.push_back(std::move(it));
            }
        }
    }

    std::vector<DynamicSet> loadedSets;
    {
        std::ifstream ifs(m_setsTsvPath, std::ios::in | std::ios::binary);
        if (ifs.is_open()) {
            std::string line;
            while (std::getline(ifs, line)) {
                line = TrimStr(line);
                if (line.empty()) continue;
                auto cols = SplitTab(line);
                if (cols.empty() || cols[0].empty()) continue;
                DynamicSet ds;
                ds.id = cols[0];
                ds.label = (cols.size() > 1 && !cols[1].empty()) ? cols[1] : cols[0];
                if (cols.size() > 2) { try { ds.tier = std::stoi(cols[2]); } catch (...) { ds.tier = 0; } }
                loadedSets.push_back(std::move(ds));
            }
        }
    }

    std::vector<DynamicVehicle> loadedVehicles;
    {
        std::ifstream ifs(m_vehiclesTsvPath, std::ios::in | std::ios::binary);
        if (ifs.is_open()) {
            std::string line;
            while (std::getline(ifs, line)) {
                line = TrimStr(line);
                if (line.empty()) continue;
                auto cols = SplitTab(line);
                if (cols.empty() || cols[0].empty()) continue;
                DynamicVehicle dv;
                dv.vehicleRow = cols[0];
                dv.templateName = (cols.size() > 1 && !cols[1].empty()) ? cols[1] : "Default";
                dv.label = (cols.size() > 2 && !cols[2].empty()) ? cols[2] : (dv.vehicleRow + " (" + dv.templateName + ")");
                loadedVehicles.push_back(std::move(dv));
            }
        }
    }

    // One value per line, written by main.lua from the classic admin panel.
    auto loadList = [this](const char* file) {
        std::vector<std::string> out;
        std::ifstream ifs(m_bridgeDir + "\\" + file, std::ios::in | std::ios::binary);
        std::string line;
        while (ifs.is_open() && std::getline(ifs, line)) {
            line = TrimStr(line);
            if (!line.empty()) out.push_back(line);
        }
        return out;
    };
    std::vector<std::string> loadedAi = loadList("catalog_ai.tsv");
    std::vector<std::string> loadedActors = loadList("catalog_actors.tsv");
    std::vector<std::string> loadedTemplates = loadList("catalog_actor_templates.tsv");
    std::vector<std::string> loadedBuildings = loadList("catalog_buildings.tsv");

    std::lock_guard<std::mutex> lock(m_mutex);
    bool changed = false;
    if (!loadedAi.empty()) { m_aiPresets = std::move(loadedAi); changed = true; }
    if (!loadedActors.empty()) { m_actorClasses = std::move(loadedActors); changed = true; }
    if (!loadedTemplates.empty()) { m_actorTemplates = std::move(loadedTemplates); changed = true; }
    if (!loadedBuildings.empty()) { m_buildingBlueprints = std::move(loadedBuildings); changed = true; }
    if (!loadedItems.empty()) {
        m_items = std::move(loadedItems);
        changed = true;
    }
    if (!loadedSets.empty()) {
        m_sets = std::move(loadedSets);
        changed = true;
    }
    if (!loadedVehicles.empty()) {
        m_vehicles = std::move(loadedVehicles);
        changed = true;
    }
    if (changed) {
        m_catalogVersion++;
        char msg[160];
        std::snprintf(msg, sizeof(msg), "Live game catalog synced: %zu items, %zu tier sets, %zu vehicles",
                      m_items.size(), m_sets.size(), m_vehicles.size());
        m_logs.push_back({CurrentTimeStr(), "CATALOG", msg, 1});
    }
}

void OverlayBridge::ReadStateIni() {
    std::ifstream ifs(m_statePath, std::ios::in | std::ios::binary);
    if (!ifs.is_open()) return;

    std::unordered_map<std::string, std::string> kv;
    std::string line;
    while (std::getline(ifs, line)) {
        line = TrimStr(line);
        if (line.empty() || line[0] == '#' || line[0] == ';') continue;
        size_t eq = line.find('=');
        if (eq == std::string::npos) continue;
        std::string k = TrimStr(line.substr(0, eq));
        std::string v = TrimStr(line.substr(eq + 1));
        kv[k] = v;
    }
    ifs.close();

    bool needCatalogReload = false;
    {
        std::lock_guard<std::mutex> lock(m_mutex);

        bool prevAuth = m_state.authorized;
        if (kv.count("authorized")) m_state.authorized = (kv["authorized"] == "1" || kv["authorized"] == "true");
        if (kv.count("fls_id") && !kv["fls_id"].empty()) m_state.flsId = kv["fls_id"];
        if (kv.count("player_name") && !kv["player_name"].empty()) m_state.playerName = kv["player_name"];
        if (kv.count("server_addr") && !kv["server_addr"].empty()) m_state.serverAddr = kv["server_addr"];
        if (kv.count("cheat_mgr") && !kv["cheat_mgr"].empty()) m_state.cheatMgr = kv["cheat_mgr"];
        if (kv.count("priv_label") && !kv["priv_label"].empty()) {
            std::string pl = kv["priv_label"];
            // Strip any legacy " 0xFF"
            size_t pos = pl.find("0xFF");
            if (pos != std::string::npos) pl = TrimStr(pl.substr(0, pos));
            m_state.privilegeLabel = pl.empty() ? "ADMIN" : pl;
        }

        if (kv.count("pos_x") && kv.count("pos_y") && kv.count("pos_z")) {
            try {
                m_state.posX = std::stof(kv["pos_x"]);
                m_state.posY = std::stof(kv["pos_y"]);
                m_state.posZ = std::stof(kv["pos_z"]);
                m_state.hasPos = true;
            } catch (...) {}
        }

        if (kv.count("visible_seq")) {
            try {
                int seq = std::stoi(kv["visible_seq"]);
                if (seq != m_lastSeenVisSeq) {
                    m_lastSeenVisSeq = seq;
                    m_state.visibleSeq = seq;
                    if (kv.count("visible")) {
                        bool wantVis = (kv["visible"] == "1" || kv["visible"] == "true");
                        m_state.overlayVisible = m_state.authorized && wantVis;
                    }
                }
            } catch (...) {}
        }

        if (kv.count("catalog_seq")) {
            try {
                int cseq = std::stoi(kv["catalog_seq"]);
                if (cseq > 0 && cseq != m_lastSeenCatSeq) {
                    m_lastSeenCatSeq = cseq;
                    m_state.catalogSeq = cseq;
                    needCatalogReload = true;
                }
            } catch (...) {}
        }

        if (kv.count("restore_capture_seq")) {
            try {
                int rseq = std::stoi(kv["restore_capture_seq"]);
                if (m_lastSeenRestoreSeq == -1) {
                    m_lastSeenRestoreSeq = rseq;
                } else if (rseq > m_lastSeenRestoreSeq) {
                    m_lastSeenRestoreSeq = rseq;
                    m_restoreCapturePending = true;
                }
            } catch (...) {}
        }

        if (!m_state.authorized) {
            m_state.overlayVisible = false;
        }

        if (!prevAuth && m_state.authorized) {
            m_logs.push_back({CurrentTimeStr(), "AUTH",
                "Server verified FLS=" + m_state.flsId + " (" + m_state.playerName + ") -> " + m_state.privilegeLabel, 1});
        }

        for (const auto& pair : kv) {
            if (pair.first.rfind("flag_", 0) == 0 && pair.first.size() > 5) {
                std::string flagId = pair.first.substr(5);
                m_state.flags[flagId] = (pair.second == "1" || pair.second == "true");
            }
        }

        DWORD attrs = GetFileAttributesA(m_luaLogPath.c_str());
        if (attrs != INVALID_FILE_ATTRIBUTES) {
            std::ifstream lfs(m_luaLogPath, std::ios::in);
            if (lfs.is_open()) {
                std::string ev;
                while (std::getline(lfs, ev)) {
                    ev = TrimStr(ev);
                    if (!ev.empty()) {
                        m_logs.push_back({CurrentTimeStr(), "LUA", ev, 2});
                    }
                }
                lfs.close();
                DeleteFileA(m_luaLogPath.c_str());
                if (m_logs.size() > 200) {
                    m_logs.erase(m_logs.begin(), m_logs.begin() + (m_logs.size() - 200));
                }
            }
        }
    }

    if (needCatalogReload) {
        LoadCatalogFiles();
    }
}

void OverlayBridge::FlushPendingCommands() {
    std::vector<std::string> batch;
    {
        std::lock_guard<std::mutex> lock(m_mutex);
        if (m_pendingOut.empty()) return;
        if (GetFileAttributesA(m_cmdOutPath.c_str()) != INVALID_FILE_ATTRIBUTES) {
            return;
        }
        while (!m_pendingOut.empty()) {
            batch.push_back(std::move(m_pendingOut.front()));
            m_pendingOut.pop_front();
        }
    }

    std::ofstream ofs(m_cmdTmpPath, std::ios::out | std::ios::binary | std::ios::trunc);
    if (!ofs.is_open()) {
        std::lock_guard<std::mutex> lock(m_mutex);
        for (auto it = batch.rbegin(); it != batch.rend(); ++it) {
            m_pendingOut.push_front(std::move(*it));
        }
        return;
    }
    for (const auto& cmd : batch) {
        ofs << cmd << "\n";
    }
    ofs.flush();
    ofs.close();
    MoveFileExA(m_cmdTmpPath.c_str(), m_cmdOutPath.c_str(), MOVEFILE_REPLACE_EXISTING);
}

void OverlayBridge::SendCommand(const std::string& cmd, const std::string& uiTag) {
    std::string trimmed = TrimStr(cmd);
    if (trimmed.empty()) return;
    std::lock_guard<std::mutex> lock(m_mutex);
    if (!m_previewMode) {
        m_pendingOut.push_back("CMD:" + trimmed);
    }
    m_logs.push_back({CurrentTimeStr(), uiTag, trimmed + " -> sent", 0});
    if (m_logs.size() > 200) {
        m_logs.erase(m_logs.begin());
    }
}

void OverlayBridge::SendControl(const std::string& directive) {
    std::lock_guard<std::mutex> lock(m_mutex);
    if (!m_previewMode) {
        m_pendingOut.push_back(directive);
    }
    m_logs.push_back({CurrentTimeStr(), "CTRL", directive, 2});
    if (m_logs.size() > 200) {
        m_logs.erase(m_logs.begin());
    }
}

bool OverlayBridge::GetFlag(const std::string& id) const {
    std::lock_guard<std::mutex> lock(m_mutex);
    auto it = m_state.flags.find(id);
    return (it != m_state.flags.end()) ? it->second : false;
}

void OverlayBridge::SetFlagLocal(const std::string& id, bool enabled) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_state.flags[id] = enabled;
}

BridgeState OverlayBridge::GetStateSnapshot() const {
    std::lock_guard<std::mutex> lock(m_mutex);
    return m_state;
}

bool OverlayBridge::IsAuthorized() const {
    std::lock_guard<std::mutex> lock(m_mutex);
    return m_state.authorized;
}

bool OverlayBridge::IsVisible() const {
    std::lock_guard<std::mutex> lock(m_mutex);
    return m_state.authorized && m_state.overlayVisible;
}

void OverlayBridge::SetVisibleLocal(bool visible, bool notifyLua) {
    std::lock_guard<std::mutex> lock(m_mutex);
    if (!m_state.authorized) visible = false;
    m_state.overlayVisible = visible;
    if (notifyLua && !m_previewMode) {
        m_pendingOut.push_back(visible ? "@SHOW_OVERLAY" : "@HIDE_OVERLAY");
    }
}

bool OverlayBridge::ConsumeRestoreCaptureRequest() {
    std::lock_guard<std::mutex> lock(m_mutex);
    if (m_restoreCapturePending) {
        m_restoreCapturePending = false;
        return true;
    }
    return false;
}

int OverlayBridge::GetCatalogVersion() const {
    std::lock_guard<std::mutex> lock(m_mutex);
    return m_catalogVersion;
}

std::vector<DynamicItem> OverlayBridge::GetItemsSnapshot() const {
    std::lock_guard<std::mutex> lock(m_mutex);
    return m_items;
}

std::vector<DynamicSet> OverlayBridge::GetSetsSnapshot() const {
    std::lock_guard<std::mutex> lock(m_mutex);
    return m_sets;
}

std::vector<DynamicVehicle> OverlayBridge::GetVehiclesSnapshot() const {
    std::lock_guard<std::mutex> lock(m_mutex);
    return m_vehicles;
}

std::vector<std::string> OverlayBridge::GetSpawnListSnapshot(const std::string& kind) const {
    std::lock_guard<std::mutex> lock(m_mutex);
    if (kind == "ai") return m_aiPresets;
    if (kind == "actors") return m_actorClasses;
    if (kind == "templates") return m_actorTemplates;
    if (kind == "buildings") return m_buildingBlueprints;
    return {};
}

void OverlayBridge::AddLog(const std::string& tag, const std::string& msg, int kind) {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_logs.push_back({CurrentTimeStr(), tag, msg, kind});
    if (m_logs.size() > 200) {
        m_logs.erase(m_logs.begin());
    }
}

std::vector<LogEntry> OverlayBridge::GetLogsSnapshot() const {
    std::lock_guard<std::mutex> lock(m_mutex);
    return m_logs;
}
