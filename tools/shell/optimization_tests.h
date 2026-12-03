static int pool_test_callback(const void *method) { (void)method; return 99; }
static int hook_pool_test(void) {
    typedef int (*Getter)(const void *);
    const BYTE body[]={0x40,0x53,0x48,0x83,0xec,0x20,0xb8,7,0,0,0,0x48,0x83,0xc4,0x20,0x5b,0xc3};
    BYTE *code=VirtualAlloc(NULL,4096,MEM_RESERVE|MEM_COMMIT,PAGE_EXECUTE_READWRITE),saved[256];
    Patch patches[3]={{0}}; MEMORY_BASIC_INFORMATION first,second,again; size_t i; int ok=0;
    Getter entries[3],original;
    if (!code) goto done;
    for (i=0;i<3;++i) { BYTE *address=code+128*i; memcpy(address,body,sizeof(body)); memcpy(entries+i,&address,sizeof(address)); }
    for (i=0;i<2;++i) {
        Site site={"pool stage one",code+128*i,{0},NULL}; memcpy(site.expected,site.address,16);
        if (!prepare_hook_at(site.address,&site,(const void *)pool_test_callback,i,patches+i)) goto done;
    }
    if (!apply_patches(patches,2) || entries[0](NULL)!=99 || entries[1](NULL)!=99) goto done;
    memcpy(&original,&hook_pages[0],sizeof(original)); if (original(NULL)!=7) goto done;
    if (!VirtualQuery(hook_pages[0],&first,sizeof(first)) || !VirtualQuery(hook_pages[1],&second,sizeof(second)) ||
        first.AllocationBase!=second.AllocationBase || first.BaseAddress!=second.BaseAddress || first.Protect!=PAGE_EXECUTE_READ) goto done;
    memcpy(saved,first.BaseAddress,sizeof(saved));
    { Site site={"pool stage two",code+256,{0},NULL}; memcpy(site.expected,site.address,16);
      if (!prepare_hook_at(site.address,&site,(const void *)pool_test_callback,2,patches+2)) goto done; }
    if (!VirtualQuery(hook_pages[2],&second,sizeof(second)) || !VirtualQuery(hook_pages[0],&again,sizeof(again)) ||
        second.AllocationBase!=first.AllocationBase || second.BaseAddress==first.BaseAddress || second.Protect!=PAGE_READWRITE ||
        again.Protect!=PAGE_EXECUTE_READ || memcmp(saved,first.BaseAddress,sizeof(saved)) || entries[0](NULL)!=99) goto done;
    if (!apply_patches(patches+2,1) || entries[2](NULL)!=99) goto done;
    { Patch invalid=patches[0]; invalid.before[0]^=1;
      if (apply_patches(&invalid,1) || entries[0](NULL)!=99 || entries[2](NULL)!=99) goto done; }
    for (i=0;i<3;++i) if (!write_code(patches[i].address,patches[i].before,patches[i].length)) goto done;
    release_hook_slot(0); release_hook_slot(1);
    if (!VirtualQuery(hook_pages[2],&second,sizeof(second)) || second.State!=MEM_COMMIT || second.Protect!=PAGE_EXECUTE_READ) goto done;
    release_hook_slot(2);
    if (!VirtualQuery(first.AllocationBase,&again,sizeof(again)) || again.State!=MEM_FREE) goto done;
    ok=1;
done:
    if (code) {
        for (i=0;i<3;++i) if (patches[i].length) write_code(patches[i].address,patches[i].before,patches[i].length);
        VirtualFree(code,0,MEM_RELEASE);
    }
    for (i=0;i<3;++i) release_hook_slot(i);
    log_line("Hook pools: shared slots, immutable RX pages across stages, relocated originals, mismatch rejection and final reservation release: %s",ok?"PASS":"FAIL");
    return ok;
}
static HANDLE optimization_capture_entered,optimization_capture_release;
static volatile LONG optimization_capture_threads;
static int optimization_derived_class;
static CaptureTestField optimization_derived_field={"derivedValue",0,L"\"child\""};
static void *optimization_capture_class(void *object) { (void)object; return &optimization_derived_class; }
static void *optimization_capture_parent(void *klass) { return klass==&optimization_derived_class?&capture_test_class:NULL; }
static void *optimization_capture_fields(void *klass,void **iterator) {
    if (klass!=&optimization_derived_class) return capture_test_get_fields(klass,iterator);
    if (*iterator) return NULL;
    *iterator=(void *)1; return &optimization_derived_field;
}
static void *optimization_capture_invoke(const void *method,void *self,void **arguments,void **exception) {
    if (method==capture_methods[CAPTURE_CREATE]) {
        if (InterlockedIncrement(&optimization_capture_threads)==5) SetEvent(optimization_capture_entered);
        if (WaitForSingleObject(optimization_capture_release,5000)!=WAIT_OBJECT_0) ExitProcess(1);
    }
    return capture_test_invoke(method,self,arguments,exception);
}
static DWORD WINAPI optimization_capture_worker(void *unused) {
    CaptureTestMessage message={L"905"}; (void)unused; capture_message(&message,"send",-1); return 0;
}
static int capture_cache_test(const wchar_t *directory) {
    CaptureTestMessage message={L"900"}; const wchar_t *normal=capture_test_fields[8].json; wchar_t *large=NULL;
    HANDLE threads[5]={0}; size_t thread_count=0;
    size_t i; int ok=0;
    if (!capture_directory(directory)) goto done;
    rt.invoke=capture_test_invoke; rt.gc_new=capture_test_gc_new; rt.gc_target=capture_test_gc_target; rt.gc_free=capture_test_gc_free;
    rt.string_length=capture_test_length; rt.string_chars=capture_test_chars; object_class=optimization_capture_class;
    rt.field_value=capture_test_field_value; capture_msgid_field=capture_test_fields+2;
    capture_fields=optimization_capture_fields; capture_parent=optimization_capture_parent; capture_field_name=capture_test_name;
    capture_field_flags=capture_test_flags; capture_field_object=capture_test_value; capture_message_class=&capture_test_class;
    for (i=0;i<CAPTURE_METHOD_COUNT;++i) capture_methods[i]=(void *)(i+1);
    capture_settings_root=rt.gc_new(&capture_test_settings,1); capture_messages=1;
    if (!open_protocol_capture(directory,NULL)) goto done;
    capture_message(&message,"send",-1);
    if (capture_failed || !capture_field_cache_bytes || !capture_scratch[0].line.capacity) goto done;
    message.id=L"901"; capture_message(&message,"send",-1);
    AcquireSRWLockExclusive(&capture_session_lock); release_capture_resources(); capture_field_cache_bytes=CAPTURE_FIELD_CACHE_LIMIT;
    ReleaseSRWLockExclusive(&capture_session_lock);
    message.id=L"902"; capture_message(&message,"send",-1);
    capture_field_cache_bytes=0;
    large=malloc(131075*sizeof(wchar_t)); if (!large) goto done;
    large[0]=L'"'; for (i=1;i<=131072;++i) large[i]=L'x'; large[131073]=L'"'; large[131074]=0;
    capture_test_fields[8].json=large; message.id=L"903"; capture_message(&message,"send",-1);
    if (capture_failed || capture_scratch[0].line.capacity) goto done;
    capture_test_fields[8].json=normal; message.id=L"904"; capture_message(&message,"send",-1);
    if (capture_failed || capture_test_errors || capture_field_cache_bytes>CAPTURE_FIELD_CACHE_LIMIT) goto done;
    optimization_capture_entered=CreateEventW(NULL,TRUE,FALSE,NULL); optimization_capture_release=CreateEventW(NULL,TRUE,FALSE,NULL);
    if (!optimization_capture_entered || !optimization_capture_release) goto done;
    rt.invoke=optimization_capture_invoke;
    for (thread_count=0;thread_count<5;++thread_count) {
        threads[thread_count]=CreateThread(NULL,0,optimization_capture_worker,NULL,0,NULL);
        if (!threads[thread_count]) goto done;
    }
    if (WaitForSingleObject(optimization_capture_entered,3000)!=WAIT_OBJECT_0) goto done;
    for (i=0;i<CAPTURE_SCRATCH_COUNT;++i) if (!capture_scratch[i].busy) goto done;
    SetEvent(optimization_capture_release);
    if (WaitForMultipleObjects(5,threads,TRUE,5000)!=WAIT_OBJECT_0 || capture_failed || capture_test_errors) goto done;
    close_protocol_capture();
    if (capture_field_cache_bytes) goto done;
    for (i=0;i<CAPTURE_SCRATCH_COUNT;++i) if (capture_scratch[i].busy || capture_scratch[i].line.text) goto done;
    ok=1;
done:
    if (optimization_capture_release) SetEvent(optimization_capture_release);
    for (i=0;i<thread_count;++i) if (threads[i]) {
        if (WaitForSingleObject(threads[i],5000)!=WAIT_OBJECT_0) ExitProcess(1);
        CloseHandle(threads[i]);
    }
    if (optimization_capture_entered) CloseHandle(optimization_capture_entered);
    if (optimization_capture_release) CloseHandle(optimization_capture_release);
    close_protocol_capture(); capture_test_fields[8].json=normal; free(large);
    if (capture_settings_root) rt.gc_free(capture_settings_root);
    capture_settings_root=0;
    for (i=1;i<256;++i) if (capture_test_roots[i]) ok=0;
    log_line("Capture cache: current pooled values, bounded-cache fallback, oversized buffer release, five concurrent snapshots and complete close cleanup: %s",ok?"PASS":"FAIL");
    return ok;
}
static int optimization_wait_status(HWND window,TextId expected) {
    DWORD started=GetTickCount();
    do { if ((TextId)SendMessageW(window,UI_QUERY_RUNTIME,0,0)==expected) return 1; Sleep(1); } while (GetTickCount()-started<3000);
    return 0;
}
static int runtime_notifications_test(const wchar_t *directory) {
    wchar_t config[32768]; HWND window; int ok=0,i;
    if (!capture_directory(directory) || !join_path(config,32768,directory,L"LurukaPS-client.ini") || !read_config(config)) goto done;
    runtime_controls_enabled=1; live_settings_ready=0; capture_messages=capture_failed=0;
    if (!start_runtime_settings_window(config) || WaitForSingleObject(runtime_window_created,5000)!=WAIT_OBJECT_0) goto done;
    window=(HWND)InterlockedCompareExchangePointer(&runtime_window,NULL,NULL);
    if (!window || !IsIconic(window) || !optimization_wait_status(window,TXT_STATUS_WAITING) ||
        IsWindowEnabled(GetDlgItem(window,IDOK)) || KillTimer(window,2)) goto done;
    InterlockedExchange(&live_settings_ready,1); notify_runtime_status();
    if (!optimization_wait_status(window,TXT_STATUS_READY) || !IsWindowEnabled(GetDlgItem(window,IDOK))) goto done;
    /* Simulate a rejected post: a dirty flag plus an unrelated queued message
     * must still update state without a retry timer. */
    capture_messages=1; InterlockedExchange(&capture_failed,1);
    InterlockedExchange(&runtime_status_pending,1); PostMessageW(window,WM_NULL,0,0);
    if (!optimization_wait_status(window,TXT_STATUS_CAPTURE_ERROR)) goto done;
    for (i=0;i<1000;++i) notify_runtime_status();
    if (!optimization_wait_status(window,TXT_STATUS_CAPTURE_ERROR)) goto done;
    capture_messages=0; InterlockedExchange(&capture_failed,0); notify_runtime_status();
    SendMessageW(window,WM_NULL,0,0);
    InterlockedExchange(&live_settings_ready,0); notify_runtime_status();
    if (!optimization_wait_status(window,TXT_STATUS_WAITING) || IsWindowEnabled(GetDlgItem(window,IDOK))) goto done;
    ok=IsIconic(window);
done:
    stop_runtime_settings_window(); notify_runtime_status();
    log_line("Runtime notifications: immediate minimized UI, no polling timer, ready/error transitions, coalesced bursts and shutdown: %s",ok?"PASS":"FAIL");
    return ok;
}
