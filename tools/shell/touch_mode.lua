-- Refresh touch device caches while preserving client-owned canvas adaptation.
-- Platform overrides run natively before main.lua creates its device caches.
local wasMobile = L_DeviceTpl:getIsMobile()
L_DeviceTpl:inject()
assert(L_DeviceTpl:getIsMobile(), "Touch mode did not select the mobile UI")
assert(C_AppConfigManager.IsMobilePlatformForInput, "Touch mode did not select mobile input")
if not wasMobile then L_SettingStore:injectAdapter() end
-- ScreenAdapterManager owns resolution/safe-area scaling. Do not overwrite
-- referenceResolution after the client has initialized its UI and layout data.
-- PC packages can omit mobile 3D UI scenes. Keep mobile controls, and use an
-- existing desktop scene only when the current asset catalogue proves absence.
if not L_CommonUtil._lurukaps_touch_scene_original then
  local original = L_CommonUtil.getMultiPlatformScenePath
  local prefix = "Program/UIScene/Mobile/"
  local warned = false
  local function hasScene(path)
    local ok, result = pcall(function()
      local manager = CS.Azur.Gameplay.Core.Asset.AssetManager.Instance
      if not manager then return nil end
      return manager:HasAsset(path)
    end)
    if not ok then
      if not warned then
        warned = true
        print("[LurukaPS-client] UI scene catalogue query unavailable; keeping client path: " .. tostring(result))
      end
      return nil
    end
    return result
  end
  L_CommonUtil.getMultiPlatformScenePath = function(scenePath)
    local selected, replacements = original(scenePath)
    if type(selected) ~= "string" or selected:sub(1, #prefix) ~= prefix then
      return selected, replacements
    end
    if hasScene(selected) ~= false then return selected, replacements end
    local desktop = "Program/UIScene/Standlone/" .. selected:sub(#prefix + 1)
    if hasScene(desktop) == true then
      print("[LurukaPS-client] Mobile UI scene absent; using existing desktop scene: " .. desktop)
      return desktop, replacements
    end
    return selected, replacements
  end
  L_CommonUtil._lurukaps_touch_scene_original = original
end
L_SettingStore:call(L_SettingStore.event.refreshEquipment)
print("[LurukaPS-client] touch UI layout initialized")
return true
