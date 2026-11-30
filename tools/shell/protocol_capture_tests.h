/* Synthetic IL2CPP boundaries test hook timing, field enumeration, GC lifetimes,
 * ABI preservation and actual concurrent JSONL writes without loading Unity.
 * Recursive Newtonsoft/base64 semantics are checked separately with Newtonsoft.
 */
typedef struct { const char *name; uint32_t flags; const wchar_t *json; } CaptureTestField;
typedef struct { const wchar_t *id; } CaptureTestMessage;
static CaptureTestField capture_test_fields[]={
    {"s_queue",0x10,L"must-not-read"},{"s_lockObject",0x10,L"must-not-read"},
    {"<msgId>k__BackingField",0,NULL},{"crc16",0,L"0"},{"errorId",0,L"0"},
    {"seqNo",0,L"4294967295"},{"playerId",0,L"0"},{"bytes",0,L"\"AAH/\""},
    {"protoData",0,L"{\"nested\":{\"items\":[{\"text\":\"中文\\nline\\r\\n\\\"\\\\\",\"blob\":\"AAH/\"}],\"id\":18446744073709551615}}"},
    {"pushSeq",0,L"0"},{"isMask",0,L"false"},{"<callback>k__BackingField",0,L"must-not-read"},
    {"nullable",0,NULL}
};
static void *capture_test_roots[256];
static int capture_test_class,capture_test_serializer,capture_test_settings;
static LONG capture_test_errors,capture_test_forwards;
static LONG capture_test_serializations;
static int capture_test_throw;
static uint32_t capture_test_gc_new(void *value,BYTE pinned) {
    size_t i;
    if (!pinned) InterlockedIncrement(&capture_test_errors);
    for (i=1;i<256;++i) if (!InterlockedCompareExchangePointer(capture_test_roots+i,value,NULL)) return (uint32_t)i;
    return 0;
}
static void *capture_test_gc_target(uint32_t root) { return root<256?capture_test_roots[root]:NULL; }
static void capture_test_gc_free(uint32_t root) {
    if (!root || root>=256 || !InterlockedExchangePointer(capture_test_roots+root,NULL)) InterlockedIncrement(&capture_test_errors);
}
static void *capture_test_get_class(void *object) { (void)object; return &capture_test_class; }
static void *capture_test_parent(void *klass) { (void)klass; return NULL; }
static void *capture_test_get_fields(void *klass,void **iterator) {
    size_t index=(size_t)*iterator; (void)klass;
    if (index>=sizeof(capture_test_fields)/sizeof(capture_test_fields[0])) return NULL;
    *iterator=(void *)(index+1); return capture_test_fields+index;
}
static const char *capture_test_name(void *field) { return ((CaptureTestField *)field)->name; }
static uint32_t capture_test_flags(void *field) { return ((CaptureTestField *)field)->flags; }
static void *capture_test_value(void *field,void *object) {
    CaptureTestField *item=field;
    if ((item->flags&0x10) || strstr(item->name,"callback")) InterlockedIncrement(&capture_test_errors);
    return field==capture_test_fields+2?(void *)((CaptureTestMessage *)object)->id:(void *)item->json;
}
static void capture_test_field_value(void *object,void *field,void *out) {
    if (field!=capture_test_fields+2) InterlockedIncrement(&capture_test_errors);
    *(uint16_t *)out=(uint16_t)wcstoul(((CaptureTestMessage *)object)->id,NULL,10);
}
static int32_t capture_test_length(void *text) { return (int32_t)wcslen(text); }
static const uint16_t *capture_test_chars(void *text) { return text; }
static void *capture_test_invoke(const void *method,void *self,void **args,void **exception) {
    *exception=NULL;
    if (method==capture_methods[CAPTURE_CREATE]) {
        InterlockedIncrement(&capture_test_serializations);
        if (self || args[0]!=&capture_test_settings) InterlockedIncrement(&capture_test_errors);
        return &capture_test_serializer;
    }
    if (method==capture_methods[CAPTURE_TOKEN]) {
        if (capture_test_throw) { *exception=&capture_test_settings; return NULL; }
        if (self || args[1]!=&capture_test_serializer) InterlockedIncrement(&capture_test_errors);
        return args[0];
    }
    if (method==capture_methods[CAPTURE_TEXT]) {
        if (*(int32_t *)args[0] || args[1]) InterlockedIncrement(&capture_test_errors);
        return self;
    }
    InterlockedIncrement(&capture_test_errors); return NULL;
}
static void capture_test_pack_original(void *self,void *message,int32_t *length,void **data,const void *method) {
    if (self!=(void *)11 || method!=(void *)12 || GetLastError()!=0x1234) InterlockedIncrement(&capture_test_errors);
    ((CaptureTestMessage *)message)->id=L"999"; *length=71; *data=(void *)13;
    InterlockedIncrement(&capture_test_forwards); SetLastError(0x5678);
}
static BYTE capture_test_unpack_original(void *self,void *message,BYTE flag,const void *method) {
    if (self!=(void *)11 || method!=(void *)12) InterlockedIncrement(&capture_test_errors);
    if (wcscmp(((CaptureTestMessage *)message)->id,L"503") && wcscmp(((CaptureTestMessage *)message)->id,L"504"))
    if (wcscmp(((CaptureTestMessage *)message)->id,L"503") && wcscmp(((CaptureTestMessage *)message)->id,L"504"))
        ((CaptureTestMessage *)message)->id=flag?L"202":L"203";
    InterlockedIncrement(&capture_test_forwards); SetLastError(0x9876); return flag?1:0;
}
static DWORD WINAPI capture_test_worker(void *unused) {
    int i; (void)unused;
    for (i=0;i<16;++i) {
        CaptureTestMessage message={L"300"}; SetLastError(0x4321);
        capture_message(&message,"send",-1);
        if (GetLastError()!=0x4321) InterlockedIncrement(&capture_test_errors);
    }
    return 0;
}
static int protocol_capture_test(const wchar_t *directory) {
    RuntimeApi saved=rt; ObjectClassFn saved_class=object_class;
    int saved_enabled=capture_messages,ok=0; SYSTEMTIME started={2026,11,0,28,1,2,3,456};
    wchar_t folder[32768],path[32768],config[32768],saved_value[8];
    CaptureTestMessage message={L"101"}; int32_t length=0; void *data=NULL; HANDLE threads[2]; size_t i;
    capture_messages=0;
    if (!capture_directory(directory) || !join_path(folder,32768,directory,L"LuruksPSData") ||
        !open_protocol_capture(directory,&started) || GetFileAttributesW(folder)!=INVALID_FILE_ATTRIBUTES) goto done;
    if (!join_path(config,32768,directory,L"capture-test.ini") || !read_config(config) || capture_messages ||
        !save_config(config)) goto done;
    capture_messages=1;
    if (!save_config(config) || !read_config(config) || !capture_messages) goto done;
    GetPrivateProfileStringW(L"shell",L"capture_messages",L"",saved_value,8,config);
    if (wcscmp(saved_value,L"1")) goto done;
    rt.invoke=capture_test_invoke; rt.gc_new=capture_test_gc_new; rt.gc_target=capture_test_gc_target; rt.gc_free=capture_test_gc_free;
    rt.string_length=capture_test_length; rt.string_chars=capture_test_chars; object_class=capture_test_get_class;
    rt.field_value=capture_test_field_value; capture_msgid_field=capture_test_fields+2;
    capture_fields=capture_test_get_fields; capture_parent=capture_test_parent;
    capture_field_name=capture_test_name; capture_field_flags=capture_test_flags; capture_field_object=capture_test_value;
    capture_message_class=&capture_test_class;
    for (i=0;i<CAPTURE_METHOD_COUNT;++i) capture_methods[i]=(void *)(i+1);
    capture_settings_root=rt.gc_new(&capture_test_settings,1);
    capture_pack_original=capture_test_pack_original; capture_unpack_original=capture_test_unpack_original;
    if (!open_protocol_capture(directory,&started)) goto done;
    SetLastError(0x1234); capture_pack((void *)11,&message,&length,&data,(void *)12);
    if (length!=71 || data!=(void *)13 || GetLastError()!=0x5678 || wcscmp(message.id,L"999")) goto done;
    if (!capture_unpack((void *)11,&message,1,(void *)12) || GetLastError()!=0x9876 ||
        capture_unpack((void *)11,&message,0,(void *)12) || GetLastError()!=0x9876 || capture_test_forwards!=3) goto done;
    for (i=0;i<2;++i) {
        const wchar_t *id=i?L"504":L"503";
        message.id=id; SetLastError(0x1234); capture_pack((void *)11,&message,&length,&data,(void *)12);
        if (length!=71 || data!=(void *)13 || GetLastError()!=0x5678 || wcscmp(message.id,L"999")) goto done;
        message.id=id;
        if (!capture_unpack((void *)11,&message,1,(void *)12) || GetLastError()!=0x9876) goto done;
    }
    if (capture_test_serializations!=3 || capture_test_forwards!=7 || capture_failed) goto done;
    threads[0]=CreateThread(NULL,0,capture_test_worker,NULL,0,NULL);
    threads[1]=CreateThread(NULL,0,capture_test_worker,NULL,0,NULL);
    if (!threads[0] || !threads[1] || WaitForMultipleObjects(2,threads,TRUE,10000)!=WAIT_OBJECT_0) ExitProcess(1);
    CloseHandle(threads[0]); CloseHandle(threads[1]);
    if (capture_failed) goto done;
    /* A serializer failure must neither write a partial JSON record nor skip Pack. */
    capture_test_throw=1; message.id=L"401"; SetLastError(0x1234);
    capture_pack((void *)11,&message,&length,&data,(void *)12);
    capture_test_throw=0;
    if (!capture_failed || capture_test_forwards!=8 || GetLastError()!=0x5678) goto done;
    close_protocol_capture();
    if (!join_path(folder,32768,directory,L"LuruksPSData\\capture") ||
        !join_path(path,32768,folder,L"20261128010203.jsonl") || GetFileAttributesW(path)==INVALID_FILE_ATTRIBUTES) goto done;
    /* Identical timestamps must create another file, preserving the first interval. */
    { HANDLE collision=create_protocol_capture_file(directory,&started); WIN32_FILE_ATTRIBUTE_DATA attributes;
      if (collision==INVALID_HANDLE_VALUE) goto done;
      CloseHandle(collision);
      if (!join_path(path,32768,folder,L"20261128010203_1.jsonl") ||
          !GetFileAttributesExW(path,GetFileExInfoStandard,&attributes) || attributes.nFileSizeHigh || attributes.nFileSizeLow) goto done; }
    rt.gc_free(capture_settings_root); capture_settings_root=0;
    for (i=1;i<256;++i) if (capture_test_roots[i]) goto done;
    ok=!capture_test_errors;
done:
    close_protocol_capture(); capture_settings_root=0; rt=saved; object_class=saved_class; capture_messages=saved_enabled;
    log_line("Protocol capture filename collision: separate empty file at identical timestamp, original records preserved: %s",ok?"PASS":"FAIL");
    log_line("Protocol capture: disabled default, INI roundtrip, pre/post snapshots, 503/504 excluded before serialization in both directions, all instance fields except callback, forwarding/return/LastError, concurrent JSONL and GC roots: %s",ok?"PASS":"FAIL");
    return ok;
}
