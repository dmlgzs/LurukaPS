/* Native field model: initialization may bypass the property writer, and later
 * property writes must remain pinned. No managed runtime or asset is loaded. */
static BYTE anti_hx_test_value;
static int anti_hx_test_initializations,anti_hx_test_writes,anti_hx_test_failed;
static void anti_hx_test_init(void *self,const void *method) {
    if (self!=(void *)61 || method!=(const void *)62) anti_hx_test_failed=1;
    ++anti_hx_test_initializations; anti_hx_test_value=0;
}
static void anti_hx_test_set(BYTE value,const void *method) {
    if (method!=(const void *)63) anti_hx_test_failed=1;
    ++anti_hx_test_writes; anti_hx_test_value=value;
}
static int anti_hx_self_test(void) {
    wchar_t directory[MAX_PATH],config[MAX_PATH]={0},saved[16]; int ok=0,preference=anti_hx;
    AntiHXInitFn original_init=anti_hx_init_original; AntiHXSetFn original_set=anti_hx_set_original;
    const void *method=sites[SITE_AntiHXSet].method; LONG notified=anti_hx_notified;
    DWORD length=GetTempPathW(MAX_PATH,directory);
    if (!length || length>=MAX_PATH || !GetTempFileNameW(directory,L"lhx",0,config)) goto done;
    if (!read_config(config) || anti_hx || site_enabled(SITE_AntiHXInit) || site_enabled(SITE_AntiHXSet)) goto done;
    if (!WritePrivateProfileStringW(L"shell",L"anti_hx",L"1",config) || !read_config(config) || !anti_hx || !save_config(config)) goto done;
    GetPrivateProfileStringW(L"shell",L"anti_hx",L"",saved,16,config); if (wcscmp(saved,L"1")) goto done;
    if (!site_enabled(SITE_AntiHXInit) || !site_enabled(SITE_AntiHXSet) || binding_only_site(SITE_AntiHXInit) ||
        binding_only_site(SITE_AntiHXSet) || bootstrap_required(SITE_AntiHXInit) || bootstrap_required(SITE_AntiHXSet)) goto done;
    anti_hx_init_original=anti_hx_test_init; anti_hx_set_original=anti_hx_test_set;
    sites[SITE_AntiHXSet].method=(const void *)63;
    anti_hx_notified=0; anti_hx_test_initializations=anti_hx_test_writes=anti_hx_test_failed=0;
    anti_hx_init((void *)61,(const void *)62);
    if (!anti_hx_test_value || anti_hx_test_initializations!=1 || anti_hx_test_writes!=1) goto done;
    anti_hx_set(0,(const void *)63); if (!anti_hx_test_value) goto done;
    anti_hx_set(1,(const void *)63); if (!anti_hx_test_value) goto done;
    anti_hx_init((void *)61,(const void *)62);
    if (!anti_hx_test_value || anti_hx_test_initializations!=2 || anti_hx_test_writes!=4 || anti_hx_notified!=1) goto done;
    if (!WritePrivateProfileStringW(L"shell",L"anti_hx",L"0",config) || !read_config(config) || anti_hx || !save_config(config)) goto done;
    GetPrivateProfileStringW(L"shell",L"anti_hx",L"",saved,16,config); if (wcscmp(saved,L"0")) goto done;
    anti_hx_init((void *)61,(const void *)62);
    if (anti_hx_test_value || anti_hx_test_initializations!=3 || anti_hx_test_writes!=4) goto done;
    anti_hx_set(1,(const void *)63); if (!anti_hx_test_value) goto done;
    anti_hx_set(0,(const void *)63); if (anti_hx_test_value || anti_hx_test_failed) goto done;
    if (!WritePrivateProfileStringW(L"shell",L"anti_hx",L"invalid",config) || read_config(config)) goto done;
    ok=1;
done:
    if (*config) DeleteFileW(config);
    anti_hx=preference; anti_hx_notified=notified;
    anti_hx_init_original=original_init; anti_hx_set_original=original_set; sites[SITE_AntiHXSet].method=method;
    log_line("AntiHX: default off, persisted on/off, original init retained, backing value true after init, later false writes clamped and disabled passthrough: %s",ok?"PASS":"FAIL");
    return ok;
}
