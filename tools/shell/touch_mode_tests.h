static int touch_test_calls,touch_test_fail,touch_test_arguments_ok;
static int touch_test_lua_calls,touch_test_lua_fail,touch_test_allocation_fail;
static int touch_test_context_calls,touch_test_context_fail;
static void *touch_test_string(const uint16_t *text,int32_t length) {
    if (length!=(int32_t)(sizeof(touch_mode_script)/sizeof(touch_mode_script[0])-1) ||
        memcmp(text,touch_mode_script,(size_t)length*2)) touch_test_arguments_ok=0;
    return touch_test_allocation_fail?NULL:(void *)5;
}
static void *touch_test_invoke(const void *method,void *self,void **arguments,void **exception) {
    const int32_t expected[]={42,42,21}; int index;
    if (method==(void *)6) {
        ++touch_test_context_calls;
        if (self || !arguments || !arguments[0] || *(int32_t *)arguments[0]!=21) touch_test_arguments_ok=0;
        *exception=touch_test_context_fail?(void *)1:NULL; return NULL;
    }
    if (method==(void *)4) {
        ++touch_test_lua_calls;
        if (self || !arguments || arguments[0]!=(void *)5 || !touch_test_context_calls) touch_test_arguments_ok=0;
        *exception=touch_test_lua_fail?(void *)1:NULL; return NULL;
    }
    index=touch_test_calls++;
    if (index>=3 || self || method!=(void *)(uintptr_t)(index+1) || !arguments ||
        !arguments[0] || *(int32_t *)arguments[0]!=expected[index]) touch_test_arguments_ok=0;
    *exception=touch_test_fail==index+1?(void *)1:NULL; return NULL;
}
static int touch_mode_test(const wchar_t *directory) {
    wchar_t config[32768],saved[16]; LiveSettings next; size_t i; int ok=0;
    if (!capture_directory(directory) || !join_path(config,32768,directory,L"LurukaPS-client.ini") ||
        !read_config(config) || touch_mode) goto done;
    rt.invoke=NULL;
    if (!prepare_touch_mode() || !finish_touch_mode() || !apply_touch_platforms(21,42)) goto done;
    for (i=SITE_TouchMultiPlatform;i<=SITE_TouchUIContext;++i)
        if (site_enabled(i) || bootstrap_required(i)) goto done;
    if (!WritePrivateProfileStringW(L"shell",L"touch_mode",L"invalid",config) || read_config(config) ||
        !WritePrivateProfileStringW(L"shell",L"touch_mode",L"1",config) || !read_config(config) || touch_mode!=1) goto done;
    for (i=SITE_TouchMultiPlatform;i<=SITE_TouchUIContext;++i) {
        if (!site_enabled(i) || !binding_only_site(i) || bootstrap_required(i)) goto done;
        sites[i].method=(void *)(uintptr_t)(i-SITE_TouchMultiPlatform+1);
    }
    rt.invoke=touch_test_invoke; touch_test_arguments_ok=1;
    if (!apply_touch_platforms(21,42) || touch_test_calls!=3 || !touch_test_arguments_ok) goto done;
    touch_test_calls=0; touch_test_fail=2;
    if (apply_touch_platforms(21,42) || touch_test_calls!=2 || !touch_test_arguments_ok) goto done;
    touch_test_calls=0; touch_test_fail=0; sites[SITE_TouchMultiPlatform].method=NULL;
    if (apply_touch_platforms(21,42) || touch_test_calls) goto done;
    string_new=touch_test_string; sites[SITE_LuaDoString].method=(void *)4; sites[SITE_TouchUIContext].method=(void *)6;
    if (!finish_touch_mode() || touch_test_lua_calls!=1 || touch_test_context_calls!=1 || !touch_test_arguments_ok) goto done;
    touch_test_lua_fail=1;
    if (finish_touch_mode() || touch_test_lua_calls!=2 || touch_test_context_calls!=2 || !touch_test_arguments_ok) goto done;
    touch_test_context_fail=1;
    if (finish_touch_mode() || touch_test_lua_calls!=2 || touch_test_context_calls!=3) goto done;
    touch_test_context_fail=0;
    touch_test_allocation_fail=1;
    if (finish_touch_mode() || touch_test_lua_calls!=2 || touch_test_context_calls!=4) goto done;
    wcscpy(selected_open_id,L"touch-test");
    if (!save_config(config) || !save_language_preference(config,UI_LANG_EN_US)) goto done;
    snapshot_live_settings(&next); next.tcp=!next.tcp; InterlockedExchange(&live_settings_ready,1);
    if (apply_live_settings(config,directory,&next)) goto done;
    GetPrivateProfileStringW(L"shell",L"touch_mode",L"",saved,16,config);
    if (wcscmp(saved,L"1") || touch_mode!=1 || !read_config(config) || touch_mode!=1) goto done;
    if (!WritePrivateProfileStringW(L"shell",L"touch_mode",L"0",config) || !read_config(config) || touch_mode) goto done;
    ok=prepare_touch_mode() && finish_touch_mode() && !touch_test_calls;
done:
    log_line("Touch mode: disabled bypass, strict INI roundtrip, startup-only persistence, semantic hook gates, managed setter order/arguments and exception stop: %s",ok?"PASS":"FAIL");
    return ok;
}
