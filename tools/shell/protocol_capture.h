/* Optional plaintext snapshots. Reuse the client's ProtoJsonSerializer settings
 * for recursive JSON conversion, without changing those settings or the message.
 * Snapshot synchronously: NetMsgData and protobuf objects are pooled by the game.
 */
typedef void (*CapturePackFn)(void *,void *,int32_t *,void **,const void *);
typedef BYTE (*CaptureUnpackFn)(void *,void *,BYTE,const void *);
static CapturePackFn capture_pack_original;
static CaptureUnpackFn capture_unpack_original;
static HANDLE capture_file=INVALID_HANDLE_VALUE;
static SRWLOCK capture_lock=SRWLOCK_INIT;
static SRWLOCK capture_session_lock=SRWLOCK_INIT;
static LONG capture_failed;
static _Thread_local int capture_busy;
static uint32_t capture_settings_root;
static void *capture_message_class;
static void *capture_msgid_field;
enum { CAPTURE_PROTO_PING=503,CAPTURE_PROTO_RECYCLE=504 };
static void *(*capture_fields)(void *,void **);
static void *(*capture_parent)(void *);
static const char *(*capture_field_name)(void *);
static uint32_t (*capture_field_flags)(void *);
static void *(*capture_field_object)(void *,void *);
enum { CAPTURE_CREATE,CAPTURE_TOKEN,CAPTURE_TEXT,CAPTURE_METHOD_COUNT };
static const void *capture_methods[CAPTURE_METHOD_COUNT];
static const MethodSpec capture_specs[CAPTURE_METHOD_COUNT]={
    {"capture JsonSerializer.Create","Newtonsoft.Json","JsonSerializer","Create","Newtonsoft.Json.JsonSerializer",1,1,
        {"Newtonsoft.Json.JsonSerializerSettings"}},
    {"capture JToken.FromObject","Newtonsoft.Json.Linq","JToken","FromObject","Newtonsoft.Json.Linq.JToken",1,2,
        {"System.Object","Newtonsoft.Json.JsonSerializer"}},
    {"capture JToken.ToString","Newtonsoft.Json.Linq","JToken","ToString","System.String",0,2,
        {"Newtonsoft.Json.Formatting","Newtonsoft.Json.JsonConverter[]"}}
};
typedef struct { char *text; size_t length,capacity; } CaptureText;
enum { CAPTURE_SCRATCH_COUNT=4,CAPTURE_SCRATCH_LIMIT=65536,CAPTURE_FIELD_CACHE_LIMIT=262144 };
typedef struct { CaptureText line; int busy; } CaptureScratch;
typedef struct { void *field; size_t offset,length; } CaptureField;
typedef struct CaptureFieldCache {
    void *klass; struct CaptureFieldCache *next; CaptureField *fields; size_t count,capacity;
    CaptureText names;
} CaptureFieldCache;
static SRWLOCK capture_cache_lock=SRWLOCK_INIT;
static CaptureScratch capture_scratch[CAPTURE_SCRATCH_COUNT];
static CaptureFieldCache *capture_field_cache[64];
static size_t capture_field_cache_bytes;
static int capture_append(CaptureText *out,const char *text,size_t length) {
    size_t needed,capacity; char *grown;
    if (length>SIZE_MAX-out->length-1) return 0;
    needed=out->length+length+1;
    if (needed>out->capacity) {
        capacity=out->capacity?out->capacity:4096;
        while (capacity<needed) { if (capacity>SIZE_MAX/2) { capacity=needed; break; } capacity*=2; }
        grown=realloc(out->text,capacity); if (!grown) return 0;
        out->text=grown; out->capacity=capacity;
    }
    memcpy(out->text+out->length,text,length); out->length+=length; out->text[out->length]=0;
    return 1;
}
static int capture_literal(CaptureText *out,const char *text) { return capture_append(out,text,strlen(text)); }
static int capture_name_slice(CaptureText *out,const char *name,size_t length) {
    const unsigned char *p=(const unsigned char *)name,*end=p+length;
    if (!capture_literal(out,"\"")) return 0;
    for (;p<end;++p) {
        char escaped[7];
        if (*p<32) { snprintf(escaped,sizeof(escaped),"\\u%04x",*p); if (!capture_literal(out,escaped)) return 0; }
        else {
            if ((*p=='"' || *p=='\\') && !capture_literal(out,"\\")) return 0;
            if (!capture_append(out,(const char *)p,1)) return 0;
        }
    }
    return capture_literal(out,"\":");
}
static int capture_name(CaptureText *out,const char *name) { return capture_name_slice(out,name,strlen(name)); }
static int capture_managed_text(CaptureText *out,void *value) {
    int32_t length=rt.string_length(value); const uint16_t *chars=rt.string_chars(value); int bytes;
    if (length<0 || (!chars && length)) return 0;
    if (!length) return 1;
    bytes=WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,(const wchar_t *)chars,length,NULL,0,NULL,NULL);
    if (bytes<=0) return 0;
    /* Reserve directly in the record; avoid a second UTF-8 allocation/copy. */
    { size_t start=out->length; char *grown;
      if ((size_t)bytes>SIZE_MAX-start-1) return 0;
      if (start+(size_t)bytes+1>out->capacity) {
          size_t capacity=out->capacity?out->capacity:4096;
          while (capacity<start+(size_t)bytes+1) {
              if (capacity>SIZE_MAX/2) { capacity=start+(size_t)bytes+1; break; } capacity*=2;
          }
          grown=realloc(out->text,capacity); if (!grown) return 0;
          out->text=grown; out->capacity=capacity;
      }
      if (WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,(const wchar_t *)chars,length,out->text+start,bytes,NULL,NULL)!=bytes) return 0;
      out->length=start+(size_t)bytes; out->text[out->length]=0; return 1; }
}
static CaptureScratch *capture_take_scratch(void) {
    CaptureScratch *result=NULL; size_t i;
    AcquireSRWLockExclusive(&capture_cache_lock);
    for (i=0;i<CAPTURE_SCRATCH_COUNT;++i) if (!capture_scratch[i].busy) {
        result=capture_scratch+i; result->busy=1; result->line.length=0; break;
    }
    ReleaseSRWLockExclusive(&capture_cache_lock); return result;
}
static void capture_return_scratch(CaptureScratch *scratch,CaptureText *line) {
    if (!scratch || line->capacity>CAPTURE_SCRATCH_LIMIT) { free(line->text); memset(line,0,sizeof(*line)); }
    if (scratch) {
        AcquireSRWLockExclusive(&capture_cache_lock); scratch->line=*line; scratch->busy=0;
        ReleaseSRWLockExclusive(&capture_cache_lock);
    }
}
/* Caller owns the exclusive session lock: no snapshots can hold these pointers. */
static void release_capture_resources(void) {
    size_t i;
    for (i=0;i<CAPTURE_SCRATCH_COUNT;++i) { free(capture_scratch[i].line.text); memset(capture_scratch+i,0,sizeof(capture_scratch[i])); }
    for (i=0;i<64;++i) {
        CaptureFieldCache *entry=capture_field_cache[i];
        while (entry) { CaptureFieldCache *next=entry->next; free(entry->fields); free(entry->names.text); free(entry); entry=next; }
        capture_field_cache[i]=NULL;
    }
    capture_field_cache_bytes=0;
}
static uint32_t capture_invoke(size_t index,void *self,void **args) {
    void *exception=NULL,*value=rt.invoke(capture_methods[index],self,args,&exception);
    if (exception || !value) return 0;
    return rt.gc_new(value,1);
}
static int capture_json_value(CaptureText *out,void *value,void *serializer) {
    void *args[]={value,serializer}; uint32_t token,text; int32_t formatting=0; int ok;
    if (!value) return capture_literal(out,"null");
    token=capture_invoke(CAPTURE_TOKEN,NULL,args); if (!token) return 0;
    args[0]=&formatting; args[1]=NULL;
    text=capture_invoke(CAPTURE_TEXT,rt.gc_target(token),args);
    ok=text && capture_managed_text(out,rt.gc_target(text));
    if (text) rt.gc_free(text);
    rt.gc_free(token); return ok;
}
static int setup_protocol_capture(void) {
    void *settings_class,*settings_field,*settings=NULL; size_t i;
#define CAPTURE_BIND(member,name) if (!bind_export(runtime_module,name,&member,sizeof(member))) return 0
    CAPTURE_BIND(rt.invoke,"il2cpp_runtime_invoke");
    CAPTURE_BIND(rt.gc_new,"il2cpp_gchandle_new");
    CAPTURE_BIND(rt.gc_target,"il2cpp_gchandle_get_target");
    CAPTURE_BIND(rt.gc_free,"il2cpp_gchandle_free");
    CAPTURE_BIND(capture_fields,"il2cpp_class_get_fields");
    CAPTURE_BIND(capture_parent,"il2cpp_class_get_parent");
    CAPTURE_BIND(capture_field_name,"il2cpp_field_get_name");
    CAPTURE_BIND(capture_field_flags,"il2cpp_field_get_flags");
    CAPTURE_BIND(capture_field_object,"il2cpp_field_get_value_object");
#undef CAPTURE_BIND
    capture_message_class=find_runtime_class("","NetMsgData");
    capture_msgid_field=capture_message_class?class_field(capture_message_class,"<msgId>k__BackingField"):NULL;
    settings_class=find_runtime_class("Azur.Gameplay.Core.Net","ProtoJsonSerializer");
    settings_field=settings_class?class_field(settings_class,"s_settings"):NULL;
    if (!capture_msgid_field || !type_matches(rt.field_type(capture_msgid_field),"System.UInt16") || !settings_field ||
        !type_matches(rt.field_type(settings_field),"Newtonsoft.Json.JsonSerializerSettings")) return 0;
    for (i=0;i<CAPTURE_METHOD_COUNT;++i) {
        const MethodSpec *spec=capture_specs+i; void *iterator=NULL,*klass=find_runtime_class(spec->space,spec->klass);
        const void *method,*found=NULL;
        if (!klass) return 0;
        while ((method=rt.methods(klass,&iterator))) {
            if (!method_matches(method,spec)) continue;
            if (found) return 0;
            found=method;
        }
        if (!found) { log_line("Protocol capture JSON method missing: %s",spec->name); return 0; }
        capture_methods[i]=found; rt.class_init(klass);
    }
    rt.class_init(settings_class); rt.static_value(settings_field,&settings);
    if (!settings || !(capture_settings_root=rt.gc_new(settings,1))) return 0;
    log_line("Protocol capture ready: client ProtoJsonSerializer settings; Pack entry / UnPackPacket return; callback excluded");
    return 1;
}
static CaptureFieldCache *capture_cached_fields(void *type) {
    size_t bucket=((uintptr_t)type>>4)%64; CaptureFieldCache *entry; void *klass;
    AcquireSRWLockExclusive(&capture_cache_lock);
    for (entry=capture_field_cache[bucket];entry;entry=entry->next) if (entry->klass==type) goto done;
    if (capture_field_cache_bytes>=CAPTURE_FIELD_CACHE_LIMIT) goto done;
    for (klass=type;klass && klass!=capture_message_class;klass=capture_parent(klass)) {}
    if (!klass) goto done;
    entry=calloc(1,sizeof(*entry)); if (!entry) goto done;
    entry->klass=type; entry->names.text=malloc(128); entry->names.capacity=entry->names.text?128:0;
    if (!entry->names.text) goto failed;
    for (klass=type;klass;klass=capture_parent(klass)) {
        void *iterator=NULL,*field;
        while ((field=capture_fields(klass,&iterator))) {
            const char *name=capture_field_name(field); size_t length,offset;
            if (capture_field_flags(field)&0x10) continue;
            if (!name) goto failed;
            length=strlen(name);
            if (length>17 && name[0]=='<' && !strcmp(name+length-16,">k__BackingField")) { ++name; length-=17; }
            if (length==8 && !memcmp(name,"callback",8)) continue;
            if (entry->count==entry->capacity) {
                size_t capacity=entry->capacity?entry->capacity*2:16; CaptureField *grown;
                if (capacity>CAPTURE_FIELD_CACHE_LIMIT/sizeof(*grown)) goto failed;
                grown=realloc(entry->fields,capacity*sizeof(*grown)); if (!grown) goto failed;
                entry->fields=grown; entry->capacity=capacity;
            }
            if (length>CAPTURE_FIELD_CACHE_LIMIT/6) goto failed;
            offset=entry->names.length;
            if (!capture_name_slice(&entry->names,name,length)) goto failed;
            entry->fields[entry->count++]=(CaptureField){field,offset,entry->names.length-offset};
            if (sizeof(*entry)+entry->capacity*sizeof(CaptureField)+entry->names.capacity>
                CAPTURE_FIELD_CACHE_LIMIT-capture_field_cache_bytes) goto failed;
        }
    }
    capture_field_cache_bytes+=sizeof(*entry)+entry->capacity*sizeof(CaptureField)+entry->names.capacity;
    entry->next=capture_field_cache[bucket]; capture_field_cache[bucket]=entry; goto done;
failed:
    free(entry->fields); free(entry->names.text); free(entry); entry=NULL;
done:
    ReleaseSRWLockExclusive(&capture_cache_lock); return entry;
}
static int capture_json_message(CaptureText *out,void *message,void *serializer) {
    void *klass; int comma=0;
    if (!message) return capture_literal(out,"null");
    { CaptureFieldCache *entry=capture_cached_fields(object_class(message)); size_t i;
      if (entry) {
          if (!capture_literal(out,"{")) return 0;
          for (i=0;i<entry->count;++i) {
              const CaptureField *field=entry->fields+i; void *value=capture_field_object(field->field,message);
              uint32_t root=value?rt.gc_new(value,1):0; int ok;
              if (value && !root) return 0;
              ok=(!i || capture_literal(out,",")) && capture_append(out,entry->names.text+field->offset,field->length) &&
                  capture_json_value(out,root?rt.gc_target(root):NULL,serializer);
              if (root) rt.gc_free(root);
              if (!ok) return 0;
          }
          return capture_literal(out,"}");
      } }
    /* Exhausted/oversized cache or allocation failure: retain the original walk. */
    for (klass=object_class(message);klass && klass!=capture_message_class;klass=capture_parent(klass)) {}
    if (!klass || !capture_literal(out,"{")) return 0;
    for (klass=object_class(message);klass;klass=capture_parent(klass)) {
        void *iterator=NULL,*field;
        while ((field=capture_fields(klass,&iterator))) {
            const char *raw=capture_field_name(field),*name=raw; char *logical=NULL;
            void *value; uint32_t value_root=0; int ok; size_t length;
            if (capture_field_flags(field)&0x10) continue; /* Static pool/lock are not message fields. */
            if (!raw) return 0;
            length=strlen(raw);
            if (length>17 && raw[0]=='<' && !strcmp(raw+length-16,">k__BackingField")) {
                size_t count=length-17; logical=malloc(count+1); if (!logical) return 0;
                memcpy(logical,raw+1,count); logical[count]=0; name=logical;
            }
            if (!strcmp(name,"callback")) { free(logical); continue; }
            value=capture_field_object(field,message);
            if (value && !(value_root=rt.gc_new(value,1))) { free(logical); return 0; }
            ok=(!comma || capture_literal(out,",")) && capture_name(out,name) &&
                capture_json_value(out,value_root?rt.gc_target(value_root):NULL,serializer);
            if (value_root) rt.gc_free(value_root);
            free(logical);
            if (!ok) return 0;
            comma=1;
        }
    }
    return capture_literal(out,"}");
}
static int capture_write(const CaptureText *line) {
    DWORD written=0; int ok=0;
    if (line->length>MAXDWORD) return 0;
    AcquireSRWLockExclusive(&capture_lock);
    if (capture_file!=INVALID_HANDLE_VALUE && !capture_failed)
        ok=WriteFile(capture_file,line->text,(DWORD)line->length,&written,NULL) && written==line->length;
    ReleaseSRWLockExclusive(&capture_lock);
    return ok;
}
static void capture_message(void *message,const char *direction,int success) {
    if (!setting_enabled(&capture_messages)) return;
    DWORD saved_error=GetLastError(); SYSTEMTIME now; CaptureText line={0}; char prefix[160];
    CaptureScratch *scratch=NULL;
    uint32_t message_root=0,serializer=0; void *args[1]; int ok=0;
    if (capture_busy) return;
    AcquireSRWLockShared(&capture_session_lock);
    if (!setting_enabled(&capture_messages) || InterlockedCompareExchange(&capture_failed,0,0)) {
        ReleaseSRWLockShared(&capture_session_lock); SetLastError(saved_error); return;
    }
    capture_busy=1; GetLocalTime(&now);
    if (message) {
        void *klass; uint16_t msgid=0;
        for (klass=object_class(message);klass && klass!=capture_message_class;klass=capture_parent(klass)) {}
        if (klass) {
            rt.field_value(message,capture_msgid_field,&msgid);
            if (msgid==CAPTURE_PROTO_PING || msgid==CAPTURE_PROTO_RECYCLE) { ok=1; goto done; }
        }
    }
    scratch=capture_take_scratch(); if (scratch) line=scratch->line;
    if (message && !(message_root=rt.gc_new(message,1))) goto done;
    args[0]=rt.gc_target(capture_settings_root); serializer=capture_invoke(CAPTURE_CREATE,NULL,args);
    if (!serializer) goto done;
    snprintf(prefix,sizeof(prefix),"{\"timestamp\":\"%04u-%02u-%02uT%02u:%02u:%02u.%03u\",\"direction\":\"%s\",",
        now.wYear,now.wMonth,now.wDay,now.wHour,now.wMinute,now.wSecond,now.wMilliseconds,direction);
    if (!capture_literal(&line,prefix)) goto done;
    if (success>=0 && !capture_literal(&line,success?"\"unpackSuccess\":true,":"\"unpackSuccess\":false,")) goto done;
    ok=capture_literal(&line,"\"msg\":") && capture_json_message(&line,message_root?rt.gc_target(message_root):NULL,rt.gc_target(serializer)) &&
        capture_literal(&line,"}\n") && capture_write(&line);
done:
    if (!ok && InterlockedCompareExchange(&capture_failed,1,0)==0) {
        log_line("ERROR: Protocol capture serialization/write failed; capture stopped, original network calls continue");
        notify_runtime_status();
    }
    if (serializer) rt.gc_free(serializer);
    if (message_root) rt.gc_free(message_root);
    capture_return_scratch(scratch,&line); capture_busy=0; ReleaseSRWLockShared(&capture_session_lock); SetLastError(saved_error);
}
static void capture_pack(void *self,void *message,int32_t *length,void **data,const void *method) {
    capture_message(message,"send",-1);
    capture_pack_original(self,message,length,data,method);
}
static BYTE capture_unpack(void *self,void *message,BYTE flag,const void *method) {
    BYTE result=capture_unpack_original(self,message,flag,method);
    capture_message(message,"receive",result!=0); return result;
}
static int capture_directory(const wchar_t *path) {
    DWORD attributes;
    if (CreateDirectoryW(path,NULL)) return 1;
    if (GetLastError()!=ERROR_ALREADY_EXISTS) return 0;
    attributes=GetFileAttributesW(path);
    return attributes!=INVALID_FILE_ATTRIBUTES && (attributes&FILE_ATTRIBUTE_DIRECTORY);
}
static HANDLE create_protocol_capture_file(const wchar_t *directory,const SYSTEMTIME *started) {
    wchar_t root[32768],folder[32768],path[32768],name[32],stamp[15]; HANDLE file; SYSTEMTIME now; DWORD suffix=0;
    if (!join_path(root,32768,directory,L"LuruksPSData") || !capture_directory(root) ||
        !join_path(folder,32768,root,L"capture") || !capture_directory(folder)) return INVALID_HANDLE_VALUE;
    /* Production callers timestamp each new interval; fixtures may supply a clock. */
    if (!started) { GetLocalTime(&now); started=&now; }
    _snwprintf(stamp,15,L"%04u%02u%02u%02u%02u%02u",started->wYear,started->wMonth,started->wDay,
        started->wHour,started->wMinute,started->wSecond);
    for (;;) {
        if (suffix) _snwprintf(name,32,L"%ls_%lu.jsonl",stamp,(unsigned long)suffix);
        else _snwprintf(name,32,L"%ls.jsonl",stamp);
        if (!join_path(path,32768,folder,name)) return INVALID_HANDLE_VALUE;
        file=CreateFileW(path,FILE_APPEND_DATA,FILE_SHARE_READ,NULL,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,NULL);
        if (file!=INVALID_HANDLE_VALUE || (GetLastError()!=ERROR_FILE_EXISTS && GetLastError()!=ERROR_ALREADY_EXISTS) || suffix==MAXDWORD) break;
        ++suffix;
    }
    if (file!=INVALID_HANDLE_VALUE) log_line("Protocol capture file opened: EXE directory/LuruksPSData/capture/%ls",name);
    return file;
}
static int open_protocol_capture(const wchar_t *directory,const SYSTEMTIME *started) {
    HANDLE file;
    if (!setting_enabled(&capture_messages)) return 1;
    file=create_protocol_capture_file(directory,started);
    if (file==INVALID_HANDLE_VALUE) return 0;
    AcquireSRWLockExclusive(&capture_session_lock);
    capture_file=file;
    InterlockedExchange(&capture_failed,0);
    ReleaseSRWLockExclusive(&capture_session_lock);
    return 1;
}
static void close_protocol_capture(void) {
    AcquireSRWLockExclusive(&capture_session_lock);
    AcquireSRWLockExclusive(&capture_lock);
    InterlockedExchange(&capture_failed,1); /* In-flight snapshots must not log after shutdown. */
    if (capture_file!=INVALID_HANDLE_VALUE) { CloseHandle(capture_file); capture_file=INVALID_HANDLE_VALUE; }
    release_capture_resources();
    ReleaseSRWLockExclusive(&capture_lock);
    ReleaseSRWLockExclusive(&capture_session_lock);
}
