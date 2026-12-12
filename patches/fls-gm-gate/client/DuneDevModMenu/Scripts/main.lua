-- DuneDevModMenu/Scripts/main.lua
-- Exklusives Mod-Test- & Imperial GM Overlay für Dune: Awakening (FLS-gesichert)
-- Zugriff: ausschließlich FLS-IDs auf der Server-Whitelist (fls-gm-whitelist.txt)
-- Hotkeys:
--   F8       : FLS prüfen & Imperial GM Overlay öffnen / schließen
--   Shift+F8 : Klassisches Funcom W_AdminPanel öffnen / schließen (Fallback)
--   F9       : Schnell-Toggle Fly / Walk
--   F10      : Aktuelle Position im Log & Overlay ausgeben (PrintPos)

-- Erlaubte FLS-IDs für den optionalen Client-Pre-Check (Großbuchstaben).
-- Mehrere Spieler einfach als weitere Zeilen ergänzen.
-- Bleibt die Liste leer ({}), entscheidet ausschließlich die autoritative Server-Whitelist (fls-gm-whitelist.txt).
-- Distributed packages leave this empty: the server whitelist is the only authority.
local ALLOWED_FLS_IDS = {
    -- ["HIER_WEITERE_16_STELLIGE_FLS_ID"] = true, -- weiterer Tester / Admin
}

local ADMIN_PANEL_WIDGET_PATH = "/Game/Dune/GUI/Widgets/Menus/Gameplay/AdminPanel/W_AdminPanel.W_AdminPanel_C"
-- Shown in the overlay header; replaced by the host of gm-relay.ini's url= (the
-- console the client package was downloaded from) when that file is present.
local DEFAULT_SERVER_ADDR = "this server"

local AdminWidgetInstance = nil
local IsClassicMenuOpen = false
local IsOverlayOpen = false
local IsServerAuthorized = false
local OverlayDllLoaded = false
local CatalogsExported = false
local VisibleSeq = 0
local CatalogSeq = 0
local RestoreCaptureSeq = 0
local LastOverlayCloseTime = 0
local LastF8Time = 0

local DetectedFlsId = ""
local DetectedPlayerName = ""
local LastPosX, LastPosY, LastPosZ = -62220.0, 304371.0, 1687.0
local TrackedFlags = {
    fly = false,
}

local function Log(msg)
    print("[DuneDevModMenu] " .. tostring(msg) .. "\n")
end

-- ============================================================================
-- Bridge-Pfade & Laden der nativen Imperial GM Overlay DLL (Dear ImGui)
-- ============================================================================
local function GetTempDir()
    local t = os.getenv("TEMP") or os.getenv("TMP") or "C:\\Windows\\Temp"
    t = t:gsub("[\\/]+$", "")
    return t
end

local BRIDGE_DIR        = GetTempDir() .. "\\DuneImperialGM"
local STATE_PATH        = BRIDGE_DIR .. "\\state.ini"
local STATE_TMP         = BRIDGE_DIR .. "\\state.tmp"
local CMD_IN_PATH       = BRIDGE_DIR .. "\\cmd_in.txt"
local LUA_LOG_PATH      = BRIDGE_DIR .. "\\lua_events.txt"
local ITEMS_TSV_PATH    = BRIDGE_DIR .. "\\catalog_items.tsv"
local SETS_TSV_PATH     = BRIDGE_DIR .. "\\catalog_sets.tsv"
local VEHICLES_TSV_PATH = BRIDGE_DIR .. "\\catalog_vehicles.tsv"
-- Spawn lists read from the classic admin panel's combo boxes (one value per line).
local AI_TSV_PATH              = BRIDGE_DIR .. "\\catalog_ai.tsv"
local ACTORS_TSV_PATH          = BRIDGE_DIR .. "\\catalog_actors.tsv"
local ACTOR_TEMPLATES_TSV_PATH = BRIDGE_DIR .. "\\catalog_actor_templates.tsv"

local function ResolveModRootDir()
    local info = debug.getinfo(1, "S")
    if info and info.source then
        local src = info.source
        if src:sub(1, 1) == "@" then src = src:sub(2) end
        src = src:gsub("/", "\\")
        local modDir = src:match("^(.*)\\Scripts\\[^\\]+$")
        if modDir and modDir ~= "" then
            return modDir
        end
    end
    return "ue4ss\\Mods\\DuneDevModMenu"
end

local function BootstrapImperialOverlayDll()
    local modDir = ResolveModRootDir()
    local candidates = {
        modDir .. "\\DuneImperialOverlay.dll",
        "ue4ss\\Mods\\DuneDevModMenu\\DuneImperialOverlay.dll",
    }

    for _, dllPath in ipairs(candidates) do
        local f = io.open(dllPath, "rb")
        if f then
            f:close()
            if package and package.loadlib then
                local ok, fn, err = pcall(package.loadlib, dllPath, "DuneOverlay_Bootstrap")
                if ok and type(fn) == "function" then
                    local okCall, callErr = pcall(fn)
                    if okCall then
                        OverlayDllLoaded = true
                        Log("Imperial GM Overlay DLL erfolgreich geladen: " .. dllPath)
                        return true
                    else
                        Log("WARNUNG: DuneOverlay_Bootstrap Aufruf fehlgeschlagen: " .. tostring(callErr))
                    end
                else
                    Log("WARNUNG: package.loadlib fehlgeschlagen (" .. dllPath .. "): " .. tostring(err or fn))
                end
            else
                Log("WARNUNG: package.loadlib nicht verfügbar — nutze Fallback W_AdminPanel.")
            end
            break
        end
    end

    Log("Hinweis: DuneImperialOverlay.dll nicht geladen -> klassisches W_AdminPanel bleibt als Fallback aktiv.")
    return false
end

local function AtomicWriteFile(destPath, content)
    local tmpPath = destPath .. ".tmp"
    local f = io.open(tmpPath, "wb")
    if not f then
        f = io.open(destPath, "wb")
        if not f then return false end
        f:write(content)
        f:close()
        return true
    end
    f:write(content)
    f:close()
    os.remove(destPath)
    os.rename(tmpPath, destPath)
    return true
end

local function AppendOverlayLog(msg)
    if not OverlayDllLoaded then return end
    pcall(function()
        local f = io.open(LUA_LOG_PATH, "a")
        if f then
            f:write(tostring(msg) .. "\n")
            f:close()
        end
    end)
end

local function WriteOverlayState()
    if not OverlayDllLoaded then return end
    pcall(function()
        local lines = {
            "authorized=" .. (IsServerAuthorized and "1" or "0"),
            "visible=" .. ((IsServerAuthorized and IsOverlayOpen) and "1" or "0"),
            "visible_seq=" .. tostring(VisibleSeq),
            "catalog_seq=" .. tostring(CatalogSeq),
            "restore_capture_seq=" .. tostring(RestoreCaptureSeq),
            "fls_id=" .. tostring(DetectedFlsId),
            "player_name=" .. tostring(DetectedPlayerName),
            "server_addr=" .. tostring(DEFAULT_SERVER_ADDR),
            "cheat_mgr=UDuneCheatManager",
            "priv_label=ADMIN",
            string.format("pos_x=%.1f", LastPosX),
            string.format("pos_y=%.1f", LastPosY),
            string.format("pos_z=%.1f", LastPosZ),
        }
        for k, v in pairs(TrackedFlags) do
            table.insert(lines, "flag_" .. k .. "=" .. (v and "1" or "0"))
        end
        AtomicWriteFile(STATE_PATH, table.concat(lines, "\n") .. "\n")
    end)
end

-- ============================================================================
-- Unreal Engine Hilfsfunktionen & Autorisierung
-- ============================================================================
local function SafeToString(val)
    if val == nil then return nil end
    local t = type(val)
    if t == "string" then
        return val
    end
    if t == "number" then
        return tostring(val)
    end
    if t == "userdata" then
        local ok, str = pcall(function()
            if val.ToString then
                return val:ToString()
            end
            return nil
        end)
        if ok and type(str) == "string" and str ~= "" then
            return str
        end
    end
    return nil
end

local function SanitizeTsv(s)
    if not s then return "" end
    s = tostring(s):gsub("[\t\r\n]", " "):gsub("^%s+", ""):gsub("%s+$", "")
    return s
end

local function PrettyNameFromId(id)
    local s = tostring(id or "")
    s = s:gsub("_", " ")
    return s
end

local function GetLocalPlayerController()
    local controllers = FindAllOf("DunePlayerControllerBase")
    if not controllers then return nil end
    for _, pc in ipairs(controllers) do
        if pc:IsValid() and pc:IsLocalController() then
            return pc
        end
    end
    return nil
end

local function UpdateLivePosition(pc)
    if not pc or not pc:IsValid() then return end
    pcall(function()
        local pawn = pc.Pawn
        if pawn and pawn:IsValid() and pawn.K2_GetActorLocation then
            local loc = pawn:K2_GetActorLocation()
            if loc and loc.X ~= nil and loc.Y ~= nil and loc.Z ~= nil then
                LastPosX = tonumber(loc.X) or LastPosX
                LastPosY = tonumber(loc.Y) or LastPosY
                LastPosZ = tonumber(loc.Z) or LastPosZ
            end
        end
    end)
end

local function GetPrivilegeComponent(pc)
    if not pc or not pc:IsValid() then return nil end
    local privClass = StaticFindObject("/Script/DuneSandbox.PlayerPrivilegeComponent")
    if not privClass or not privClass:IsValid() then return nil end
    local comp = pc:GetComponentByClass(privClass)
    if comp and comp:IsValid() then
        return comp
    end
    return nil
end

local function CheckLocalFlsId(pc)
    local ok, val = pcall(function()
        local fls = SafeToString(pc.FlsId)
        if fls then return fls end
        if pc.PlayerState and pc.PlayerState:IsValid() then
            local pname = SafeToString(pc.PlayerState.PlayerNamePrivate)
            if pname and pname ~= "" then
                DetectedPlayerName = pname
                Log("Lokaler Spielername: " .. pname)
            end
            fls = SafeToString(pc.PlayerState.FlsId)
            if fls then return fls end
        end
        return nil
    end)
    if ok and val and val ~= "" then
        DetectedFlsId = string.upper(val)
        local hasEntries = next(ALLOWED_FLS_IDS) ~= nil
        if hasEntries and not ALLOWED_FLS_IDS[DetectedFlsId] then
            Log("ABGELEHNT (Client-Pre-Check): FLS " .. val .. " nicht in ALLOWED_FLS_IDS")
            return false
        end
        Log("Client-Pre-Check OK: FLS=" .. DetectedFlsId)
    end
    return true
end

local function HasServerPrivileges(privComp)
    if not privComp or not privComp:IsValid() then return false end
    local ok, authPriv = pcall(function()
        return privComp:GetAuthenticatedPrivileges()
    end)
    if ok and tonumber(authPriv) and tonumber(authPriv) > 0 then
        IsServerAuthorized = true
        return true
    end

    local ok2, privVal = pcall(function()
        return privComp.m_Privileges
    end)
    if ok2 and privVal and tonumber(privVal) and tonumber(privVal) > 0 then
        IsServerAuthorized = true
        return true
    end
    return IsServerAuthorized
end

-- ============================================================================
-- Live-Export aller echten Spieldaten (Items, Tier-Sets T1-T6, Fahrzeuge)
-- ============================================================================
local function LoadDataTable(assetPath)
    local dt = StaticFindObject(assetPath)
    if not dt or not dt:IsValid() then
        pcall(function() LoadAsset(assetPath) end)
        dt = StaticFindObject(assetPath)
    end
    if dt and dt:IsValid() then
        return dt
    end
    return nil
end

local function InferTierFromText(s)
    if not s or s == "" then return 0 end
    local low = string.lower(s)
    if low:find("plastanium", 1, true) or low:find("_t6", 1, true) or low:find("tier6", 1, true) or low:find("tier_6", 1, true) or low:find("mk6", 1, true) or low:find("mk_6", 1, true) or low:find("_06", 1, true) then return 6 end
    if low:find("duraluminum", 1, true) or low:find("duraluminium", 1, true) or low:find("_t5", 1, true) or low:find("tier5", 1, true) or low:find("tier_5", 1, true) or low:find("mk5", 1, true) or low:find("mk_5", 1, true) or low:find("_05", 1, true) then return 5 end
    if low:find("aluminum", 1, true) or low:find("aluminium", 1, true) or low:find("_t4", 1, true) or low:find("tier4", 1, true) or low:find("tier_4", 1, true) or low:find("mk4", 1, true) or low:find("mk_4", 1, true) or low:find("_04", 1, true) then return 4 end
    if low:find("steel", 1, true) or low:find("_t3", 1, true) or low:find("tier3", 1, true) or low:find("tier_3", 1, true) or low:find("mk3", 1, true) or low:find("mk_3", 1, true) or low:find("_03", 1, true) then return 3 end
    if low:find("iron", 1, true) or low:find("_t2", 1, true) or low:find("tier2", 1, true) or low:find("tier_2", 1, true) or low:find("mk2", 1, true) or low:find("mk_2", 1, true) or low:find("_02", 1, true) then return 2 end
    if low:find("copper", 1, true) or low:find("_t1", 1, true) or low:find("tier1", 1, true) or low:find("tier_1", 1, true) or low:find("mk1", 1, true) or low:find("mk_1", 1, true) or low:find("_01", 1, true) then return 1 end
    return 0
end

local function MapTierEnumVal(rawVal)
    if rawVal == nil then return nil end
    if type(rawVal) == "number" then
        -- EItemTier: None/Salvage=0..1, Copper=1..2, ..., Plastanium=6..7
        -- Clamp sensibly to 0..6
        local n = math.floor(rawVal)
        if n >= 1 and n <= 6 then return n end
        if n == 7 then return 6 end
        return 0
    end
    local s = SafeToString(rawVal)
    if s then
        local t = InferTierFromText(s)
        if t > 0 then return t end
        if string.lower(s):find("salvage", 1, true) then return 0 end
    end
    return nil
end

local function InferCategoryFromId(id)
    local low = string.lower(id or "")
    if low:find("sword") or low:find("blade") or low:find("knife") or low:find("rifle") or low:find("pistol") or low:find("shotgun") or low:find("lasgun") or low:find("weapon") or low:find("dart") or low:find("ammo") or low:find("grenade") then
        return "Weapons"
    end
    if low:find("stillsuit") or low:find("armor") or low:find("helmet") or low:find("boots") or low:find("gloves") or low:find("chest") or low:find("pants") or low:find("garment") or low:find("clothing") then
        return "Armor"
    end
    if low:find("shield") or low:find("cutter") or low:find("suspensor") or low:find("tool") or low:find("scanner") or low:find("compactor") or low:find("welder") or low:find("probe") or low:find("thumper") or low:find("binocular") or low:find("literjon") or low:find("blood") then
        return "Tools"
    end
    if low:find("ornithopter") or low:find("sandbike") or low:find("buggy") or low:find("chassis") or low:find("thruster") or low:find("wing") or low:find("engine") or low:find("tread") or low:find("vehicle") or low:find("psu") then
        return "Vehicles"
    end
    if low:find("schematic") or low:find("blueprint") or low:find("permit") then
        return "Schematics"
    end
    if low:find("water") or low:find("food") or low:find("medkit") or low:find("heal") or low:find("bandag") or low:find("spice") or low:find("fuel") or low:find("consum") then
        return "Consumables"
    end
    return "Resources"
end

local function ExportGameCatalogs(pc)
    if not OverlayDllLoaded then return end

    local itemsById = {}
    local itemOrder = {}

    local function RegisterItem(id, displayName, category, tier, rarity)
        if not id or id == "" then return end
        local existing = itemsById[id]
        if not existing then
            existing = {
                id = id,
                name = (displayName and displayName ~= "") and displayName or PrettyNameFromId(id),
                category = (category and category ~= "") and category or InferCategoryFromId(id),
                tier = tier or InferTierFromText(id),
                rarity = rarity or (string.lower(id):find("unique", 1, true) and 2 or 0),
            }
            itemsById[id] = existing
            table.insert(itemOrder, id)
        else
            if category and category ~= "" and category ~= "Resources" then
                existing.category = category
            end
            if displayName and displayName ~= "" and existing.name == PrettyNameFromId(id) then
                existing.name = displayName
            end
            if tier and tier > 0 and existing.tier == 0 then
                existing.tier = tier
            end
            if rarity and rarity > existing.rarity then
                existing.rarity = rarity
            end
        end
    end

    local function ScanItemTable(assetPath, forcedCategory)
        local dt = LoadDataTable(assetPath)
        if not dt then return 0 end
        local count = 0
        pcall(function()
            dt:ForEachRow(function(rowName, rowData)
                local id = SafeToString(rowName)
                if not id or id == "" or id == "None" then return end
                local disp = nil
                local tier = nil
                local rarity = nil

                pcall(function()
                    if rowData then
                        local rawName = rowData.m_DisplayName or rowData.m_Name or rowData.DisplayName or rowData.Name or rowData.ItemName
                        local dn = SafeToString(rawName)
                        if dn and dn ~= "" and dn ~= "None" then disp = dn end

                        local rawTier = rowData.m_ItemTier or rowData.ItemTier or rowData.m_Tier or rowData.Tier
                        tier = MapTierEnumVal(rawTier)

                        local isUniq = rowData.m_bIsUnique or rowData.bIsUnique
                        if isUniq == true then rarity = 2 end
                    end
                end)

                if not tier or tier == 0 then
                    tier = InferTierFromText(id)
                    if tier == 0 and disp then tier = InferTierFromText(disp) end
                end

                RegisterItem(id, disp, forcedCategory, tier, rarity)
                count = count + 1
            end)
        end)
        return count
    end

    -- 1. Spezifische Kategorie-Tabellen zuerst (für saubere Kategorie-Zuordnung)
    local catTables = {
        { "/Game/Dune/Systems/Items/DT_ItemTableWeapons.DT_ItemTableWeapons",               "Weapons" },
        { "/Game/Dune/Systems/Items/DT_MeleeWeaponItemTable.DT_MeleeWeaponItemTable",       "Weapons" },
        { "/Game/Dune/Systems/Items/DT_ItemTableWeaponMods.DT_ItemTableWeaponMods",         "Weapons" },
        { "/Game/Dune/Systems/Items/DT_ArmorItemTable.DT_ArmorItemTable",                   "Armor" },
        { "/Game/Dune/Systems/Items/CDT_Items_Wearables.CDT_Items_Wearables",               "Armor" },
        { "/Game/Dune/Systems/Items/DT_ClothingHydrationItemTable.DT_ClothingHydrationItemTable", "Armor" },
        { "/Game/Dune/Systems/Items/DT_ItemTableShields.DT_ItemTableShields",               "Tools" },
        { "/Game/Dune/Systems/Items/DT_ItemTableAbilities.DT_ItemTableAbilities",           "Tools" },
        { "/Game/Dune/Systems/Items/DT_ItemTableFillables.DT_ItemTableFillables",           "Tools" },
        { "/Game/Dune/Systems/Items/DT_ItemTableEdibles.DT_ItemTableEdibles",               "Consumables" },
        { "/Game/Dune/Systems/Items/DT_FuelContainerItemTable.DT_FuelContainerItemTable",   "Consumables" },
        { "/Game/Dune/Systems/Items/DT_ItemTableSchematics.DT_ItemTableSchematics",         "Schematics" },
        { "/Game/Dune/Systems/Items/DT_ItemTableBuildables.DT_ItemTableBuildables",         "Resources" },
        { "/Game/Dune/Systems/Items/DT_ItemTable_Augments.DT_ItemTable_Augments",           "Tools" },
        { "/Game/Dune/Systems/Vehicles/CDT_BaseVehicleModules.CDT_BaseVehicleModules",      "Vehicles" },
        { "/Game/Dune/Systems/Items/CDT_BaseItems.CDT_BaseItems",                           nil },
    }

    local totalScanned = 0
    for _, tbl in ipairs(catTables) do
        totalScanned = totalScanned + ScanItemTable(tbl[1], tbl[2])
    end

    -- 2. Basic Inventory / Tier-Sets (T1 - T6) aus CDT_InventoryItems
    local setsLines = {}
    local setsSeen = {}
    local function AddSetRow(rowId)
        if not rowId or rowId == "" or rowId == "None" or setsSeen[rowId] then return end
        setsSeen[rowId] = true
        local tier = InferTierFromText(rowId)
        table.insert(setsLines, SanitizeTsv(rowId) .. "\t" .. SanitizeTsv(PrettyNameFromId(rowId)) .. "\t" .. tostring(tier))
    end

    local basicInvDt = LoadDataTable("/Game/Dune/Systems/Items/CDT_InventoryItems.CDT_InventoryItems")
    if basicInvDt then
        pcall(function()
            basicInvDt:ForEachRow(function(rowName, _)
                AddSetRow(SafeToString(rowName))
            end)
        end)
    end

    -- 3. Fahrzeuge & Templates aus DT_VehicleTemplates
    local vehicleLines = {}
    local vehSeen = {}
    local function AddVehicleEntry(vehName, tmplName)
        if not vehName or vehName == "" or vehName == "None" then return end
        local t = (tmplName and tmplName ~= "" and tmplName ~= "None") and tmplName or "Default"
        local key = vehName .. "|" .. t
        if vehSeen[key] then return end
        vehSeen[key] = true
        table.insert(vehicleLines, SanitizeTsv(vehName) .. "\t" .. SanitizeTsv(t) .. "\t" .. SanitizeTsv(PrettyNameFromId(vehName) .. " (" .. t .. ")"))
    end

    local vehDt = LoadDataTable("/Game/Dune/Systems/Vehicles/DT_VehicleTemplates.DT_VehicleTemplates")
    if vehDt then
        pcall(function()
            vehDt:ForEachRow(function(rowName, rowData)
                local vName = SafeToString(rowName)
                if not vName or vName == "" or vName == "None" then return end
                local addedAny = false
                pcall(function()
                    if rowData then
                        -- Versuche bekannte Property-Namen für Template-Map / Array auszulesen
                        local candidates = {
                            rowData.Templates,
                            rowData.m_Templates,
                            rowData.VehicleTemplates,
                            rowData.m_VehicleTemplates,
                            rowData.TemplateModules,
                            rowData.m_TemplateModules,
                            rowData.Loadouts,
                            rowData.m_Loadouts,
                        }
                        for _, col in ipairs(candidates) do
                            if col then
                                pcall(function()
                                    col:ForEach(function(k, v)
                                        local kStr = SafeToString(k)
                                        if kStr and kStr ~= "" and kStr ~= "None" and not tonumber(kStr) then
                                            AddVehicleEntry(vName, kStr)
                                            addedAny = true
                                        elseif v then
                                            local vStr = SafeToString(v)
                                            if not vStr then
                                                pcall(function()
                                                    vStr = SafeToString(v.Name or v.m_Name or v.TemplateName or v.m_TemplateName or v.m_VehicleTemplateName)
                                                end)
                                            end
                                            if vStr and vStr ~= "" and vStr ~= "None" then
                                                AddVehicleEntry(vName, vStr)
                                                addedAny = true
                                            end
                                        end
                                    end)
                                end)
                            end
                        end
                    end
                end)
                if not addedAny then
                    -- Standard-Templates für dieses Fahrzeug anbieten
                    AddVehicleEntry(vName, "Default")
                end
            end)
        end)
    end

    -- 4. (Kein verstecktes W_AdminPanel_C mehr erzeugen, da CDT_BaseItems + CDT_InventoryItems + DT_VehicleTemplates
    --     bereits alle 6.172+ Items, 118 Sets & alle Fahrzeuge liefern ohne den Dune-UI-Input-Stack zu berühren!)

    -- 5. Exportiere TSV-Dateien für DuneImperialOverlay.dll
    local itemLines = {}
    for _, id in ipairs(itemOrder) do
        local it = itemsById[id]
        table.insert(itemLines,
            SanitizeTsv(it.id) .. "\t" ..
            SanitizeTsv(it.name) .. "\t" ..
            SanitizeTsv(it.category) .. "\t" ..
            tostring(it.tier or 0) .. "\t" ..
            tostring(it.rarity or 0))
    end

    if #itemLines > 0 then
        AtomicWriteFile(ITEMS_TSV_PATH, table.concat(itemLines, "\n") .. "\n")
    end
    if #setsLines > 0 then
        AtomicWriteFile(SETS_TSV_PATH, table.concat(setsLines, "\n") .. "\n")
    end
    if #vehicleLines > 0 then
        AtomicWriteFile(VEHICLES_TSV_PATH, table.concat(vehicleLines, "\n") .. "\n")
    end

    CatalogsExported = true
    CatalogSeq = CatalogSeq + 1
    WriteOverlayState()
    Log(string.format("Katalog-Export abgeschlossen: %d Items, %d Tier/Basic-Sets, %d Fahrzeug-Templates (rawScan=%d).",
        #itemLines, #setsLines, #vehicleLines, totalScanned))
    AppendOverlayLog(string.format("Catalog loaded: %d items, %d sets, %d vehicles", #itemLines, #setsLines, #vehicleLines))
end

-- The classic admin panel (W_AdminPanel_C) fills combo boxes with every AI
-- preset, actor class and actor template the game offers. The panel is only
-- created when the player opens it (Shift+F8), so the lists are exported then
-- and kept in %TEMP% for later sessions.
local function ExportAdminPanelSpawnLists(widget)
    if not widget or not widget:IsValid() then return false end
    local function ReadCombo(prop)
        local out, seen = {}, {}
        pcall(function()
            local cb = widget[prop]
            if not cb or not cb:IsValid() then return end
            local n = cb:GetOptionCount() or 0
            for i = 0, n - 1 do
                local s = SanitizeTsv(SafeToString(cb:GetOptionAtIndex(i)))
                if s ~= "" and s ~= "None" and not seen[s] then
                    seen[s] = true
                    table.insert(out, s)
                end
            end
        end)
        return out
    end
    local ai = ReadCombo("m_SpawnAIComboBox")
    local actors = ReadCombo("m_SpawnActorComboBox")
    local buildings = ReadCombo("m_SpawnBuildingComboBox")
    if #buildings > 0 then AtomicWriteFile(BRIDGE_DIR .. "\\catalog_buildings.tsv", table.concat(buildings, "\n") .. "\n") end
    -- The template combo only lists the templates of the selected actor class:
    -- select each class in turn and record "class<TAB>template" pairs.
    local templates = {}
    pcall(function()
        local actorCombo = widget.m_SpawnActorComboBox
        if not actorCombo or not actorCombo:IsValid() then return end
        local previous = SafeToString(actorCombo:GetSelectedOption())
        for _, actorClass in ipairs(actors) do
            pcall(function() actorCombo:SetSelectedOption(actorClass) end)
            for _, tpl in ipairs(ReadCombo("m_SpawnActorTemplateComboBox")) do
                table.insert(templates, actorClass .. "\t" .. tpl)
            end
        end
        if previous and previous ~= "" then
            pcall(function() actorCombo:SetSelectedOption(previous) end)
        end
    end)
    if #ai > 0 then AtomicWriteFile(AI_TSV_PATH, table.concat(ai, "\n") .. "\n") end
    if #actors > 0 then AtomicWriteFile(ACTORS_TSV_PATH, table.concat(actors, "\n") .. "\n") end
    if #templates > 0 then AtomicWriteFile(ACTOR_TEMPLATES_TSV_PATH, table.concat(templates, "\n") .. "\n") end
    Log(string.format("Spawn-Listen aus dem AdminPanel: %d AI-Presets, %d Actor-Klassen, %d Actor-Templates, %d Gebäude-Blueprints.", #ai, #actors, #templates, #buildings))
    if #ai + #actors + #templates + #buildings == 0 then return false end
    CatalogSeq = CatalogSeq + 1
    WriteOverlayState()
    return true
end

-- Writes the classic admin panel's widget tree (every tab) to panel_dump.txt:
-- one line per widget with type, name, visible text and, for cheat buttons,
-- the console command (CheatName + CheatParams) the button runs. Used to mirror
-- the panel's working commands in the overlay.
local PANEL_DUMP_PATH = BRIDGE_DIR .. "\\panel_dump.txt"

local function DumpAdminPanelTree(widget)
    if not widget or not widget:IsValid() then return 0 end
    local out, visited, count = {}, {}, 0
    local function TextOf(w)
        local s = nil
        pcall(function() s = SafeToString(w:GetText()) end)
        if not s then pcall(function() s = SafeToString(w.Text) end) end
        return s or ""
    end
    local function Walk(w, depth)
        if not w or not w:IsValid() or count > 4000 then return end
        local key = tostring(w:GetAddress())
        if visited[key] then return end
        visited[key] = true
        count = count + 1
        local cls, name = "?", "?"
        pcall(function() cls = w:GetClass():GetFName():ToString() end)
        pcall(function() name = w:GetFName():ToString() end)
        local line = string.rep("  ", depth) .. cls .. "\t" .. name
        local text = TextOf(w)
        if text ~= "" then line = line .. "\ttext=" .. SanitizeTsv(text) end
        pcall(function()
            local cn = SafeToString(w.CheatName)
            if cn and cn ~= "" then
                line = line .. "\tcheat=" .. SanitizeTsv(cn) .. "\tparams=" .. SanitizeTsv(SafeToString(w.CheatParams) or "")
            end
        end)
        table.insert(out, line)
        -- Children of panel widgets (UPanelWidget::GetChildAt)...
        pcall(function()
            local n = w:GetChildrenCount() or 0
            for i = 0, n - 1 do Walk(w:GetChildAt(i), depth + 1) end
        end)
        -- ...content of nested user widgets (their own widget tree)...
        pcall(function()
            local tree = w.WidgetTree
            if tree and tree:IsValid() and tree.RootWidget and tree.RootWidget:IsValid() then
                Walk(tree.RootWidget, depth + 1)
            end
        end)
        -- ...and the single child of content widgets (buttons, borders).
        pcall(function()
            local c = w:GetContent()
            if c and c:IsValid() then Walk(c, depth + 1) end
        end)
    end
    pcall(function() Walk(widget.WidgetTree.RootWidget, 0) end)
    if #out > 0 then AtomicWriteFile(PANEL_DUMP_PATH, table.concat(out, "\n") .. "\n") end
    Log("AdminPanel-Struktur exportiert: " .. tostring(#out) .. " Elemente -> panel_dump.txt")
    return #out
end

local function ExportSpawnListsFromOpenPanel()
    local panels = FindAllOf("W_AdminPanel_C")
    if not panels then return false end
    for _, w in ipairs(panels) do
        if w and w:IsValid() and ExportAdminPanelSpawnLists(w) then return true end
    end
    return false
end

local function EnsureCheatManager(pc)
    if not pc or not pc:IsValid() then return false end

    local fullCheatClass = StaticFindObject("/Script/DuneSandbox.DuneCheatManager")
    local hasFullCheatManager = false
    pcall(function()
        if pc.CheatManager and pc.CheatManager:IsValid() then
            local curName = tostring(pc.CheatManager:GetFullName())
            if string.find(curName, "DuneCheatManager", 1, true) and not string.find(curName, "Shipping", 1, true) then
                hasFullCheatManager = true
            end
        end
    end)
    if hasFullCheatManager then
        return true
    end

    local cheatClass = fullCheatClass
    if not cheatClass or not cheatClass:IsValid() then
        pcall(function()
            if pc.CheatClass and pc.CheatClass:IsValid() then
                cheatClass = pc.CheatClass
            end
        end)
    end
    if not cheatClass or not cheatClass:IsValid() then
        cheatClass = StaticFindObject("/Script/Engine.CheatManager")
    end
    if not cheatClass or not cheatClass:IsValid() then
        Log("WARNUNG: Konnte keine CheatManager-Klasse finden.")
        return false
    end

    local ok, created = pcall(function()
        return StaticConstructObject(cheatClass, pc)
    end)
    if ok and created and created:IsValid() then
        pc.CheatManager = created
        pcall(function()
            created:ReceiveInitCheatManager()
        end)
        Log("CheatManager erfolgreich nach FLS-Autorisierung aktiviert (" .. tostring(cheatClass:GetFullName()) .. ").")
        return true
    else
        Log("FEHLER beim Erstellen von CheatManager: " .. tostring(created))
        return false
    end
end

-- Set while main.lua itself runs a command on the local console, so the
-- ExecuteConsoleCommand hook below does not forward it to the server as well.
local SuppressConsoleForward = false

local function ExecuteLocalConsoleCommand(pc, cmd)
    local ksl = StaticFindObject("/Script/Engine.Default__KismetSystemLibrary")
    if not ksl or not ksl:IsValid() then return false, "KismetSystemLibrary not found" end
    SuppressConsoleForward = true
    local ok, err = pcall(function()
        ksl:ExecuteConsoleCommand(pc, cmd, pc)
    end)
    SuppressConsoleForward = false
    return ok, err
end

-- Some switches exist only as check boxes of the classic admin panel (e.g.
-- EnableSandwormSystemCheckboxChanged): there is no console command for them.
-- "panel <Function> <args...>" calls that panel function directly, on the open
-- panel or on a hidden instance that is never added to the viewport.
local PanelHelperWidget = nil
-- While os.time() <= PanelForwardUntil, commands the panel runs on the local
-- console are forwarded to the server as if the classic panel were open.
local PanelForwardUntil = 0

local function GetAdminPanelWidget(pc)
    if AdminWidgetInstance and AdminWidgetInstance:IsValid() then return AdminWidgetInstance end
    if PanelHelperWidget and PanelHelperWidget:IsValid() then return PanelHelperWidget end
    local widgetClass = StaticFindObject(ADMIN_PANEL_WIDGET_PATH)
    if not widgetClass or not widgetClass:IsValid() then
        pcall(function() LoadAsset(ADMIN_PANEL_WIDGET_PATH) end)
        widgetClass = StaticFindObject(ADMIN_PANEL_WIDGET_PATH)
    end
    local wbl = StaticFindObject("/Script/UMG.Default__WidgetBlueprintLibrary")
    if not widgetClass or not widgetClass:IsValid() or not wbl or not wbl:IsValid() then return nil end
    local ok, widget = pcall(function() return wbl:Create(pc, widgetClass, pc) end)
    if ok and widget and widget:IsValid() then
        PanelHelperWidget = widget
        return widget
    end
    return nil
end

local function ParsePanelArg(s)
    local lower = string.lower(s)
    if lower == "true" or lower == "1" then return true end
    if lower == "false" or lower == "0" then return false end
    return tonumber(s) or s
end

-- fn is "Function" on the panel itself or "SubWidget.Function" on a widget
-- nested in it (e.g. W_AdminPanel_QuickCheats.BndEvt__..._OnButtonClicked...).
local function CallAdminPanelFunction(pc, fn, argText)
    local widget = GetAdminPanelWidget(pc)
    if not widget then
        Log("Panel-Aufruf: AdminPanel-Widget nicht verfügbar für " .. fn)
        return false
    end
    local target, funcName = widget, fn
    local subName, subFunc = fn:match("^([%w_]+)%.([%w_]+)$")
    if subName then
        target, funcName = nil, subFunc
        pcall(function()
            local sub = widget[subName]
            if sub and sub:IsValid() then target = sub end
        end)
        if not target then
            local all = FindAllOf(subName .. "_C")
            if all then
                for _, w in ipairs(all) do
                    if w and w:IsValid() then target = w break end
                end
            end
        end
        if not target then
            Log("Panel-Aufruf: Unter-Widget nicht gefunden: " .. subName)
            return false
        end
    end
    local args = {}
    for word in (argText or ""):gmatch("%S+") do table.insert(args, ParsePanelArg(word)) end
    PanelForwardUntil = os.time() + 15
    local ok, err = pcall(function()
        local f = target[funcName]
        f(target, table.unpack(args))
    end)
    Log((ok and "Panel-Funktion ausgeführt: " or ("Panel-Funktion fehlgeschlagen (" .. tostring(err) .. "): ")) .. fn .. " " .. (argText or ""))
    return ok
end

local function ForwardCommandToServer(pc, cmd)
    if not pc or not pc:IsValid() or not cmd or cmd == "" then return false end
    local panelFn, panelArgs = cmd:match("^[Pp][Aa][Nn][Ee][Ll]%s+([%w_%.]+)%s*(.-)%s*$")
    if panelFn then
        return CallAdminPanelFunction(pc, panelFn, panelArgs)
    end
    -- "local <command>" runs the command on this client's own console instead of
    -- ServerExecRPC. Several cheats exist only in the client's cheat manager (the
    -- game server hands them to the engine and ignores them); run locally they
    -- reach the server through the game's own RPCs.
    local localCmd = cmd:match("^[Ll][Oo][Cc][Aa][Ll]%s+(.+)$")
    if localCmd then
        local okLocal, errLocal = ExecuteLocalConsoleCommand(pc, localCmd)
        Log((okLocal and "Lokal ausgeführt: " or ("Lokal fehlgeschlagen (" .. tostring(errLocal) .. "): ")) .. localCmd)
        return okLocal
    end
    local ok, err = pcall(function()
        pc:ServerExecRPC(cmd, false, -1)
    end)
    if ok then
        Log("ServerExecRPC(cmd, false, -1) gesendet: " .. cmd)
        return true
    end
    Log("ServerExecRPC fehlgeschlagen (" .. tostring(err) .. "), versuche pc:ServerExec(cmd)...")
    local ok2, err2 = pcall(function()
        pc:ServerExec(cmd)
    end)
    if ok2 then
        Log("ServerExec(cmd) gesendet: " .. cmd)
        return true
    end
    Log("ServerExec fehlgeschlagen (" .. tostring(err2) .. "), versuche ConsoleCommand...")
    local ok3 = pcall(function()
        pc:ConsoleCommand("ServerExec " .. cmd, true)
    end)
    return ok3
end

-- ============================================================================
-- Klassisches W_AdminPanel (Fallback & Shift+F8)
-- ============================================================================
local function SetCursorAndInputMode(pc, visible, widget)
    if not pc or not pc:IsValid() then return end
    pcall(function()
        pc.bShowMouseCursor = visible
    end)
    pcall(function()
        local wbl = StaticFindObject("/Script/UMG.Default__WidgetBlueprintLibrary")
        if wbl and wbl:IsValid() then
            if visible then
                wbl:SetInputMode_GameAndUIEx(pc, widget, 0, false)
            else
                -- Avoid SetInputMode_GameOnly here: in UE5 it sets EMouseLockMode::DoNotLock and breaks 360° mouselook!
                if wbl.SetFocusToGameViewport then
                    wbl:SetFocusToGameViewport()
                end
            end
        end
    end)
end

local function CloseAllAdminPanels(pc)
    local closedAny = false
    if AdminWidgetInstance and AdminWidgetInstance:IsValid() then
        pcall(function() AdminWidgetInstance:RemoveFromViewport() end)
        closedAny = true
    end
    local existing = FindAllOf("W_AdminPanel_C")
    if existing then
        for _, w in ipairs(existing) do
            if w and w:IsValid() then
                local inViewport = false
                pcall(function() inViewport = w:IsInViewport() end)
                if inViewport or w == AdminWidgetInstance then
                    pcall(function() w:RemoveFromViewport() end)
                    closedAny = true
                end
            end
        end
    end
    AdminWidgetInstance = nil
    IsClassicMenuOpen = false
    if closedAny then
        SetCursorAndInputMode(pc, false, nil)
    end
    return closedAny
end

local function ToggleClassicAdminPanel(pc)
    if CloseAllAdminPanels(pc) then
        Log("Klassisches AdminPanel geschlossen.")
        return
    end

    if IsOverlayOpen then
        IsOverlayOpen = false
        VisibleSeq = VisibleSeq + 1
        WriteOverlayState()
    end

    EnsureCheatManager(pc)

    local widgetClass = StaticFindObject(ADMIN_PANEL_WIDGET_PATH)
    if not widgetClass or not widgetClass:IsValid() then
        LoadAsset(ADMIN_PANEL_WIDGET_PATH)
        widgetClass = StaticFindObject(ADMIN_PANEL_WIDGET_PATH)
    end
    if not widgetClass or not widgetClass:IsValid() then
        Log("FEHLER: Konnte W_AdminPanel_C nicht laden: " .. ADMIN_PANEL_WIDGET_PATH)
        return
    end

    local ok, widget = false, nil
    local wbl = StaticFindObject("/Script/UMG.Default__WidgetBlueprintLibrary")
    if wbl and wbl:IsValid() then
        ok, widget = pcall(function()
            return wbl:Create(pc, widgetClass, pc)
        end)
    end
    if not (ok and widget and widget:IsValid()) then
        ok, widget = pcall(function()
            return StaticConstructObject(widgetClass, pc)
        end)
    end

    if ok and widget and widget:IsValid() then
        widget:AddToViewport(100)
        AdminWidgetInstance = widget
        IsClassicMenuOpen = true
        SetCursorAndInputMode(pc, true, widget)
        Log("Klassisches Dune AdminPanel (W_AdminPanel_C) geöffnet!")
        -- The combo boxes are filled while the panel constructs; read them a
        -- moment later on the game thread for the overlay's spawn pickers.
        local function exportLater()
            pcall(ExportAdminPanelSpawnLists, widget)
            pcall(DumpAdminPanelTree, widget)
        end
        if type(ExecuteInGameThreadWithDelay) == "function" then
            ExecuteInGameThreadWithDelay(1500, exportLater)
        else
            ExecuteWithDelay(1500, function() ExecuteInGameThread(exportLater) end)
        end
    else
        Log("FEHLER beim Erstellen von W_AdminPanel_C: " .. tostring(widget))
    end
end

-- ============================================================================
-- Primäres Menü-Toggle (Imperial GM Overlay oder Fallback W_AdminPanel)
-- ============================================================================
local PendingOpenClassic = false
-- Set when the GM Ingame Console relay asks for authorization in the
-- background: the server's answer must then not open the GM menu.
local RelaySilentElevation = false

local function TogglePrimaryGmMenu(pc, forceClassic)
    EnsureCheatManager(pc)
    UpdateLivePosition(pc)

    if forceClassic or not OverlayDllLoaded then
        ToggleClassicAdminPanel(pc)
        return
    end

    if not CatalogsExported then
        ExportGameCatalogs(pc)
    end

    if IsClassicMenuOpen then
        CloseAllAdminPanels(pc)
    end

    IsOverlayOpen = not IsOverlayOpen
    VisibleSeq = VisibleSeq + 1
    WriteOverlayState()
    Log(IsOverlayOpen and "Dune Docker GM Interface geöffnet (F8 / ESC zum Schließen)." or "Dune Docker GM Interface geschlossen.")
end

local function RequestElevationAndToggleMenu(forceClassic)
    local pc = GetLocalPlayerController()
    if not pc then
        Log("Kein lokaler ADunePlayerControllerBase gefunden (bist du im Spiel eingeloggt?).")
        return
    end

    if not CheckLocalFlsId(pc) then
        return
    end

    local privComp = GetPrivilegeComponent(pc)
    if not privComp then
        Log("FEHLER: UPlayerPrivilegeComponent nicht gefunden.")
        return
    end

    if HasServerPrivileges(privComp) then
        TogglePrimaryGmMenu(pc, forceClassic)
        return
    end

    PendingOpenClassic = forceClassic and true or false
    Log("Fordere serverseitige FLS-Prüfung & Privilegien an (Server_TryElevatePlayerPermissions)...")
    local callOk, callErr = pcall(function()
        privComp:Server_TryElevatePlayerPermissions("FLS_DEV_MENU")
    end)
    if not callOk then
        Log("FEHLER beim Aufruf von Server_TryElevatePlayerPermissions: " .. tostring(callErr))
    end
end

-- ============================================================================
-- Hook auf die Server-Antwort: Client_HandleAdminLoginResponse
-- ============================================================================
local hookOk, hookErr = pcall(function()
    RegisterHook("/Script/DuneSandbox.PlayerPrivilegeComponent:Client_HandleAdminLoginResponse", function(self, Response)
        local code = -1
        local rawInfo = ""
        pcall(function()
            local resp = Response:get()
            rawInfo = tostring(resp)
            if type(resp) == "number" then
                code = resp
            elseif resp and resp.m_ResponseCode ~= nil then
                code = tonumber(resp.m_ResponseCode) or -1
            elseif resp and resp.ResponseCode ~= nil then
                code = tonumber(resp.ResponseCode) or -1
            end
        end)

        if code == 0 and RelaySilentElevation then
            RelaySilentElevation = false
            IsServerAuthorized = true
            Log("SERVER BESTÄTIGT: FLS autorisiert (GM Console Relay, Menü bleibt geschlossen).")
        elseif code == 0 then
            IsServerAuthorized = true
            Log("SERVER BESTÄTIGT: FLS autorisiert! Öffne Imperial GM Overlay...")
            ExecuteInGameThread(function()
                local pc = GetLocalPlayerController()
                if pc then
                    TogglePrimaryGmMenu(pc, PendingOpenClassic)
                    PendingOpenClassic = false
                end
            end)
        else
            RelaySilentElevation = false
            IsServerAuthorized = false
            IsOverlayOpen = false
            VisibleSeq = VisibleSeq + 1
            WriteOverlayState()
            Log("SERVER ABGELEHNT (ResponseCode=" .. tostring(code) .. ", raw=" .. rawInfo .. "): Deine FLS-ID ist nicht auf der Server-Whitelist.")
        end
    end)
end)
if not hookOk then
    Log("WARNUNG: Konnte Client_HandleAdminLoginResponse beim Start nicht hooken: " .. tostring(hookErr))
end

-- ============================================================================
-- Weiterleitungs-Hooks für das klassische W_AdminPanel (Fallback)
-- ============================================================================
local IsForwardingCmd = false
local LastForwardedCmd = ""
local LastForwardedTime = 0

local function ForwardAdminPanelCommand(rawCmd, source)
    -- Forward while the classic panel is open, and for a short while after the
    -- overlay ran a panel function (its buttons run their commands delayed).
    local panelCallActive = os.time() <= PanelForwardUntil
    if IsForwardingCmd or not (IsClassicMenuOpen or panelCallActive) then return end
    if not rawCmd or rawCmd == "" then return end
    local trimmed = rawCmd:match("^%s*(.-)%s*$")
    if not trimmed or trimmed == "" then return end
    local lower = string.lower(trimmed)
    if lower == "enablecheats" or string.sub(lower, 1, 10) == "serverexec" then
        return
    end

    local now = os.clock()
    if lower == LastForwardedCmd and (now - LastForwardedTime) < 0.15 then
        return
    end
    LastForwardedCmd = lower
    LastForwardedTime = now

    Log("AdminPanel (" .. source .. ") -> Weiterleitung an Server: " .. trimmed)
    local pc = GetLocalPlayerController()
    local privComp = GetPrivilegeComponent(pc)
    if pc and HasServerPrivileges(privComp) then
        IsForwardingCmd = true
        pcall(function()
            ForwardCommandToServer(pc, trimmed)
        end)
        IsForwardingCmd = false
    end
end

pcall(function()
    RegisterHook("/Script/Engine.KismetSystemLibrary:ExecuteConsoleCommand", function(self, WorldContextObject, Command, SpecificPlayer)
        if SuppressConsoleForward then return end
        local cmd = SafeToString(Command:get())
        ForwardAdminPanelCommand(cmd, "ExecuteConsoleCommand")
    end)
end)

local function HandleCheatButton(self, source)
    local btn = self:get()
    if not btn or not btn:IsValid() then return end
    local cname = SafeToString(btn.CheatName)
    local cparams = SafeToString(btn.CheatParams)
    if cname and cname ~= "" then
        local fullCmd = (cparams and cparams ~= "") and (cname .. " " .. cparams) or cname
        ForwardAdminPanelCommand(fullCmd, source)
    end
end

pcall(function()
    RegisterHook("/Script/DuneSandbox.CheatButton:OnClick", function(self)
        HandleCheatButton(self, "CheatButton:OnClick")
    end)
end)

pcall(function()
    RegisterHook("/Script/DuneSandbox.CheatButton:RunCheat", function(self)
        HandleCheatButton(self, "CheatButton:RunCheat")
    end)
end)

local ADMIN_CHECKBOX_COMMANDS = {
    { fn = "InfiniteAmmoCheckBoxChanged",          mode = "int",    cmd = "WeaponInfiniteAmmo" },
    { fn = "InfiniteAmmoWReloadCheckBoxChanged",   mode = "int",    cmd = "WeaponInfiniteAmmoReload" },
    { fn = "InfiniteDurabilityCheckBoxChanged",    mode = "int",    cmd = "InfiniteDurability" },
    { fn = "NoAbilityCostCheckBoxChanged",         mode = "int",    cmd = "SetSelfCooldownsCostCharges" },
    { fn = "UsePowerCheckBoxChanged",              mode = "int",    cmd = "SetPowerConsumption" },
    { fn = "UseStaminaCheckBoxChanged",            mode = "int",    cmd = "SetStaminaConsumption" },
    { fn = "InvisibleCheckBoxChanged",             mode = "int",    cmd = "IgnoreMe" },
    { fn = "DemiGodCheckBoxChanged",               mode = "int",    cmd = "Demigod" },
    { fn = "GodCheckBoxChanged",                   mode = "static", cmd = "God" },
    { fn = "SpiceAddictionEnabledCheckBoxChanged", mode = "int",    cmd = "SpiceAddictionSetEnabledOnPlayer" },
    { fn = "EnableDehydrationCheckBoxChanged",     mode = "int",    cmd = "EnableDehydration" },
    { fn = "EnableColdSurvivalCheckBoxChanged",    mode = "int",    cmd = "EnableColdSurvival" },
    { fn = "FlyCheckBoxChanged",                   mode = "pair",   on = "Fly", off = "Walk" },
    { fn = "InventoryRestrictionsCheckBoxChanged", mode = "int",    cmd = "InventoryEnableRestrictions" },
    { fn = "NoBuildingCostsCheckBoxChanged",       mode = "int",    cmd = "SetNoBuildingCostsCheat" },
    { fn = "ShowTestBuildingSetsCheckBoxChanged",  mode = "int",    cmd = "SetShowBuildingTestSetsCheat" },
    { fn = "FogVisibilityCheckBoxChanged",         mode = "bool",   cmd = "FogOfWarVisibility" },
    { fn = "TimeOfDayEnableCheckBoxChanged",       mode = "bool",   cmd = "EnableTimeOfDay" },
    { fn = "CoriolisAutoSpawnCheckBoxChanged",     mode = "int",    cmd = "servercheat Coriolis.Enabled" },
    { fn = "SandstormAutoSpawnCheckBoxChanged",    mode = "int",    cmd = "servercheat Sandstorm.Enabled" },
    { fn = "SpeedHaxCheckBoxChanged",              mode = "pair",   on = "ToggleSpeedHax 2.0", off = "ToggleSpeedHax 1.0" },
}

local registeredCheckboxes = 0
for _, entry in ipairs(ADMIN_CHECKBOX_COMMANDS) do
    local okCb = pcall(function()
        RegisterHook("/Script/DuneSandbox.AdminPanelWidget:" .. entry.fn, function(self, bIsChecked)
            local checked = false
            pcall(function()
                local v = bIsChecked:get()
                checked = (v == true or v == 1)
            end)
            local fullCmd = nil
            if entry.mode == "int" then
                fullCmd = entry.cmd .. " " .. (checked and "1" or "0")
            elseif entry.mode == "bool" then
                fullCmd = entry.cmd .. " " .. (checked and "true" or "false")
            elseif entry.mode == "static" then
                fullCmd = entry.cmd
            elseif entry.mode == "pair" then
                fullCmd = checked and entry.on or entry.off
            end
            if fullCmd then
                ForwardAdminPanelCommand(fullCmd, "AdminPanel:" .. entry.fn)
            end
        end)
    end)
    if okCb then
        registeredCheckboxes = registeredCheckboxes + 1
    end
end
Log("AdminPanel CheckBox-Hooks registriert: " .. tostring(registeredCheckboxes) .. "/" .. tostring(#ADMIN_CHECKBOX_COMMANDS))

-- ============================================================================
-- Non-Blocking IPC Polling Loop (Overlay DLL -> UE4SS ServerExecRPC)
-- ============================================================================
local function ProcessOverlayDirectives(lines)
    ExecuteInGameThread(function()
        local pc = GetLocalPlayerController()
        local privComp = pc and GetPrivilegeComponent(pc) or nil
        local authed = pc and HasServerPrivileges(privComp)

        for _, rawLine in ipairs(lines) do
            local line = rawLine:match("^%s*(.-)%s*$")
            if line and line ~= "" then
                if line == "@HIDE_OVERLAY" then
                    IsOverlayOpen = false
                    LastOverlayCloseTime = os.clock()
                    WriteOverlayState()
                    Log("Imperial GM Overlay geschlossen (via Overlay).")
                elseif line == "@SHOW_OVERLAY" then
                    if authed then
                        IsOverlayOpen = true
                        WriteOverlayState()
                    end
                elseif line == "@OPEN_CLASSIC" then
                    IsOverlayOpen = false
                    LastOverlayCloseTime = os.clock()
                    WriteOverlayState()
                    if authed then
                        ToggleClassicAdminPanel(pc)
                    end
                elseif line == "@REQ_POS" then
                    if pc then
                        UpdateLivePosition(pc)
                        WriteOverlayState()
                    end
                elseif line == "@REFRESH_CATALOG" then
                    if pc then
                        ExportGameCatalogs(pc)
                        pcall(ExportSpawnListsFromOpenPanel)
                    end
                elseif line:sub(1, 4) == "CMD:" then
                    local cmd = line:sub(5)
                    if authed and cmd ~= "" then
                        EnsureCheatManager(pc)
                        local lower = string.lower(cmd)
                        if lower == "fly" then TrackedFlags.fly = true
                        elseif lower == "walk" then TrackedFlags.fly = false end
                        ForwardCommandToServer(pc, cmd)
                    else
                        Log("Overlay-Befehl abgelehnt (nicht autorisiert): " .. tostring(cmd))
                    end
                end
            end
        end
    end)
end

-- Runs fn every delayMs on the game thread. LoopAsync runs its callback on a
-- second thread that shares this mod's Lua state with the game thread (hooks,
-- ExecuteInGameThread callbacks); when both run Lua at once the state can be
-- corrupted -- a client crashed with an access violation in UE4SS.dll while
-- the relay was executing a 14-command profile. UE4SS 4.x offers a game-thread
-- loop; older versions fall back to LoopAsync.
local function LoopOnGameThread(delayMs, fn)
    if type(LoopInGameThreadWithDelay) == "function" then
        LoopInGameThreadWithDelay(delayMs, function()
            local ok, err = pcall(fn)
            if not ok then Log("Loop-Fehler: " .. tostring(err)) end
            return false
        end)
        return
    end
    LoopAsync(delayMs, function()
        ExecuteInGameThread(fn)
        return false
    end)
end

local PollCounter = 0
local function StartBridgePolling()
    if not OverlayDllLoaded then return end
    LoopOnGameThread(35, function()
        local f = io.open(CMD_IN_PATH, "r")
        if f then
            local lines = {}
            for line in f:lines() do
                table.insert(lines, line)
            end
            f:close()
            os.remove(CMD_IN_PATH)
            if #lines > 0 then
                ProcessOverlayDirectives(lines)
            end
        end

        PollCounter = PollCounter + 1
        if IsOverlayOpen and IsServerAuthorized and (PollCounter % 40 == 0) then
            local pc = GetLocalPlayerController()
            if pc then
                UpdateLivePosition(pc)
                WriteOverlayState()
            end
        end
    end)
end

-- ============================================================================
-- Hilfsfunktion für schnelle Mod-Test-GM-Befehle & Hotkeys
-- ============================================================================
local function RunGmCommand(cmd)
    local pc = GetLocalPlayerController()
    local privComp = GetPrivilegeComponent(pc)
    if not pc or not HasServerPrivileges(privComp) then
        Log("Nicht autorisiert. Drücke zuerst F8 zur FLS-Verifizierung.")
        return
    end
    Log("Führe GM-Befehl aus: " .. cmd)
    ExecuteInGameThread(function()
        EnsureCheatManager(pc)
        ForwardCommandToServer(pc, cmd)
        AppendOverlayLog("Hotkey -> " .. cmd)
    end)
end

RegisterKeyBind(Key.F8, function()
    local now = os.clock()
    if (now - LastOverlayCloseTime) < 0.35 or (now - LastF8Time) < 0.25 then
        return
    end
    LastF8Time = now
    Log("F8 Taste erkannt -> starte RequestElevationAndToggleMenu...")
    ExecuteInGameThread(function()
        local ok, err = pcall(RequestElevationAndToggleMenu, false)
        if not ok then
            Log("LUA FEHLER in RequestElevationAndToggleMenu: " .. tostring(err))
        end
    end)
end)

pcall(function()
    RegisterKeyBind(Key.F8, { ModifierKey.SHIFT }, function()
        local now = os.clock()
        if (now - LastF8Time) < 0.25 then return end
        LastF8Time = now
        Log("Shift+F8 erkannt -> klassisches W_AdminPanel umschalten...")
        ExecuteInGameThread(function()
            pcall(RequestElevationAndToggleMenu, true)
        end)
    end)
end)

RegisterKeyBind(Key.F9, function()
    TrackedFlags.fly = not TrackedFlags.fly
    WriteOverlayState()
    RunGmCommand(TrackedFlags.fly and "Fly" or "Walk")
end)

RegisterKeyBind(Key.F10, function()
    ExecuteInGameThread(function()
        local pc = GetLocalPlayerController()
        if pc then
            UpdateLivePosition(pc)
            WriteOverlayState()
        end
    end)
    RunGmCommand("PrintPos")
end)

-- ============================================================================
-- GM Ingame Console Relay (Dune Docker Console -> dieser Client)
-- DuneGmRelay.dll holt Befehle für die eigene FLS-ID von der Console ab und
-- legt sie in relay_in.txt ab. Hier werden sie genau wie Overlay-Buttons per
-- ServerExecRPC ausgeführt; das Ergebnis geht über relay_ack.txt zurück.
-- Die Server-Whitelist entscheidet weiterhin, ob ein Befehl erlaubt ist.
-- ============================================================================
local RELAY_IN_PATH    = BRIDGE_DIR .. "\\relay_in.txt"
local RELAY_ACK_PATH   = BRIDGE_DIR .. "\\relay_ack.txt"
local RELAY_STATE_PATH = BRIDGE_DIR .. "\\relay_state.ini"
local RELAY_AUTH_TIMEOUT_S = 20   -- so lange auf die Server-Autorisierung warten
local RELAY_NO_WORLD_TIMEOUT_S = 90 -- so lange warten, falls noch kein Charakter im Spiel ist
local RelayDllLoaded = false
local RelayFls = ""
local RelayPending = {}
local RelayElevationAskedAt = 0
local RelayTick = 0

local function BootstrapRelayDll()
    local modDir = ResolveModRootDir()
    local dllPath = modDir .. "\\DuneGmRelay.dll"
    local dll = io.open(dllPath, "rb")
    if not dll then
        Log("GM Relay: DuneGmRelay.dll nicht gefunden -> Console-Relay inaktiv.")
        return false
    end
    dll:close()
    local cfg = io.open(modDir .. "\\gm-relay.ini", "rb")
    if not cfg then
        Log("GM Relay: gm-relay.ini fehlt -> Client-Paket erneut aus der Dune Docker Console herunterladen.")
        return false
    end
    local cfgText = cfg:read("*a") or ""
    cfg:close()
    local relayHost = cfgText:match("\nurl=https?://([^/%s]+)") or cfgText:match("^url=https?://([^/%s]+)")
    if relayHost and relayHost ~= "" then
        DEFAULT_SERVER_ADDR = relayHost:gsub(":%d+$", "")
    end
    if not (package and package.loadlib) then
        Log("GM Relay: package.loadlib nicht verfügbar.")
        return false
    end
    local ok, fn, err = pcall(package.loadlib, dllPath, "DuneGmRelay_Bootstrap")
    if ok and type(fn) == "function" and pcall(fn) then
        RelayDllLoaded = true
        Log("GM Relay aktiv (DuneGmRelay.dll geladen).")
        return true
    end
    Log("GM Relay: DLL konnte nicht geladen werden: " .. tostring(err or fn))
    return false
end

-- Liest einen Text-Wert, ohne dass ein fehlendes Feld den Rest abbricht.
local function TryReadString(getter)
    local ok, val = pcall(getter)
    if not ok then return nil end
    local s = SafeToString(val)
    if type(s) == "string" and s ~= "" then return s end
    return nil
end

-- Feldnamen, unter denen das Spiel die FLS-ID führt (aus dem Server-Binary).
local FLS_FIELD_CANDIDATES = { "m_FlsId", "FlsId", "PlayerFlsId" }
local RelayIdentityLog = ""

local function DetectRelayIdentity(pc)
    local ps = nil
    pcall(function()
        if pc.PlayerState and pc.PlayerState:IsValid() then ps = pc.PlayerState end
    end)

    local fls, source = nil, nil
    for _, field in ipairs(FLS_FIELD_CANDIDATES) do
        local v = TryReadString(function() return pc[field] end)
        if v and v:match("^%x+$") and #v == 16 then fls, source = v, "PlayerController." .. field break end
        if ps then
            v = TryReadString(function() return ps[field] end)
            if v and v:match("^%x+$") and #v == 16 then fls, source = v, "PlayerState." .. field break end
        end
    end

    local name = nil
    if ps then
        name = TryReadString(function() return ps:GetPlayerName() end)
            or TryReadString(function() return ps.PlayerNamePrivate end)
    end
    if name then
        name = (name:gsub("[\r\n=]", " "))
        DetectedPlayerName = name
    end
    if fls then
        fls = string.upper(fls)
        DetectedFlsId = fls
        RelayFls = fls
    end
    if not fls and not name then return end

    -- Rewritten every time so a cleaned %TEMP% recovers on its own.
    AtomicWriteFile(RELAY_STATE_PATH, "fls_id=" .. (fls or "") .. "\nplayer_name=" .. (name or "") .. "\n")

    local summary = fls and ("FLS=" .. fls .. " (aus " .. source .. ")")
        or ("FLS-ID nicht lesbar (versucht: " .. table.concat(FLS_FIELD_CANDIDATES, ", ") .. "), Zuordnung über Charaktername")
    summary = summary .. ", Name=" .. tostring(name or "-")
    if summary ~= RelayIdentityLog then
        RelayIdentityLog = summary
        Log("GM Relay: Identität: " .. summary)
    end
end

local function AppendRelayAck(id, status, msg)
    local clean = (tostring(msg or ""):gsub("[\t\r\n]", " "))
    local f = io.open(RELAY_ACK_PATH, "a")
    if f then
        f:write(id .. "\t" .. status .. "\t" .. clean .. "\n")
        f:close()
    end
end

-- Läuft im Game-Thread.
local function ProcessRelayPending()
    if #RelayPending == 0 then return end
    local now = os.time()
    local pc = GetLocalPlayerController()
    if not pc then
        local keep = {}
        for _, item in ipairs(RelayPending) do
            if (now - item.at) > RELAY_NO_WORLD_TIMEOUT_S then
                AppendRelayAck(item.id, "failed", "player is not in the game world")
            else
                table.insert(keep, item)
            end
        end
        RelayPending = keep
        return
    end

    local privComp = GetPrivilegeComponent(pc)
    if HasServerPrivileges(privComp) then
        EnsureCheatManager(pc)
        for _, item in ipairs(RelayPending) do
            local lower = string.lower(item.cmd)
            if lower == "fly" or lower == "ghost" then
                TrackedFlags.fly = true
            elseif lower == "walk" then
                TrackedFlags.fly = false
            end
            local sent = ForwardCommandToServer(pc, item.cmd)
            AppendRelayAck(item.id, sent and "executed" or "failed", sent and "sent via ServerExecRPC" or "ServerExecRPC call failed")
            AppendOverlayLog("Console Relay -> " .. item.cmd)
        end
        RelayPending = {}
        WriteOverlayState()
        return
    end

    -- Noch nicht autorisiert: einmalig still beim Server anfragen (ohne Menü), dann warten.
    if privComp and (now - RelayElevationAskedAt) >= 10 then
        RelayElevationAskedAt = now
        RelaySilentElevation = true
        pcall(function()
            privComp:Server_TryElevatePlayerPermissions("FLS_DEV_MENU")
        end)
        Log("GM Relay: fordere stille FLS-Autorisierung beim Server an...")
    end
    local keep = {}
    for _, item in ipairs(RelayPending) do
        if (now - item.at) > RELAY_AUTH_TIMEOUT_S then
            AppendRelayAck(item.id, "denied", "not authorized for GM on this server")
        else
            table.insert(keep, item)
        end
    end
    RelayPending = keep
end

local function StartRelayLoop()
    if not RelayDllLoaded then return end
    LoopOnGameThread(500, function()
        RelayTick = RelayTick + 1
        local batch = {}
        local f = io.open(RELAY_IN_PATH, "r")
        if f then
            for line in f:lines() do
                local id, cmd = line:match("^(%x+)\t(.-)%s*$")
                if id and cmd and cmd ~= "" then
                    table.insert(batch, { id = id, cmd = cmd })
                end
            end
            f:close()
            os.remove(RELAY_IN_PATH)
        end
        if #batch > 0 or #RelayPending > 0 or (RelayTick % 10 == 0) then
            local now = os.time()
            for _, item in ipairs(batch) do
                item.at = now
                table.insert(RelayPending, item)
                Log("GM Relay: Befehl von der Console empfangen: " .. item.cmd)
            end
            local pc = GetLocalPlayerController()
            if pc then DetectRelayIdentity(pc) end
            ProcessRelayPending()
        end
    end)
end

BootstrapImperialOverlayDll()
BootstrapRelayDll()
WriteOverlayState()
StartBridgePolling()
StartRelayLoop()

Log("Geladen! Drücke F8 im Spiel für das Dune Docker GM Interface (Shift+F8 = klassisches W_AdminPanel).")
