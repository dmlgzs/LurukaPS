static int live_test_camera_calls,live_test_npc_calls,live_test_clear_calls,live_test_arguments_ok=1;
static void live_test_clear(void *self,const void *method) {
    ++live_test_clear_calls; live_test_arguments_ok&=self==(void *)1 && method==(void *)8;
}
static BYTE live_test_bool(const void *method) { return method==(void *)7; }
static void live_test_camera(void *a,void *b,void *c,const void *d,const void *e,const void *f) {
    ++live_test_camera_calls;
    live_test_arguments_ok&=a==(void *)1 && b==(void *)2 && c==(void *)3 && d==(void *)4 && e==(void *)5 && f==(void *)6;
}
static void live_test_npc(void *a,const void *b,const void *c,void *d,const void *e) {
    ++live_test_npc_calls;
    live_test_arguments_ok&=a==(void *)1 && b==(void *)2 && c==(void *)3 && d==(void *)4 && e==(void *)5;
}
static int live_hook_test(void) {
    BYTE body[32]={0x48,0x83,0xec,0x28,0x80,0x3d,117,0,0,0,0,0x0f,0x95,0xc0,0x48,0x83,0xc4,0x28,0xc3};
    BYTE *page=VirtualAlloc(NULL,4096,MEM_RESERVE|MEM_COMMIT,PAGE_EXECUTE_READWRITE),installed[16];
    Site site={"live RIP-relative static getter",NULL,{0},NULL}; Patch patch; LiveBoolFn entry; int ok=0;
    if (!page || !write_code(page,body,sizeof(body))) goto done;
    page[128]=1; memcpy(site.expected,page,16);
    if (!prepare_hook_at(page,&site,(const void *)live_info_tls,25,&patch) || patch.length!=11) goto done;
    memcpy(&live_info_tls_original,&hook_pages[25],sizeof(live_info_tls_original)); memcpy(&entry,&page,sizeof(entry));
    if (!apply_patches(&patch,1)) goto done;
    memcpy(installed,page,16);
    InterlockedExchange(&tcp_only,0); if (entry((void *)7)!=1) goto done;
    InterlockedExchange(&tcp_only,1); if (entry((void *)7)!=0) goto done;
    page[128]=0; InterlockedExchange(&tcp_only,0); if (entry((void *)7)!=0 || memcmp(installed,page,16)) goto done;
    live_info_tls_original=live_info_kcp_original=live_net_kcp_original=live_net_ssl_original=live_test_bool;
    if (!live_info_tls((void *)7) || !live_info_kcp((void *)7) || !live_net_kcp((void *)7) || !live_net_ssl((void *)7)) goto done;
    InterlockedExchange(&tcp_only,1);
    if (live_info_tls((void *)7) || live_info_kcp((void *)7) || live_net_kcp((void *)7) || live_net_ssl((void *)7)) goto done;
    live_camera_fade_original=live_test_camera; live_npc_fade_original=live_test_npc;
    live_camera_clear=live_test_clear; sites[SITE_CameraClear].method=(void *)8;
    InterlockedExchange(&camera_fade,1);
    live_camera_fade((void *)1,(void *)2,(void *)3,(void *)4,(void *)5,(void *)6);
    live_npc_fade((void *)1,(void *)2,(void *)3,(void *)4,(void *)5);
    if (live_test_camera_calls || live_test_npc_calls) goto done;
    InterlockedExchange(&camera_fade,0);
    live_camera_fade((void *)1,(void *)2,(void *)3,(void *)4,(void *)5,(void *)6);
    live_npc_fade((void *)1,(void *)2,(void *)3,(void *)4,(void *)5);
    ok=live_test_camera_calls==1 && live_test_npc_calls==1 && live_test_clear_calls==2 && live_test_arguments_ok;
done:
    if (hook_pages[25]) { VirtualFree(hook_pages[25],0,MEM_RELEASE); hook_pages[25]=NULL; }
    if (page) VirtualFree(page,0,MEM_RELEASE);
    log_line("Live hooks: relocated RIP cmp, reversible four transport getters, camera/NPC argument forwarding and unchanged code after toggles: %s",ok?"PASS":"FAIL");
    return ok;
}
static HANDLE live_test_entered,live_test_release,live_test_commit_started;
static int live_test_pause;
static void *live_test_invoke(const void *method,void *self,void **args,void **exception) {
    if (live_test_pause && method==capture_methods[CAPTURE_CREATE]) {
        SetEvent(live_test_entered);
        if (WaitForSingleObject(live_test_release,5000)!=WAIT_OBJECT_0) ExitProcess(1);
    }
    return capture_test_invoke(method,self,args,exception);
}
static DWORD WINAPI live_test_capture_worker(void *unused) {
    CaptureTestMessage message={L"777"}; (void)unused; capture_message(&message,"send",-1); return 0;
}
typedef struct { const wchar_t *path,*directory; LiveSettings next; const wchar_t *failure; } LiveTestCommit;
static DWORD WINAPI live_test_commit_worker(void *value) {
    LiveTestCommit *commit=value; SetEvent(live_test_commit_started);
    commit->failure=apply_live_settings(commit->path,commit->directory,&commit->next); return commit->failure?1:0;
}
static int live_values_equal(const LiveSettings *a,const LiveSettings *b) {
    return a->tcp==b->tcp && a->capture==b->capture && a->api==b->api && a->fade==b->fade && !wcscmp(a->open_id,b->open_id);
}
static int live_settings_test(const wchar_t *directory) {
    wchar_t config[32768]={0},saved[129],routed[4096]; LiveSettings before,next,after; size_t i;
    const wchar_t *url=L"https://example.test/version/client/v1_0/patch";
    HANDLE snapshot_thread=NULL,commit_thread=NULL; DWORD code=1; LiveTestCommit commit; int ok=0;
    BYTE login[96]={0},user[48]={0}; void *klass=(void *)1,*user_pointer=user;
    if (!live_hook_test() || !capture_directory(directory) || !join_path(config,32768,directory,L"LurukaPS-client.ini") || !read_config(config)) goto done;
    InterlockedExchange(&tcp_only,0); InterlockedExchange(&camera_fade,0); InterlockedExchange(&redirect_api,0);
    InterlockedExchange(&capture_messages,0); wcscpy(selected_open_id,L"live-before");
    if (!WritePrivateProfileStringW(L"custom",L"keep",L"unchanged",config) || !save_config(config)) goto done;
    runtime_controls_enabled=1; snapshot_live_settings(&before); next=before;
    next.tcp=next.api=next.fade=next.capture=1; wcscpy(next.open_id,L"live-after");
    if (!site_enabled(SITE_NetKcp) || !site_enabled(SITE_CameraFade) || !site_enabled(SITE_CapturePack) || !site_enabled(SITE_BestSend)) goto done;
    if (!apply_live_settings(config,directory,&next)) goto done; /* Initializing: no save/publication. */
    snapshot_live_settings(&after); if (!live_values_equal(&before,&after)) goto done;
    InterlockedExchange(&live_settings_ready,1);
    if (apply_live_settings(config,directory,&next) || rewrite_discovery(url,wcslen(url),routed,4096)!=1) goto done;
    GetPrivateProfileStringW(L"custom",L"keep",L"",saved,129,config); if (wcscmp(saved,L"unchanged")) goto done;
    GetPrivateProfileStringW(L"shell",L"open_id",L"",saved,129,config); if (wcscmp(saved,L"live-after")) goto done;
    /* The next login callback obtains the published identity, with GC field assignment. */
    memcpy(login,&klass,8); klass=(void *)2; memcpy(user,&klass,8); memcpy(login+test_info_offset,&user_pointer,8);
    object_class=identity_test_class; class_name=identity_test_name; class_namespace=identity_test_namespace;
    class_field=identity_test_field; field_offset=identity_test_offset; write_barrier=identity_test_barrier; string_new=identity_test_new;
    rt.field_value=identity_test_value; rt.field_type=identity_test_type; rt.type_name=test_type_name; rt.free_memory=free; rt.object_size=identity_test_size;
    if (!fill_login_identity(login) || wcscmp(identity_test_string,L"live-after")) goto done;
    rt.invoke=live_test_invoke; rt.gc_new=capture_test_gc_new; rt.gc_target=capture_test_gc_target; rt.gc_free=capture_test_gc_free;
    rt.string_length=capture_test_length; rt.string_chars=capture_test_chars; object_class=capture_test_get_class;
    rt.field_value=capture_test_field_value; capture_msgid_field=capture_test_fields+2;
    capture_fields=capture_test_get_fields; capture_parent=capture_test_parent; capture_field_name=capture_test_name;
    capture_field_flags=capture_test_flags; capture_field_object=capture_test_value; capture_message_class=&capture_test_class;
    for (i=0;i<CAPTURE_METHOD_COUNT;++i) capture_methods[i]=(void *)(i+1);
    capture_settings_root=rt.gc_new(&capture_test_settings,1);
    live_test_entered=CreateEventW(NULL,TRUE,FALSE,NULL); live_test_release=CreateEventW(NULL,TRUE,FALSE,NULL);
    live_test_commit_started=CreateEventW(NULL,TRUE,FALSE,NULL);
    if (!capture_settings_root || !live_test_entered || !live_test_release || !live_test_commit_started) goto done;
    live_test_pause=1; snapshot_thread=CreateThread(NULL,0,live_test_capture_worker,NULL,0,NULL);
    if (!snapshot_thread || WaitForSingleObject(live_test_entered,3000)!=WAIT_OBJECT_0) goto done;
    next.tcp=next.api=next.fade=next.capture=0; wcscpy(next.open_id,L"live-next-login");
    commit=(LiveTestCommit){config,directory,next,NULL}; commit_thread=CreateThread(NULL,0,live_test_commit_worker,&commit,0,NULL);
    if (!commit_thread || WaitForSingleObject(live_test_commit_started,3000)!=WAIT_OBJECT_0 ||
        WaitForSingleObject(commit_thread,50)!=WAIT_TIMEOUT) goto done;
    SetEvent(live_test_release);
    if (WaitForSingleObject(snapshot_thread,3000)!=WAIT_OBJECT_0 || WaitForSingleObject(commit_thread,3000)!=WAIT_OBJECT_0 ||
        !GetExitCodeThread(commit_thread,&code) || code || capture_file!=INVALID_HANDLE_VALUE || setting_enabled(&capture_messages)) goto done;
    live_test_pause=0;
    if (rewrite_discovery(url,wcslen(url),routed,4096)!=0) goto done;
    next.capture=1;
    if (apply_live_settings(config,directory,&next)) goto done;
    { CaptureTestMessage message={L"778"}; capture_message(&message,"send",-1); }
    if (capture_failed || capture_test_errors) goto done;
    next.capture=0; if (apply_live_settings(config,directory,&next)) goto done;
    snapshot_live_settings(&before); next=before; next.tcp=next.api=next.fade=1; wcscpy(next.open_id,L"not-published");
    if (!SetFileAttributesW(config,FILE_ATTRIBUTE_READONLY)) goto done;
    if (!apply_live_settings(config,directory,&next)) goto done;
    SetFileAttributesW(config,FILE_ATTRIBUTE_NORMAL); snapshot_live_settings(&after);
    if (!live_values_equal(&before,&after)) goto done;
    GetPrivateProfileStringW(L"shell",L"open_id",L"",saved,129,config); if (wcscmp(saved,before.open_id)) goto done;
    next=before; next.capture=1;
    if (!apply_live_settings(config,config,&next)) goto done; /* A file cannot be a capture directory. */
    snapshot_live_settings(&after); if (!live_values_equal(&before,&after)) goto done;
    next=before; wcscpy(next.open_id,L"other-account"); local_account=0;
    if (!apply_live_settings(config,directory,&next)) goto done;
    local_account=1; wcscpy(next.open_id,L" invalid "); if (!apply_live_settings(config,directory,&next)) goto done;
    next=before; wcscpy(next.open_id,L"live-\xd83d\xde00");
    if (apply_live_settings(config,directory,&next)) goto done;
    GetPrivateProfileStringW(L"shell",L"open_id",L"",saved,129,config); if (wcscmp(saved,next.open_id)) goto done;
    ok=1;
done:
    if (live_test_release) SetEvent(live_test_release);
    if (snapshot_thread) { if (WaitForSingleObject(snapshot_thread,5000)!=WAIT_OBJECT_0) ExitProcess(1); CloseHandle(snapshot_thread); }
    if (commit_thread) { if (WaitForSingleObject(commit_thread,5000)!=WAIT_OBJECT_0) ExitProcess(1); CloseHandle(commit_thread); }
    if (live_test_entered) CloseHandle(live_test_entered);
    if (live_test_release) CloseHandle(live_test_release);
    if (live_test_commit_started) CloseHandle(live_test_commit_started);
    if (config[0]) SetFileAttributesW(config,FILE_ATTRIBUTE_NORMAL);
    close_protocol_capture();
    if (capture_settings_root) rt.gc_free(capture_settings_root);
    capture_settings_root=0;
    log_line("Live settings: initially-off hooks, INI preservation, URL toggle, next-login identity, capture close during snapshot/resume, failed-save/open rollback and original-SDK account lock: %s",ok?"PASS":"FAIL");
    return ok;
}
static int live_ui_smoke_test(const wchar_t *directory) {
    wchar_t config[32768]; int ok=0; HWND game=NULL,unrelated=NULL,settings;
    WNDCLASSW klass={0}; HINSTANCE instance=GetModuleHandleW(NULL); ATOM registered=0;
    if (!capture_directory(directory) || !join_path(config,32768,directory,L"LurukaPS-client.ini") || !read_config(config)) return 0;
    wcscpy(selected_open_id,L"live-ui-before");
    if (!save_config(config)) return 0;
    runtime_controls_enabled=1; runtime_dialog_smoke=1; InterlockedExchange(&live_settings_ready,0);
    runtime_gate_checked=CreateEventW(NULL,FALSE,FALSE,NULL); runtime_smoke_continue=CreateEventW(NULL,TRUE,FALSE,NULL);
    runtime_smoke_complete=CreateEventW(NULL,TRUE,FALSE,NULL);
    if (!runtime_gate_checked || !runtime_smoke_continue || !runtime_smoke_complete) goto done;
    /* Thread startup must return without waiting for UnityMain to create its
     * window; stopping before that happens must not create a settings window. */
    if (!start_runtime_settings_window(config)) goto done;
    if (WaitForSingleObject(runtime_gate_checked,2000)!=WAIT_OBJECT_0 ||
        WaitForSingleObject(runtime_window_created,0)!=WAIT_TIMEOUT || runtime_window) goto done;
    stop_runtime_settings_window();
    klass.lpfnWndProc=DefWindowProcW; klass.hInstance=instance; klass.lpszClassName=L"UnityWndClass";
    registered=RegisterClassW(&klass); if (!registered) goto done;
    game=CreateWindowExW(0,L"UnityWndClass",L"Synthetic render window",WS_OVERLAPPEDWINDOW,0,0,200,120,NULL,NULL,instance,NULL);
    unrelated=CreateWindowExW(0,L"STATIC",L"Unrelated shell window",WS_OVERLAPPEDWINDOW,0,0,200,120,NULL,NULL,instance,NULL);
    if (!game || !unrelated) goto done;
    ShowWindow(unrelated,SW_SHOWNOACTIVATE); ShowWindow(game,SW_SHOWNOACTIVATE);
    ResetEvent(runtime_gate_checked);
    if (!start_runtime_settings_window(config) || WaitForSingleObject(runtime_gate_checked,2000)!=WAIT_OBJECT_0 ||
        WaitForSingleObject(runtime_window_created,0)!=WAIT_TIMEOUT) goto done; /* Visible render window, not initialized. */
    ShowWindow(game,SW_HIDE); InterlockedExchange(&live_settings_ready,1); ResetEvent(runtime_gate_checked);
    if (WaitForSingleObject(runtime_gate_checked,2000)!=WAIT_OBJECT_0 ||
        WaitForSingleObject(runtime_window_created,0)!=WAIT_TIMEOUT) goto done; /* Initialized, only unrelated window visible. */
    ShowWindow(game,SW_SHOWNOACTIVATE);
    if (WaitForSingleObject(runtime_window_created,5000)!=WAIT_OBJECT_0) goto done;
    settings=(HWND)InterlockedCompareExchangePointer(&runtime_window,NULL,NULL);
    if (!settings || !IsWindowVisible(settings) || !IsIconic(settings) || GetForegroundWindow()==settings ||
        GetWindow(settings,GW_OWNER) || !(GetWindowLongPtrW(settings,GWL_EXSTYLE)&WS_EX_APPWINDOW)) goto done;
    SetEvent(runtime_smoke_continue);
    if (WaitForSingleObject(runtime_smoke_complete,5000)!=WAIT_OBJECT_0 || !IsWindow(settings)) goto done;
    stop_runtime_settings_window();
    ok=!IsWindow(settings) && !runtime_window;
done:
    stop_runtime_settings_window(); close_protocol_capture();
    if (game) DestroyWindow(game);
    if (unrelated) DestroyWindow(unrelated);
    if (registered) UnregisterClassW(L"UnityWndClass",instance);
    if (runtime_gate_checked) CloseHandle(runtime_gate_checked);
    if (runtime_smoke_continue) CloseHandle(runtime_smoke_continue);
    if (runtime_smoke_complete) CloseHandle(runtime_smoke_complete);
    runtime_gate_checked=runtime_smoke_continue=runtime_smoke_complete=NULL;
    log_line("Runtime settings startup: asynchronous wait, early-stop cleanup, visible Unity window plus initialization, minimized without activation: %s",ok?"PASS":"FAIL");
    log_line("Live settings UI: independent thread, initialization gate, locked launch-only controls, five edits, save confirmation and minimize/restore: %s",ok?"PASS":"FAIL");
    return ok;
}
