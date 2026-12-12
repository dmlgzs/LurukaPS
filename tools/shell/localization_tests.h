/* Real native controls and GDI metrics, with temporary profiles only. */
static UINT WINAPI dpi_test_monitor(HWND dialog) { (void)dialog; return 96; }
static UINT WINAPI dpi_test_configured(void) { return 288; }
static int localization_dpi_policy(void) {
    const char *source; UINT dpi;
    dpi=ui_resolve_dpi(NULL,dpi_test_monitor,dpi_test_configured,1,&source);
    if (dpi!=288 || strcmp(source,"wine-system")) return 0;
    dpi=ui_resolve_dpi(NULL,dpi_test_monitor,dpi_test_configured,0,&source);
    if (dpi!=96 || strcmp(source,"window")) return 0;
    dpi=ui_resolve_dpi(NULL,NULL,dpi_test_configured,0,&source);
    if (dpi!=288 || strcmp(source,"system")) return 0;
    log_line("UI DPI policy: Wine uses configured 288 DPI despite monitor 96; Windows retains monitor DPI; API fallback: PASS");
    return 1;
}
static int localization_text_is(HWND dialog,int id,const wchar_t *expected) {
    wchar_t value[256]; GetDlgItemTextW(dialog,id,value,256); return !wcscmp(value,expected);
}
static void localization_choose(HWND dialog,int language) {
    SendDlgItemMessageW(dialog,language==UI_LANG_EN_US?UI_LANGUAGE_EN:UI_LANGUAGE_ZH,BM_CLICK,0,0);
}
static int localization_focus_cues(HWND dialog) {
    HWND target=GetDlgItem(dialog,ui_language_current()==UI_LANG_EN_US?UI_LANGUAGE_EN:UI_LANGUAGE_ZH);
    HWND other=GetDlgItem(dialog,ui_language_current()==UI_LANG_EN_US?UI_LANGUAGE_ZH:UI_LANGUAGE_EN);
    MSG key={0}; int step;
    SendMessageW(dialog,WM_CHANGEUISTATE,MAKEWPARAM(UIS_SET,UISF_HIDEFOCUS),0);
    SendMessageW(dialog,WM_NEXTDLGCTL,(WPARAM)other,TRUE);
    for (step=0;step<24 && GetFocus()!=target;++step) {
        key.hwnd=GetFocus(); key.message=WM_KEYDOWN; key.wParam=VK_TAB; key.lParam=1;
        if (!IsDialogMessageW(dialog,&key)) return 0;
    }
    if (GetFocus()!=target || (SendMessageW(target,WM_QUERYUISTATE,0,0)&UISF_HIDEFOCUS)) return 0;
    SendMessageW(target,WM_LBUTTONDOWN,MK_LBUTTON,MAKELPARAM(5,5));
    SendMessageW(target,WM_LBUTTONUP,0,MAKELPARAM(5,5));
    if (GetFocus()!=target || !(SendMessageW(target,WM_QUERYUISTATE,0,0)&UISF_HIDEFOCUS)) return 0;
    log_line("Native focus cues: Tab reveals cues; mouse click hides cues and retains button focus: PASS"); return 1;
}
static int localization_controls_fit(HWND dialog,LauncherDialog *ui) {
    HDC dc=GetDC(dialog); HGDIOBJ old; size_t i; int ok=1;
    for (i=0;i<sizeof(launcher_controls)/sizeof(launcher_controls[0]);++i) {
        const LauncherControl *control=launcher_controls+i; wchar_t value[256]; RECT bounds; SIZE size; int padding=0;
        if (control->text==TXT_NONE && control->id!=UI_LANGUAGE_ZH && control->id!=UI_LANGUAGE_EN) continue;
        GetDlgItemTextW(dialog,control->id,value,256); GetClientRect(GetDlgItem(dialog,control->id),&bounds);
        old=SelectObject(dc,ui->fonts[control->font]); GetTextExtentPoint32W(dc,value,(int)wcslen(value),&size); SelectObject(dc,old);
        if (!wcscmp(control->klass,L"BUTTON")) padding=ui_px(ui,(control->style&0x0f)==BS_AUTOCHECKBOX?24:16);
        if (size.cx+padding>bounds.right) {
            log_line("Localized caption exceeds control %d: measured=%ld available=%ld",control->id,(long)(size.cx+padding),(long)bounds.right); ok=0;
        }
    }
    old=SelectObject(dc,ui->fonts[3]);
    for (i=TXT_STATUS_STARTUP;i<=TXT_ERROR_LANGUAGE_SAVE;++i) {
        RECT measured={0,0,ui_px(ui,302),0};
        DrawTextW(dc,ui_tr((TextId)i),-1,&measured,DT_LEFT|DT_WORDBREAK|DT_CALCRECT);
        if (measured.bottom>ui_px(ui,60)) { log_line("Localized footer exceeds available height: text=%llu",(unsigned long long)i); ok=0; }
    }
    SelectObject(dc,old); ReleaseDC(dialog,dc); return ok;
}
static int localization_labels_match(HWND dialog,LauncherDialog *ui) {
    int english=ui_language_current()==UI_LANG_EN_US; wchar_t title[128];
    GetWindowTextW(dialog,title,128);
    return !wcscmp(title,ui->runtime?(english?L"LurukaPS · Runtime Settings":L"LurukaPS · 运行设置"):L"LurukaPS") &&
        localization_text_is(dialog,IDOK,ui->runtime?(english?L"Save and Apply":L"保存并生效"):(english?L"Start Game":L"启动游戏")) &&
        localization_text_is(dialog,IDCANCEL,ui->runtime?(english?L"Minimize":L"最小化"):(english?L"Cancel":L"取消")) &&
        localization_text_is(dialog,UI_TCP,english?L"TCP only":L"仅使用 TCP") &&
        localization_text_is(dialog,UI_CAPTURE,english?L"Capture messages":L"抓取协议消息") &&
        localization_text_is(dialog,UI_TOUCH,english?L"Enable touch mode":L"启用触屏模式") &&
        localization_text_is(dialog,UI_SERVER_SELECT,english?L"Debug server selector":L"显示调试选服") &&
        localization_text_is(dialog,UI_ANTI_HX,english?L"Anti-censorship":L"反和谐") &&
        (!ui->runtime || !IsWindowEnabled(GetDlgItem(dialog,UI_TOUCH))) &&
        (!ui->runtime || !IsWindowEnabled(GetDlgItem(dialog,UI_SERVER_SELECT))) &&
        (!ui->runtime || !IsWindowEnabled(GetDlgItem(dialog,UI_ANTI_HX))) &&
        localization_text_is(dialog,UI_LANGUAGE_ZH,L"中文") && localization_text_is(dialog,UI_LANGUAGE_EN,L"English") && localization_controls_fit(dialog,ui);
}
static int localization_disk_unchanged(const wchar_t *config) {
    wchar_t value[256];
    GetPrivateProfileStringW(L"shell",L"show_debug_server_select",L"",value,256,config); if (wcscmp(value,L"1")) return 0;
    GetPrivateProfileStringW(L"shell",L"anti_hx",L"",value,256,config); if (wcscmp(value,L"1")) return 0;
    GetPrivateProfileStringW(L"shell",L"open_id",L"",value,256,config); if (wcscmp(value,L"stored-language-account")) return 0;
    GetPrivateProfileStringW(L"shell",L"api_url",L"",value,256,config); if (wcscmp(value,L"http://127.0.0.1:20001")) return 0;
    GetPrivateProfileStringW(L"shell",L"tcp_only",L"",value,256,config); if (wcscmp(value,L"1")) return 0;
    GetPrivateProfileStringW(L"shell",L"capture_messages",L"",value,256,config); if (wcscmp(value,L"0")) return 0;
    GetPrivateProfileStringW(L"custom",L"keep",L"",value,256,config); return !wcscmp(value,L"preserved");
}
static int localization_dialog_test(HWND dialog,LauncherDialog *ui) {
    LiveSettings before,after; HWND account=GetDlgItem(dialog,UI_ACCOUNT); int ok=0; TextId pending;
    snapshot_live_settings(&before);
    if (!localization_labels_match(dialog,ui)) goto done;
    if (ui_language_preference_current()==UI_LANG_AUTO) {
        int detected=ui_language_current(); wchar_t saved[32];
        localization_choose(dialog,detected);
        GetPrivateProfileStringW(L"shell",L"language",L"",saved,32,ui->config);
        if (ui_language_preference_current()!=detected || ui_language_current()!=detected ||
            wcscmp(saved,ui_language_name(detected))) goto done;
        SendMessageW(dialog,WM_COMMAND,UI_LANGUAGE_SYSTEM,0);
        if (ui_language_preference_current()!=UI_LANG_AUTO || ui_language_current()!=ui_language_detect() || !save_config(ui->config)) goto done;
        GetPrivateProfileStringW(L"shell",L"language",L"",saved,32,ui->config); if (wcscmp(saved,L"auto")) goto done;
    }
    if (!localization_focus_cues(dialog)) goto done;
    SendDlgItemMessageW(dialog,UI_TCP,BM_CLICK,0,0); SetDlgItemTextW(dialog,UI_ACCOUNT,L"draft-language-account");
    if (!ui->runtime) SetDlgItemTextW(dialog,UI_URL,L"https://draft.invalid");
    pending=ui->status_id;
    localization_choose(dialog,ui_language_current()==UI_LANG_EN_US?UI_LANG_ZH_CN:UI_LANG_EN_US);
    if (!localization_labels_match(dialog,ui) || !localization_disk_unchanged(ui->config) ||
        !localization_text_is(dialog,UI_ACCOUNT,L"draft-language-account") || ui_checked(dialog,UI_TCP) ||
        account!=GetDlgItem(dialog,UI_ACCOUNT) || ui->status_id!=pending || wcscmp(ui->status,ui_tr(pending))) goto done;
    if (!ui->runtime && !localization_text_is(dialog,UI_URL,L"https://draft.invalid")) goto done;
    snapshot_live_settings(&after); if (!live_values_equal(&before,&after)) goto done;
    localization_choose(dialog,UI_LANG_EN_US);
    if (!localization_labels_match(dialog,ui) || !SetFileAttributesW(ui->config,FILE_ATTRIBUTE_READONLY)) goto done;
    localization_choose(dialog,UI_LANG_ZH_CN);
    if (ui_language_current()!=UI_LANG_EN_US || !localization_labels_match(dialog,ui) ||
        ui->status_id!=TXT_ERROR_LANGUAGE_SAVE || !wcsstr(ui->status,L"Cannot save the language") ||
        !localization_disk_unchanged(ui->config)) goto done;
    if (!SetFileAttributesW(ui->config,FILE_ATTRIBUTE_NORMAL)) goto done;
    localization_choose(dialog,UI_LANG_ZH_CN);
    if (!localization_labels_match(dialog,ui) || ui->status_id!=pending) goto done;
    localization_choose(dialog,UI_LANG_EN_US);
    if (!localization_labels_match(dialog,ui) || !localization_text_is(dialog,UI_ACCOUNT,L"draft-language-account") ||
        ui_checked(dialog,UI_TCP) || !localization_disk_unchanged(ui->config)) goto done;
    if (ui->runtime) {
        if (IsWindowEnabled(GetDlgItem(dialog,IDOK))) goto done;
        SendMessageW(dialog,WM_COMMAND,IDOK,0);
        if (ui->status_id!=TXT_ERROR_INITIALIZING || !wcsstr(ui->status,L"initializing")) goto done;
        localization_choose(dialog,UI_LANG_ZH_CN); if (!wcsstr(ui->status,L"客户端正在初始化")) goto done;
        localization_choose(dialog,UI_LANG_EN_US); if (!wcsstr(ui->status,L"initializing")) goto done;
        InterlockedExchange(&live_settings_ready,1); SendMessageW(dialog,WM_COMMAND,IDOK,0);
        if (ui->status_id!=TXT_STATUS_SAVED || !wcsstr(ui->status,L"Settings saved and applied.") || setting_enabled(&tcp_only)) goto done;
    }
    ok=1;
done:
    SetFileAttributesW(ui->config,FILE_ATTRIBUTE_NORMAL);
    log_line("Localization %s dialog: translated controls/GDI fit, live switch, pending input preservation, language-only save and failure rollback: %s",
        ui->runtime?"runtime":"launch",ok?"PASS":"FAIL");
    return ok;
}
static int localization_test(const wchar_t *directory) {
    wchar_t config[32768],value[64]; size_t i; int ok=0;
    if (!localization_dpi_policy() || !capture_directory(directory) || !join_path(config,32768,directory,L"LurukaPS-client.ini")) return 0;
    if (ui_language_from_id(MAKELANGID(LANG_CHINESE,SUBLANG_CHINESE_SIMPLIFIED))!=UI_LANG_ZH_CN ||
        ui_language_from_id(MAKELANGID(LANG_CHINESE,SUBLANG_CHINESE_TRADITIONAL))!=UI_LANG_ZH_CN ||
        ui_language_from_id(MAKELANGID(LANG_ENGLISH,SUBLANG_ENGLISH_US))!=UI_LANG_EN_US ||
        ui_language_from_id(MAKELANGID(LANG_JAPANESE,SUBLANG_DEFAULT))!=UI_LANG_EN_US) return 0;
    for (i=1;i<TXT_COUNT;++i) {
        const wchar_t *english=ui_texts[i].en;
        if (!*english || !*ui_texts[i].zh) return 0;
        for (;*english;++english) if (*english>=0x4e00 && *english<=0x9fff) return 0;
    }
    if (!WritePrivateProfileStringW(L"shell",L"api_url",L"http://127.0.0.1:20001",config) ||
        !WritePrivateProfileStringW(L"shell",L"open_id",L"stored-language-account",config) ||
        !WritePrivateProfileStringW(L"shell",L"tcp_only",L"1",config) ||
        !WritePrivateProfileStringW(L"shell",L"capture_messages",L"0",config) ||
        !WritePrivateProfileStringW(L"shell",L"show_debug_server_select",L"1",config) ||
        !WritePrivateProfileStringW(L"shell",L"anti_hx",L"1",config) ||
        !WritePrivateProfileStringW(L"custom",L"keep",L"preserved",config) || !read_config(config) ||
        ui_language_preference_current()!=UI_LANG_AUTO || ui_language_current()!=ui_language_detect()) return 0;
    if (!save_config(config)) return 0;
    GetPrivateProfileStringW(L"shell",L"language",L"",value,64,config); if (wcscmp(value,L"auto")) return 0;
    if (!read_config(config) || ui_language_preference_current()!=UI_LANG_AUTO || ui_language_current()!=ui_language_detect()) return 0;
    log_line("Automatic UI language: Chinese/English mapping, unsupported fallback and auto mode retained on save: PASS");
    localization_dialog_smoke=1;
    if (show_settings_dialog(GetModuleHandleW(NULL),config)!=1 || !read_config(config) || ui_language_current()!=UI_LANG_EN_US) goto done;
    GetPrivateProfileStringW(L"shell",L"language",L"",value,64,config); if (wcscmp(value,L"en-US")) goto done;
    InterlockedExchange(&live_settings_ready,0);
    if (show_settings_dialog_mode(GetModuleHandleW(NULL),config,UI_RUNTIME_PREVIEW)!=1) goto done;
    if (!WritePrivateProfileStringW(L"shell",L"language",L"unsupported-test-language",config) ||
        !read_config(config) || ui_language_preference_current()!=UI_LANG_AUTO || ui_language_current()!=ui_language_detect()) goto done;
    GetPrivateProfileStringW(L"shell",L"language",L"",value,64,config); if (wcscmp(value,L"unsupported-test-language")) goto done;
    ok=save_language_preference(config,UI_LANG_EN_US);
done:
    localization_dialog_smoke=0;
    log_line("Localization: automatic default, manual persistence, complete text catalog and unknown-language fallback without startup blocking: %s",ok?"PASS":"FAIL");
    return ok;
}
