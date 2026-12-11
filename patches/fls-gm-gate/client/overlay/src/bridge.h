#pragma once

#include <string>
#include <vector>
#include <deque>
#include <unordered_map>
#include <mutex>
#include <atomic>

struct LogEntry {
    std::string timestamp;
    std::string tag;
    std::string message;
    int kind; // 0 = rpc, 1 = auth, 2 = info, 3 = warn
};

struct DynamicItem {
    std::string id;
    std::string name;
    std::string category;
    int tier = 0;   // 0=Salvage/Misc, 1=Copper .. 6=Plastanium
    int rarity = 0; // 0=normal, 1=unique, 2=imperial, 3=water
};

struct DynamicSet {
    std::string id;
    std::string label;
    int tier = 0; // 1..6 if matched, 0 otherwise
};

struct DynamicVehicle {
    std::string vehicleRow;
    std::string templateName;
    std::string label;
};

struct BridgeState {
    bool authorized = false;
    bool overlayVisible = false;
    int visibleSeq = 0;
    int catalogSeq = 0;

    std::string flsId = "----------------";   // filled in by main.lua (fls_id)
    std::string playerName = "Player";        // filled in by main.lua (player_name)
    std::string serverAddr = "this server";  // filled in by main.lua (server_addr)
    std::string cheatMgr = "UDuneCheatManager";
    std::string privilegeLabel = "ADMIN";

    float posX = -62220.0f;
    float posY = 304371.0f;
    float posZ = 1687.0f;
    bool hasPos = false;

    std::unordered_map<std::string, bool> flags;
};

class OverlayBridge {
public:
    void Init(bool previewMode = false);
    void Tick(); // Called periodically (~30-50ms) from render/background thread

    // Queue a ServerExecRPC command to be executed by main.lua
    void SendCommand(const std::string& cmd, const std::string& uiTag = "ServerExecRPC");
    // Queue a control directive (@HIDE_OVERLAY, @OPEN_CLASSIC, @REQ_POS, @REFRESH_CATALOG)
    void SendControl(const std::string& directive);

    // Local flag helpers (immediately reflected in UI and HUD chips)
    bool GetFlag(const std::string& id) const;
    void SetFlagLocal(const std::string& id, bool enabled);

    // State accessors (thread-safe copies)
    BridgeState GetStateSnapshot() const;
    bool IsAuthorized() const;
    bool IsVisible() const;
    void SetVisibleLocal(bool visible, bool notifyLua);
    bool ConsumeRestoreCaptureRequest();

    // Live game catalog accessors (thread-safe)
    int GetCatalogVersion() const;
    std::vector<DynamicItem> GetItemsSnapshot() const;
    std::vector<DynamicSet> GetSetsSnapshot() const;
    std::vector<DynamicVehicle> GetVehiclesSnapshot() const;
    // Spawn lists exported from the classic admin panel ("ai", "actors", "templates").
    std::vector<std::string> GetSpawnListSnapshot(const std::string& kind) const;

    // Command log
    void AddLog(const std::string& tag, const std::string& msg, int kind = 0);
    void ClearLogs() { std::lock_guard<std::mutex> lock(m_mutex); m_logs.clear(); }
    std::vector<LogEntry> GetLogsSnapshot() const;

    std::string GetBridgeDir() const { return m_bridgeDir; }

private:
    void EnsureBridgeDir();
    void ReadStateIni();
    void LoadCatalogFiles();
    void SeedFallbackCatalogsLocked();
    void FlushPendingCommands();
    static std::string CurrentTimeStr();

    mutable std::mutex m_mutex;
    BridgeState m_state;
    std::deque<std::string> m_pendingOut;
    std::vector<LogEntry> m_logs;

    std::vector<DynamicItem> m_items;
    std::vector<DynamicSet> m_sets;
    std::vector<DynamicVehicle> m_vehicles;
    std::vector<std::string> m_aiPresets;
    std::vector<std::string> m_actorClasses;
    std::vector<std::string> m_actorTemplates;
    std::vector<std::string> m_buildingBlueprints;
    int m_catalogVersion = 0;

    std::string m_bridgeDir;
    std::string m_statePath;
    std::string m_cmdOutPath;
    std::string m_cmdTmpPath;
    std::string m_luaLogPath;
    std::string m_itemsTsvPath;
    std::string m_setsTsvPath;
    std::string m_vehiclesTsvPath;

    unsigned long long m_lastStateTick = 0;
    unsigned long long m_lastFlushTick = 0;
    int m_lastSeenVisSeq = -1;
    int m_lastSeenCatSeq = -1;
    int m_lastSeenRestoreSeq = -1;
    bool m_restoreCapturePending = false;
    bool m_previewMode = false;
};

extern OverlayBridge g_Bridge;
