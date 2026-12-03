-- Complete the same UI refresh used by the client's PC/Mobile debug action.
-- Platform overrides run natively before main.lua creates its device caches.
local wasMobile = L_DeviceTpl:getIsMobile()
L_DeviceTpl:inject()
assert(L_DeviceTpl:getIsMobile(), "Touch mode did not select the mobile UI")
assert(C_AppConfigManager.IsMobilePlatformForInput, "Touch mode did not select mobile input")
if not wasMobile then L_SettingStore:injectAdapter() end
L_UI:setRefResolution({x = 1920, y = 1080})
L_SettingStore:call(L_SettingStore.event.refreshEquipment)
print("[LurukaPS-client] touch UI layout initialized")
return true
