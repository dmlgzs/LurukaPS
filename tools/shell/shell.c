/* SPDX-License-Identifier: AGPL-3.0-or-later
 * LurukaPS native Unity host
 * No C++, injected DLL, Frida, or disk patches. Windows x64 only.
 */
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0601
#endif
#include <windows.h>
#include <shellapi.h>
#include <winternl.h>
#include <commctrl.h>
#include <uxtheme.h>
#include <wincodec.h>
#ifdef SHELL_SELF_TEST
#include <shlobj.h>
#endif
#include <stdint.h>
#include <stdio.h>
#include <stdarg.h>
#include <string.h>
#include <wchar.h>
#include <wctype.h>
#include "resource_ids.h"

_Static_assert(sizeof(void *) == 8, "Build for Windows x64");
_Static_assert(sizeof(wchar_t) == 2, "Windows UTF-16 required");

/* Restore the original Unity host's hybrid-GPU selection exports. These must
 * reside in the process EXE, not merely in a loaded Unity/plugin DLL. */
__declspec(dllexport) DWORD NvOptimusEnablement = 1;
__declspec(dllexport) DWORD AmdPowerXpressRequestHighPerformance = 1;

#include "runtime.h"
#include "localization.h"
#include "build/watermark_script.h"
#include "build/touch_mode_script.h"

typedef struct { HANDLE file, mapping; const BYTE *bytes; size_t size; } Image;
typedef struct { BYTE *address, before[16], after[16]; size_t length; const char *name; } Patch;
typedef void *(*StringNew)(const uint16_t *, int32_t);
typedef int (WINAPI *UnityMainFn)(HINSTANCE, LPCWSTR, LPWSTR, int);
typedef void (*RequestFn)(void *,void *,void *,void *,void *,int32_t,int32_t,void *,void *);
typedef void *(*GetJsonFn)(void *,void *,void *,void *);
typedef void (*TriggerFn)(void *,int32_t,void *,void *);
typedef void (*WriteBarrierFn)(void *,void **,void *);
typedef void *(*ObjectClassFn)(void *);
typedef void *(*ClassFieldFn)(void *,const char *);
typedef size_t (*FieldOffsetFn)(void *);
typedef const char *(*ClassNameFn)(void *);
typedef void (*LuaStartFn)(void *,void *,BYTE,void *);
typedef void *(*LuaDoStringFn)(void *,void *);
static LuaStartFn lua_start_original;
static LuaDoStringFn lua_do_string;
static StringNew string_new;
static TriggerFn trigger_original;
static WriteBarrierFn write_barrier;
static ObjectClassFn object_class;
static ClassFieldFn class_field;
static FieldOffsetFn field_offset;
static ClassNameFn class_name,class_namespace;
static RequestFn request_original,request_tt2_original;
static GetJsonFn get_json_original;
static BYTE *hook_pages[36];
static wchar_t selected_open_id[129];
static FILE *log_file;
static wchar_t api_url[1024] = L"http://127.0.0.1:20001";
static wchar_t log_url[1024] = L"";
static volatile LONG tcp_only=1,camera_fade=1,redirect_api=1,capture_messages=0;
static int check_mode=0,local_account=1,redirect_appdata=1,redirect_registry=1;
static int touch_mode;
static int show_debug_server_select;
static int anti_hx;
static int runtime_controls_enabled;
static volatile LONG live_settings_ready;
static SRWLOCK settings_lock=SRWLOCK_INIT;
static int setting_enabled(volatile LONG *value) { return InterlockedCompareExchange(value,0,0)!=0; }
static void notify_runtime_status(void);
static SRWLOCK log_lock=SRWLOCK_INIT;

static void log_line(const char *fmt, ...) {
    char stack[4096],*text=stack; va_list args; int length; DWORD previous_error=GetLastError();
    va_start(args,fmt); length=vsnprintf(stack,sizeof(stack),fmt,args); va_end(args);
    stack[sizeof(stack)-1]=0;
    if (length<0) { /* The Windows CRT can return -1 for a truncated buffer. */
        va_start(args,fmt); length=_vscprintf(fmt,args); va_end(args);
    }
    if (length<0) { SetLastError(previous_error); return; }
    if ((size_t)length>=sizeof(stack)) {
        text=malloc((size_t)length+1);
        if (text) { va_start(args,fmt); vsnprintf(text,(size_t)length+1,fmt,args); va_end(args); }
        else text=stack;
    }
    AcquireSRWLockExclusive(&log_lock);
    if (log_file) {
        SYSTEMTIME now; char stamp[48]; const char *line=text,*end;
        GetLocalTime(&now);
        snprintf(stamp,sizeof(stamp),"[%04u-%02u-%02uT%02u:%02u:%02u.%03u] ",
            now.wYear,now.wMonth,now.wDay,now.wHour,now.wMinute,now.wSecond,now.wMilliseconds);
        do {
            size_t count; end=strchr(line,'\n'); count=end?(size_t)(end-line):strlen(line);
            if (end && count && line[count-1]=='\r') --count;
            fputs(stamp,log_file); fwrite(line,1,count,log_file); fputc('\n',log_file);
            if (end) line=end+1;
        } while (end);
        fflush(log_file);
    }
    fputs(text,stderr); fputc('\n',stderr);
    ReleaseSRWLockExclusive(&log_lock);
    if (text!=stack) free(text);
    SetLastError(previous_error);
}
static int error(const char *message) {
    DWORD code = GetLastError();
    log_line("ERROR: %s (Win32=%lu)", message, (unsigned long)code);
    if (!check_mode) {
        char text[1024];
        snprintf(text, sizeof(text), "%s\nWin32 error: %lu\nSee LurukaPS-client.log.", message, (unsigned long)code);
        MessageBoxA(NULL, text, "LurukaPS", MB_OK | MB_ICONERROR);
    }
    return 1;
}
#include "assembly_manifest.h"
/* The embedded manifest establishes awareness before user32 or Unity creates UI.
 * Query it without changing system settings or overriding a caller's DPI context. */
static int report_dpi_awareness(void) {
    typedef HANDLE (WINAPI *GetContextFn)(void);
    typedef BOOL (WINAPI *EqualContextFn)(HANDLE,HANDLE);
    HMODULE user=GetModuleHandleW(L"user32.dll"); FARPROC proc;
    GetContextFn get_context=NULL; EqualContextFn equal_context=NULL; int aware;
    proc=GetProcAddress(user,"GetThreadDpiAwarenessContext"); memcpy(&get_context,&proc,sizeof(get_context));
    proc=GetProcAddress(user,"AreDpiAwarenessContextsEqual"); memcpy(&equal_context,&proc,sizeof(equal_context));
    if (get_context && equal_context) {
        aware=equal_context(get_context(),(HANDLE)(INT_PTR)-4)!=0; /* PER_MONITOR_AWARE_V2 */
        log_line("Initial thread DPI awareness: PerMonitorV2 %s",aware?"PASS":"FAIL (check executable compatibility overrides)");
    } else {
        aware=IsProcessDPIAware()!=0;
        log_line("Initial process DPI awareness (legacy OS fallback): %s",aware?"PASS":"FAIL");
    }
    return aware;
}
static int blank_character(wchar_t ch) {
    return (ch>=9 && ch<=13) || ch==32 || ch==0xa0 || ch==0x1680 ||
        (ch>=0x2000 && ch<=0x200a) || ch==0x2028 || ch==0x2029 ||
        ch==0x202f || ch==0x205f || ch==0x3000 || ch==0xfeff;
}
static int valid_open_id(const wchar_t *text) {
    size_t length=wcslen(text); int bytes;
    if (!length || length>128 || blank_character(text[0]) || blank_character(text[length-1])) return 0;
    bytes=WideCharToMultiByte(CP_UTF8,WC_ERR_INVALID_CHARS,text,(int)length,NULL,0,NULL,NULL);
    return bytes>0 && bytes<=128;
}
static int join_path(wchar_t *out, size_t count, const wchar_t *dir, const wchar_t *name) {
    int n = _snwprintf(out, count, L"%ls\\%ls", dir, name);
    return n >= 0 && (size_t)n < count;
}
#include "client_paths.h"
#include "client_profile.h"
static int executable_directory(wchar_t *out,DWORD capacity) {
    DWORD length=GetModuleFileNameW(NULL,out,capacity); wchar_t *slash;
    if (!length || length>=capacity) return 0;
    slash=wcsrchr(out,L'\\'); if (!slash) return 0;
    *slash=0; return 1;
}
static void close_image(Image *image) {
    if (image->bytes) UnmapViewOfFile(image->bytes);
    if (image->mapping) CloseHandle(image->mapping);
    if (image->file != INVALID_HANDLE_VALUE) CloseHandle(image->file);
    memset(image, 0, sizeof(*image)); image->file = INVALID_HANDLE_VALUE;
}
static int open_image(Image *image, const wchar_t *path) {
    LARGE_INTEGER size;
    memset(image, 0, sizeof(*image)); image->file = INVALID_HANDLE_VALUE;
    /* Deny concurrent writes/deletes until the verified image is loaded. */
    image->file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (image->file == INVALID_HANDLE_VALUE || !GetFileSizeEx(image->file, &size) || size.QuadPart < 4096) return 0;
    image->size = (size_t)size.QuadPart;
    image->mapping = CreateFileMappingW(image->file, NULL, PAGE_READONLY, 0, 0, NULL);
    if (!image->mapping) return 0;
    image->bytes = MapViewOfFile(image->mapping, FILE_MAP_READ, 0, 0, 0);
    return image->bytes != NULL;
}
static const IMAGE_NT_HEADERS64 *pe_header(const Image *image) {
    const IMAGE_DOS_HEADER *dos;
    const IMAGE_NT_HEADERS64 *nt;
    if (image->size < sizeof(*dos)) return NULL;
    dos = (const IMAGE_DOS_HEADER *)image->bytes;
    if (dos->e_magic != IMAGE_DOS_SIGNATURE || dos->e_lfanew < 0 ||
        (size_t)dos->e_lfanew > image->size-sizeof(*nt)) return NULL;
    nt = (const IMAGE_NT_HEADERS64 *)(image->bytes+dos->e_lfanew);
    if (nt->Signature != IMAGE_NT_SIGNATURE || nt->FileHeader.Machine != IMAGE_FILE_MACHINE_AMD64 ||
        nt->OptionalHeader.Magic != IMAGE_NT_OPTIONAL_HDR64_MAGIC ||
        nt->FileHeader.SizeOfOptionalHeader != sizeof(IMAGE_OPTIONAL_HEADER64)) return NULL;
    return nt;
}
static const BYTE *rva_bytes(const Image *image, DWORD rva, size_t count) {
    const IMAGE_NT_HEADERS64 *nt = pe_header(image);
    const IMAGE_SECTION_HEADER *sections; size_t i, off;
    if (!nt) return NULL;
    sections = IMAGE_FIRST_SECTION(nt);
    off = (size_t)((const BYTE *)sections-image->bytes);
    if (off > image->size || nt->FileHeader.NumberOfSections > (image->size-off)/sizeof(*sections)) return NULL;
    for (i = 0; i < nt->FileHeader.NumberOfSections; ++i) {
        const IMAGE_SECTION_HEADER *s = sections+i;
        if (rva < s->VirtualAddress || rva-s->VirtualAddress > s->SizeOfRawData) continue;
        off = rva-s->VirtualAddress;
        if (count > s->SizeOfRawData-off) return NULL;
        off += s->PointerToRawData;
        if (off > image->size || count > image->size-off) return NULL;
        return image->bytes+off;
    }
    return NULL;
}
static int has_export(const Image *image,const char *name) {
    const IMAGE_NT_HEADERS64 *nt=pe_header(image); const IMAGE_EXPORT_DIRECTORY *exports;
    const DWORD *names; size_t i;
    if (!nt || !nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXPORT].VirtualAddress) return 0;
    exports=(const IMAGE_EXPORT_DIRECTORY *)rva_bytes(image,nt->OptionalHeader.DataDirectory[0].VirtualAddress,sizeof(*exports));
    if (!exports || exports->NumberOfNames>100000) return 0;
    names=(const DWORD *)rva_bytes(image,exports->AddressOfNames,(size_t)exports->NumberOfNames*4);
    if (!names) return 0;
    for (i=0;i<exports->NumberOfNames;++i) {
        const char *text=(const char *)rva_bytes(image,names[i],1); size_t remaining;
        if (!text) return 0;
        remaining=image->size-(size_t)((const BYTE *)text-image->bytes);
        if (remaining>256) remaining=256;
        if (memchr(text,0,remaining) && !strcmp(text,name)) return 1;
    }
    return 0;
}
static int verify_il2cpp_image(const Image *image) {
    size_t i;
    if (!pe_header(image)) return 0;
    for (i=0;i<sizeof(required_exports)/sizeof(required_exports[0]);++i) {
        if (!has_export(image,required_exports[i])) { log_line("Missing export: %s",required_exports[i]); return 0; }
    }
    log_line("Windows x64 IL2CPP exports verified; method resolution requires runtime initialization");
    return 1;
}
/* Pure bounded URL routing; never treat a URL inside a query as its path. */
static int rewrite_discovery(const wchar_t *url,size_t length,wchar_t *out,size_t capacity) {
    static const wchar_t *endpoints[]={L"/version/client/patchV1",L"/version/client/getCdnV1",
        L"/version/client/preDownloadConfV1",L"/version/client/getAccountV1",L"/version/client/cdntoken",
        L"/version/client/v1_0/patch",L"/version/client/v1_0/getcdn",
        L"/version/client/v1_0/predownloadconf",L"/version/client/v1_0/getaccount"};
    size_t start,i,path,path_end,endpoint,base_length=wcslen(api_url);
    if (!setting_enabled(&redirect_api)) return 0;
    if (length>=7 && !wmemcmp(url,L"http://",7)) start=7;
    else if (length>=8 && !wmemcmp(url,L"https://",8)) start=8;
    else return 0;
    for (i=start;i<length && url[i]!=L'/' && url[i]!=L'?' && url[i]!=L'#';++i) {}
    if (i==start || i==length || url[i]!=L'/') return 0;
    path=i;
    for (path_end=path;path_end<length && url[path_end]!=L'?' && url[path_end]!=L'#';++path_end) {}
    for (endpoint=0;endpoint<sizeof(endpoints)/sizeof(endpoints[0]);++endpoint)
        if (path_end-path==wcslen(endpoints[endpoint]) &&
            !wmemcmp(url+path,endpoints[endpoint],path_end-path)) break;
    if (endpoint==sizeof(endpoints)/sizeof(endpoints[0])) return 0;
    if (path==base_length && !wmemcmp(url,api_url,base_length)) return 0;
    if (base_length+length-path>=capacity) return -1;
    memcpy(out,api_url,base_length*sizeof(wchar_t));
    memcpy(out+base_length,url+path,(length-path)*sizeof(wchar_t));
    out[base_length+length-path]=0;
    return 1;
}
static void *route_managed_url(void *url,int *changed) {
    wchar_t replacement[4096]; int32_t length; int result;
    *changed=0;
    if (!url) return url;
    length=rt.string_length(url);
    if (length<0 || length>32767) return url;
    result=rewrite_discovery((const wchar_t *)rt.string_chars(url),(size_t)length,replacement,4096);
    if (result<0) {
        log_line("Discovery URL exceeds routing capacity; refusing official fallback");
        ExitProcess(1);
    }
    if (!result) return url;
    url=string_new((const uint16_t *)replacement,(int32_t)wcslen(replacement));
    if (!url) { log_line("IL2CPP URL allocation failed"); ExitProcess(1); }
    *changed=1;
    log_line("Redirected allowlisted /version/client/ endpoint to configured local API (query redacted)");
    return url;
}
static void request_replacement(void *url,void *method,void *headers,void *body,
    void *complete,int32_t timeout,int32_t retry,void *backups,void *method_info) {
    int changed; url=route_managed_url(url,&changed);
    request_original(url,method,headers,body,complete,timeout,retry,changed?NULL:backups,method_info);
}
static void request_tt2_replacement(void *url,void *method,void *headers,void *body,
    void *complete,int32_t timeout,int32_t retry,void *backups,void *method_info) {
    int changed; url=route_managed_url(url,&changed);
    request_tt2_original(url,method,headers,body,complete,timeout,retry,changed?NULL:backups,method_info);
}
static void *get_json_replacement(void *url,void *success,void *failure,void *method_info) {
    int changed; url=route_managed_url(url,&changed);
    return get_json_original(url,success,failure,method_info);
}
static void *checked_field(void *object,const char *type,const char *field,const char *field_type_name) {
    void *klass,*info; char *actual; int valid;
    if (!object) return NULL;
    klass=object_class(object);
    if (!klass || strcmp(class_name(klass),type) || strcmp(class_namespace(klass),"MJUnionSDK")) return NULL;
    info=class_field(klass,field);
    if (!info) return NULL;
    actual=rt.type_name(rt.field_type(info));
    valid=actual && !strcmp(actual,field_type_name);
    if (actual) rt.free_memory(actual);
    return valid?info:NULL;
}
static int fill_user_identity(void *user) {
    void *identity,*field; size_t offset,size; wchar_t open_id[129];
    AcquireSRWLockShared(&settings_lock); wcscpy(open_id,selected_open_id); ReleaseSRWLockShared(&settings_lock);
    if (!valid_open_id(open_id)) return 0;
    field=checked_field(user,"MJSDKUserInfo","openId","System.String");
    if (!field) return 0;
    offset=field_offset(field); size=rt.object_size(user);
    if (offset>size || sizeof(void *)>size-offset) return 0;
    identity=string_new((const uint16_t *)open_id,(int32_t)wcslen(open_id));
    if (!identity) return 0;
    write_barrier(user,(void **)((BYTE *)user+offset),identity);
    return 1;
}
static int fill_login_identity(void *data) {
    void *user=NULL,*field=checked_field(data,"MJSDKLoginData","userInfo","MJUnionSDK.MJSDKUserInfo");
    if (!field) return 0;
    rt.field_value(data,field,&user);
    return fill_user_identity(user);
}
typedef void (*SdkManagerLoginFn)(void *,void *,void *);
typedef void *(*SdkUserInfoFn)(void *);
static SdkManagerLoginFn sdk_manager_login_original;
static SdkUserInfoFn sdk_cached_user_info;
/* Re-entering from the login screen can reuse MJSDKManager.userInfo and invoke
 * the callback directly, bypassing MJSDKHandler.Trigger and the strategy hook.
 * Refresh only at an explicit SDK login, never on save or reconnect reads. */
static void sdk_manager_login_replacement(void *param,void *callback,void *method_info) {
    if (local_account) {
        void *user=sdk_cached_user_info((void *)sites[SITE_SdkUserInfo].method);
        if (user) {
            if (!fill_user_identity(user)) {
                log_line("Failed to refresh cached local login identity; Unity login stopped"); ExitProcess(1); return;
            }
            log_line("Cached local login identity refreshed at SDK login entry (value not logged)");
        }
    }
    sdk_manager_login_original(param,callback,method_info);
}
static void trigger_replacement(void *handler,int32_t type,void *data,void *method_info) {
    if (type==login_event) { /* Runtime enum literal, not a hardcoded event ID. */
        int32_t code;
        void *code_field=checked_field(data,"MJSDKLoginData","code","System.Int32");
        if (!code_field) {
            log_line("Unexpected local login callback layout; refusing to send empty identity"); ExitProcess(1);
        }
        rt.field_value(data,code_field,&code);
        if (!code) {
            if (!fill_login_identity(data)) {
                log_line("Failed to populate local login identity; Unity login stopped"); ExitProcess(1);
            }
            log_line("Local login identity assigned before callback dispatch (value not logged)");
        }
    }
    trigger_original(handler,type,data,method_info);
}
static void *log_replacement(void *method_info) {
    (void)method_info;
    return string_new((const uint16_t *)log_url, (int32_t)wcslen(log_url));
}
static void refresh_runtime_patches(const char *stage,int require_complete);
static int prepare_touch_mode(void);
static int finish_touch_mode(void);
static void lua_start_replacement(void *self,void *main,BYTE debug,void *method_info) {
    void *script;
    refresh_runtime_patches("Lua startup",1);
    if (!prepare_touch_mode()) { error("Cannot initialize touch UI/input mode; see client log"); ExitProcess(1); }
    lua_start_original(self,main,debug,method_info);
    if (!finish_touch_mode()) { error("Cannot finalize touch UI layout; see client log"); ExitProcess(1); }
    script=string_new(watermark_script,(int32_t)(sizeof(watermark_script)/sizeof(watermark_script[0])-1));
    if (!script) { log_line("Watermark script allocation failed"); return; }
    lua_do_string(script,(void *)sites[SITE_LuaDoString].method);
    log_line("Watermark hiding policy submitted after Lua startup");
}
static int write_code(BYTE *address, const BYTE *bytes, size_t count) {
    DWORD previous, ignored;
    if (!VirtualProtect(address, count, PAGE_EXECUTE_READWRITE, &previous)) return 0;
    memcpy(address, bytes, count);
    if (!FlushInstructionCache(GetCurrentProcess(), address, count)) {
        VirtualProtect(address, count, previous, &ignored); return 0;
    }
    return VirtualProtect(address, count, previous, &ignored) != 0;
}
static int seal_hook_pages(void);
static int apply_patches(Patch *patches, size_t count) {
    size_t i;
    /* Validate the whole transaction before changing any site. */
    for (i = 0; i < count; ++i) {
        if (memcmp(patches[i].address, patches[i].before, patches[i].length)) {
            log_line("Memory mismatch: %s", patches[i].name); return 0;
        }
    }
    if (!seal_hook_pages()) return 0;
    for (i = 0; i < count; ++i) {
        if (!write_code(patches[i].address, patches[i].after, patches[i].length)) {
            /* Include the failing site: protection/flush can fail after memcpy. */
            size_t n = i+1;
            while (n) { --n; if (!write_code(patches[n].address, patches[n].before, patches[n].length))
                log_line("Rollback failed: %s; Unity will not start", patches[n].name); }
            return 0;
        }
        log_line("Installed: %s", patches[i].name);
    }
    return 1;
}
static int native_function_span(BYTE *entry,size_t length) {
    DWORD64 image_base;
    PRUNTIME_FUNCTION function;
    if (!runtime_module) return 1; /* Synthetic executable pages in self-test. */
    function=RtlLookupFunctionEntry((DWORD64)(uintptr_t)entry,&image_base,NULL);
    if (!function || image_base+function->BeginAddress!=(DWORD64)(uintptr_t)entry ||
        image_base+function->EndAddress<(DWORD64)(uintptr_t)entry+length) {
        log_line("Missing/short native function boundary at %p",(void *)entry); return 0;
    }
    return 1;
}
static Patch make_patch(BYTE *base, size_t index, int kind, const void *target) {
    Patch p; memset(&p, 0, sizeof(p));
    (void)base; p.address = sites[index].address; p.name = sites[index].name;
    memcpy(p.before, sites[index].expected, sizeof(p.before));
    if (kind == 0) { p.after[0]=0x31; p.after[1]=0xc0; p.after[2]=0xc3; p.length=3; }
    else if (kind == 1) { p.after[0]=0xc3; p.length=1; }
    else if (kind == 2) {
        int32_t rel = (int32_t)((intptr_t)target-(intptr_t)(p.address+5));
        p.after[0]=0xe9; memcpy(p.after+1, &rel, sizeof(rel)); p.length=5;
    } else {
        /* RIP-indirect jump: no clobbered arguments/registers or push/ret. */
        p.after[0]=0xff; p.after[1]=0x25;
        memcpy(p.after+6, &target, sizeof(target)); p.length=14;
    }
    if (!native_function_span(p.address,p.length)) p.length=0;
    return p;
}
static void absolute_jump(BYTE *out,const void *target) {
    memset(out,0,14); out[0]=0xff; out[1]=0x25; memcpy(out+6,&target,sizeof(target));
}
static size_t prologue_instruction(const BYTE *code) {
    size_t pos=0,displacement=0; BYTE op,modrm,mod,rm;
    if (code[0]==0xf3 && code[1]==0x0f && code[2]==0x1e && code[3]==0xfa) return 4;
    if ((code[0]&0xf0)==0x40) ++pos;
    op=code[pos++];
    if ((op>=0x50 && op<=0x5f) || op==0x90) return pos;
    if (op==0x68) return pos+4;
    if (op==0x6a) return pos+1;
    if (op!=0x89 && op!=0x8b && op!=0x8d && op!=0x81 && op!=0x83) return 0;
    modrm=code[pos++]; mod=modrm>>6; rm=modrm&7;
    if (mod==0 && rm==5) return 0; /* RIP-relative operand requires relocation. */
    if (mod!=3 && rm==4) {
        BYTE sib=code[pos++]; if (mod==0 && (sib&7)==5) displacement=4;
    }
    if (mod==1) displacement=1;
    if (mod==2) displacement=4;
    if (op==0x81) displacement+=4;
    if (op==0x83) displacement+=1;
    return pos+displacement;
}
#include "hook_allocator.h"
static int prepare_hook_at(BYTE *entry,const Site *site,const void *callback,size_t index,Patch *patch) {
    BYTE *page; int64_t relative; size_t length=0,instruction,position;
    if (index>=sizeof(hook_pages)/sizeof(hook_pages[0]) || hook_pages[index]) return 0;
    if (memcmp(entry,site->expected,16)) return 0;
    while (length<5) {
        /* Current static transport getters start with sub rsp,28 followed by
         * cmp byte ptr [rip+disp32],imm8. Relocate this exact instruction. */
        instruction=entry[length]==0x80 && entry[length+1]==0x3d?7:prologue_instruction(entry+length);
        if (!instruction || length+instruction>16) { log_line("Unsupported relocatable prologue: %s",site->name); return 0; }
        length+=instruction;
    }
    if (!native_function_span(entry,length)) return 0;
    page=allocate_hook_slot(entry,length);
    if (!page) return 0;
    memcpy(page,entry,length);
    for (position=0;position<length;position+=instruction) {
        if (entry[position]==0x80 && entry[position+1]==0x3d) {
            int32_t displacement,replacement;
            instruction=7; memcpy(&displacement,entry+position+2,4);
            relative=(int64_t)(uintptr_t)(entry+position+7)+displacement-(int64_t)(uintptr_t)(page+position+7);
            if (relative<INT32_MIN || relative>INT32_MAX) return 0;
            replacement=(int32_t)relative; memcpy(page+position+2,&replacement,4);
        } else instruction=prologue_instruction(entry+position);
    }
    absolute_jump(page+length,entry+length);
    absolute_jump(page+64,callback);
    hook_pages[index]=page;
    memset(patch,0,sizeof(*patch)); patch->address=entry; patch->name=site->name; patch->length=length;
    memcpy(patch->before,entry,length); memset(patch->after,0x90,length); patch->after[0]=0xe9;
    relative=(int64_t)(uintptr_t)(page+64)-(int64_t)(uintptr_t)(entry+5);
    if (relative<INT32_MIN || relative>INT32_MAX) return 0;
    { int32_t rel=(int32_t)relative; memcpy(patch->after+1,&rel,4); }
    return 1;
}
static int prepare_hook(BYTE *base,size_t site,const void *callback,size_t index,Patch *patch) {
    (void)base; return prepare_hook_at(sites[site].address,&sites[site],callback,index,patch);
}
#include "import_hooks.h"
#include "portable_paths.h"
#include "unity_registry.h"
#include "runtime_impl.h"
#include "touch_mode.h"
#include "server_selection.h"
#include "launch_options.h"
#include "anti_hx.h"
#include "restart_routing.h"
#include "protocol_capture.h"
#include "live_hooks.h"
static int install_patches(HMODULE game) {
    BYTE *base=(BYTE *)game,staged[SITE_COUNT]={0}; Patch patches[SITE_COUNT]; size_t n=0,i;
    if ((setting_enabled(&capture_messages) || runtime_controls_enabled) && sites[SITE_CapturePack].address && sites[SITE_CaptureUnpack].address &&
        !capture_settings_root && !setup_protocol_capture()) return 0;
    for (i=0;i<SITE_COUNT;++i) {
        int hook=-1; const void *callback=NULL; void *original_slot=NULL;
        if (!site_enabled(i) || site_installed[i] || !sites[i].address) continue;
        if (memcmp(sites[i].address,sites[i].expected,sizeof(sites[i].expected))) return 0;
        staged[i]=1;
        switch (i) {
        case SITE_TouchMultiPlatform: case SITE_TouchBehaviorPlatform: case SITE_TouchUIPlatform: case SITE_TouchUIContext: continue;
        case SITE_LaunchOptionStart: case SITE_LaunchOptionsBoard: case SITE_LaunchOptionsOuter:
        case SITE_LaunchOptionsLocal: case SITE_LaunchOptionsComplete: continue;
        case SITE_ServerSelectConfirm:
            memcpy(&server_select_confirm,&sites[i].address,sizeof(server_select_confirm)); continue;
        case SITE_CameraClear: memcpy(&live_camera_clear,&sites[i].address,sizeof(live_camera_clear)); continue;
        case SITE_UriCtor: memcpy(&transport_uri_ctor,&sites[i].address,sizeof(transport_uri_ctor)); continue;
        case SITE_UriAbsolute: memcpy(&transport_uri_absolute,&sites[i].address,sizeof(transport_uri_absolute)); continue;
        case SITE_UriIsAbsolute: memcpy(&transport_uri_is_absolute,&sites[i].address,sizeof(transport_uri_is_absolute)); continue;
        case SITE_BestGetUri: memcpy(&transport_best_get,&sites[i].address,sizeof(transport_best_get)); continue;
        case SITE_BestSetUri: memcpy(&transport_best_set,&sites[i].address,sizeof(transport_best_set)); continue;
        case SITE_HttpGetUri: memcpy(&transport_http_get,&sites[i].address,sizeof(transport_http_get)); continue;
        case SITE_HttpSetUri: memcpy(&transport_http_set,&sites[i].address,sizeof(transport_http_set)); continue;
        case SITE_SdkRegister:
            memcpy(&sdk_register,&sites[i].address,sizeof(sdk_register)); continue;
        case SITE_SdkUserInfo:
            memcpy(&sdk_cached_user_info,&sites[i].address,sizeof(sdk_cached_user_info)); continue;
        case SITE_LuaDoString:
            memcpy(&lua_do_string,&sites[i].address,sizeof(lua_do_string)); continue;
        case SITE_Start: patches[n]=make_patch(base,i,3,(const void *)start_replacement); break;
        case SITE_InfoEnableSdk: case SITE_AppEnableSdk: patches[n]=make_patch(base,i,0,NULL); break;
        case SITE_InfoTLS: hook=25; callback=(const void *)live_info_tls; original_slot=&live_info_tls_original; break;
        case SITE_InfoKcp: hook=26; callback=(const void *)live_info_kcp; original_slot=&live_info_kcp_original; break;
        case SITE_NetKcp: hook=27; callback=(const void *)live_net_kcp; original_slot=&live_net_kcp_original; break;
        case SITE_NetSsl: hook=28; callback=(const void *)live_net_ssl; original_slot=&live_net_ssl_original; break;
        case SITE_InfoLogUrl: case SITE_AppLogUrl: patches[n]=make_patch(base,i,3,(const void *)log_replacement); break;
        case SITE_CameraFade: hook=29; callback=(const void *)live_camera_fade; original_slot=&live_camera_fade_original; break;
        case SITE_NpcFade: hook=30; callback=(const void *)live_npc_fade; original_slot=&live_npc_fade_original; break;
        case SITE_RequestUrl: hook=0; callback=(const void *)request_replacement; original_slot=&request_original; break;
        case SITE_RequestUrlTT2: hook=1; callback=(const void *)request_tt2_replacement; original_slot=&request_tt2_original; break;
        case SITE_HttpGetJson: hook=2; callback=(const void *)get_json_replacement; original_slot=&get_json_original; break;
        case SITE_SdkTrigger: hook=3; callback=(const void *)trigger_replacement; original_slot=&trigger_original; break;
        case SITE_SdkManagerLogin:
            if (!sites[SITE_SdkUserInfo].address || !sites[SITE_SdkUserInfo].method) return 0;
            hook=31; callback=(const void *)sdk_manager_login_replacement; original_slot=&sdk_manager_login_original; break;
        case SITE_LaunchOptionsOpen:
            if (!sites[SITE_LaunchOptionsBoard].method || !sites[SITE_LaunchOptionsOuter].method ||
                !sites[SITE_LaunchOptionsLocal].method || !sites[SITE_LaunchOptionsComplete].method ||
                !bind_export(runtime_module,"il2cpp_runtime_invoke",&rt.invoke,sizeof(rt.invoke)) ||
                !bind_export(runtime_module,"il2cpp_class_from_type",&rt.class_from_type,sizeof(rt.class_from_type)) ||
                !bind_export(runtime_module,"il2cpp_object_new",&rt.object_new,sizeof(rt.object_new)) ||
                !bind_export(runtime_module,"il2cpp_gchandle_new",&rt.gc_new,sizeof(rt.gc_new)) ||
                !bind_export(runtime_module,"il2cpp_gchandle_get_target",&rt.gc_target,sizeof(rt.gc_target)) ||
                !bind_export(runtime_module,"il2cpp_gchandle_free",&rt.gc_free,sizeof(rt.gc_free))) return 0;
            hook=35; callback=(const void *)launch_options_open; original_slot=&launch_options_open_original; break;
        case SITE_ServerSelectStart:
            if (!sites[SITE_ServerSelectConfirm].address) return 0;
            if (local_account && !rt.invoke &&
                !bind_export(runtime_module,"il2cpp_runtime_invoke",&rt.invoke,sizeof(rt.invoke))) return 0;
            hook=32; callback=(const void *)server_select_start; original_slot=&server_select_start_original; break;
        case SITE_AntiHXInit:
            if (!sites[SITE_AntiHXSet].address) return 0;
            hook=33; callback=(const void *)anti_hx_init; original_slot=&anti_hx_init_original; break;
        case SITE_AntiHXSet:
            hook=34; callback=(const void *)anti_hx_set; original_slot=&anti_hx_set_original; break;
        case SITE_LuaStart:
            if (!sites[SITE_LuaDoString].address) return 0;
            hook=7; callback=(const void *)lua_start_replacement; original_slot=&lua_start_original; break;
        case SITE_LoadOriginal: hook=8; callback=(const void *)load_original_callback; original_slot=&load_original; break;
        case SITE_LoadDhao: hook=9; callback=(const void *)load_dhao_callback; original_slot=&load_dhao; break;
        case SITE_LoadMeta: hook=10; callback=(const void *)load_meta_callback; original_slot=&load_meta; break;
        case SITE_SdkFactory: hook=11; callback=(const void *)local_sdk_factory; original_slot=&sdk_factory_original; break;
        case SITE_SdkInitialize: hook=12; callback=(const void *)local_sdk_initialize; original_slot=&sdk_initialize_original; break;
        case SITE_SdkInit: hook=13; callback=(const void *)local_sdk_init; original_slot=&sdk_init_original; break;
        case SITE_SdkLogin: hook=14; callback=(const void *)local_sdk_login; original_slot=&sdk_login_original; break;
        case SITE_SdkLogout: hook=15; callback=(const void *)local_sdk_logout; original_slot=&sdk_logout_original; break;
        case SITE_SdkGetData: hook=16; callback=(const void *)local_sdk_get_data; original_slot=&sdk_get_original; break;
        case SITE_SdkSetData: hook=17; callback=(const void *)local_sdk_set_data; original_slot=&sdk_set_original; break;
        case SITE_SdkRegion: hook=18; callback=(const void *)local_sdk_region; original_slot=&sdk_region_original; break;
        case SITE_BestSend: hook=19; callback=(const void *)transport_best_send; original_slot=&transport_best_original; break;
        case SITE_HttpSend: hook=20; callback=(const void *)transport_http_send; original_slot=&transport_http_original; break;
        case SITE_UnityUrl: hook=21; callback=(const void *)transport_unity_url; original_slot=&transport_unity_original; break;
        case SITE_PersistentPath:
            patches[n]=make_patch(base,i,3,(const void *)restart_persistent_path); break;
        case SITE_RestartFullPath:
            if (!prepare_restart_paths()) return 0;
            hook=22; callback=(const void *)restart_full_path; original_slot=&restart_full_path_original; break;
        case SITE_CapturePack: hook=23; callback=(const void *)capture_pack; original_slot=&capture_pack_original; break;
        case SITE_CaptureUnpack: hook=24; callback=(const void *)capture_unpack; original_slot=&capture_unpack_original; break;
        default: return 0;
        }
        if (hook>=0) {
            if (!prepare_hook(base,i,callback,(size_t)hook,&patches[n])) return 0;
            memcpy(original_slot,&hook_pages[hook],sizeof(void *));
        }
        if (!patches[n].length) return 0;
        ++n;
    }
    if (!apply_patches(patches,n)) return 0;
    for (i=0;i<SITE_COUNT;++i) if (staged[i]) site_installed[i]=1;
    return 1;
}
static SRWLOCK runtime_patch_lock=SRWLOCK_INIT;
static void refresh_runtime_patches(const char *stage,int require_complete) {
    int valid; size_t pending,i;
    AcquireSRWLockExclusive(&runtime_patch_lock);
    log_line("Runtime patch stage: %s",stage);
    valid=resolve_available_sites(0) && install_patches(runtime_module);
    pending=pending_site_count();
    if (require_complete && pending) {
        for (i=0;i<SITE_COUNT;++i) if (site_enabled(i) && !site_installed[i])
            log_line("Required method still pending at Lua startup: %s",method_specs[i].name);
        valid=0;
    }
    if (valid) log_line("Runtime patch stage complete; pending=%llu",(unsigned long long)pending);
    ReleaseSRWLockExclusive(&runtime_patch_lock);
    if (!valid) { error("Runtime staged method/signature/prologue mismatch; game startup stopped"); ExitProcess(1); }
    if (require_complete && runtime_controls_enabled && !InterlockedExchange(&live_settings_ready,1)) notify_runtime_status();
}
static void finish_initialization(void) {
    LONG previous=InterlockedCompareExchange(&patches_ready,-1,0);
    if (previous==1) return;
    if (previous==-1) { error("Concurrent/reentrant initialization patch transaction"); ExitProcess(1); }
    if (!resolve_runtime_contracts() || !resolve_available_sites(1) || !install_patches(runtime_module)) {
        error("Runtime bootstrap method/signature/prologue mismatch; game startup stopped"); ExitProcess(1);
    }
    log_line("Bootstrap patches installed; pending=%llu; waiting for successful HybridCLR differential loads",
        (unsigned long long)pending_site_count());
    InterlockedExchange(&patches_ready,1);
}
static uintptr_t init_callback(const char *domain_name) {
    uintptr_t result=init_original(domain_name); finish_initialization(); return result;
}
static uintptr_t init_utf16_callback(const char *domain_name) {
    /* Forward an opaque pointer unchanged; original export interprets UTF-16. */
    uintptr_t result=init_utf16_original(domain_name); finish_initialization(); return result;
}
static BYTE *follow_init_thunk(BYTE *address) {
    size_t depth;
    for (depth=0;depth<8;++depth) {
        if (!executable_memory(address,16)) return NULL;
        if (address[0]==0xe9) { int32_t relative; memcpy(&relative,address+1,4); address+=5+relative; continue; }
        if (address[0]==0xff && address[1]==0x25) {
            int32_t relative; BYTE **slot; memcpy(&relative,address+2,4); slot=(BYTE **)(address+6+relative);
            if (!readable_memory(slot,sizeof(address))) return NULL;
            memcpy(&address,slot,sizeof(address)); continue;
        }
        return address;
    }
    return NULL;
}
static int install_bootstrap(HMODULE game) {
    Site site={"il2cpp_init",NULL,{0},NULL}; Patch patches[2]; size_t count=1;
    FARPROC proc=GetProcAddress(game,"il2cpp_init");
    site.address=follow_init_thunk((BYTE *)proc);
    if (!executable_memory(site.address,16)) return 0;
    memcpy(site.expected,site.address,16);
    if (!prepare_hook_at(site.address,&site,(const void *)init_callback,4,&patches[0])) return 0;
    memcpy(&init_original,&hook_pages[4],sizeof(init_original));
    proc=GetProcAddress(game,"il2cpp_init_utf16");
    if (proc) {
        site.name="il2cpp_init_utf16"; site.address=follow_init_thunk((BYTE *)proc);
        if (!site.address || site.address==patches[0].address) return 0;
        memcpy(site.expected,site.address,16);
        if (!prepare_hook_at(site.address,&site,(const void *)init_utf16_callback,6,&patches[1])) return 0;
        memcpy(&init_utf16_original,&hook_pages[6],sizeof(init_utf16_original)); ++count;
    }
    return apply_patches(patches,count);
}
static int read_boolean(const wchar_t *path, const wchar_t *key, int fallback) {
    wchar_t value[16], def[2]={(wchar_t)(L'0'+fallback),0};
    GetPrivateProfileStringW(L"shell", key, def, value, 16, path);
    if (!wcscmp(value,L"0")) return 0;
    if (!wcscmp(value,L"1")) return 1;
    return -1;
}
static int normalize_api_url_text(wchar_t *text) {
    size_t i;
    if (wcsncmp(text,L"http://",7) && wcsncmp(text,L"https://",8)) return 0;
    for (i=0;text[i];++i) if (text[i]<=32) return 0;
    while (i && text[i-1]==L'/') text[--i]=0;
    return i>(!wcsncmp(text,L"https://",8)?8u:7u);
}
static int normalize_api_url(void) { return normalize_api_url_text(api_url); }
/* Old INI is a read-only fallback. Explicit settings actions save the new filename. */
static int legacy_config_path(const wchar_t *path,wchar_t *legacy,size_t capacity) {
    const wchar_t *name=wcsrchr(path,L'\\'); size_t prefix;
    if (!name || _wcsicmp(name+1,L"LurukaPS-client.ini")) return 0;
    prefix=(size_t)(name-path)+1;
    if (prefix+sizeof(L"cbt3-shell.ini")/sizeof(wchar_t)>capacity) return 0;
    memcpy(legacy,path,prefix*sizeof(wchar_t)); wcscpy(legacy+prefix,L"cbt3-shell.ini");
    return 1;
}
static int read_config(const wchar_t *path) {
    DWORD n; size_t i; wchar_t prefill[130],legacy[32768],language_name[32]; int language;
    if (GetFileAttributesW(path)==INVALID_FILE_ATTRIBUTES && legacy_config_path(path,legacy,32768) &&
        GetFileAttributesW(legacy)!=INVALID_FILE_ATTRIBUTES) {
        path=legacy; log_line("Using legacy client configuration; explicit settings actions save LurukaPS-client.ini");
    }
    GetPrivateProfileStringW(L"shell",L"language",L"auto",language_name,32,path);
    language=ui_language_parse(language_name);
    if (!ui_language_preference_valid(language)) { language=UI_LANG_AUTO; log_line("Unknown UI language; following system display language"); }
    ui_language_apply(language);
    log_line("UI language: preference=%ls effective=%ls",ui_language_name(language),ui_language_name(ui_language_current()));
    redirect_api=read_boolean(path,L"redirect_api",1);
    local_account=read_boolean(path,L"local_account",1);
    redirect_appdata=read_boolean(path,L"redirect_appdata",1);
    redirect_registry=read_boolean(path,L"redirect_registry",1);
    n=GetPrivateProfileStringW(L"shell",L"api_url",L"http://127.0.0.1:20001",api_url,1024,path);
    if (n==1023 || (!normalize_api_url() && redirect_api)) return 0;
    n=GetPrivateProfileStringW(L"shell",L"log_url",L"",log_url,1024,path);
    if (n==1023 || (n && wcsncmp(log_url,L"http://",7) && wcsncmp(log_url,L"https://",8))) return 0;
    for (i=0; log_url[i]; ++i) if (log_url[i]<=32) return 0;
    tcp_only=read_boolean(path,L"tcp_only",1);
    camera_fade=read_boolean(path,L"disable_camera_fade",1);
    capture_messages=read_boolean(path,L"capture_messages",0);
    touch_mode=read_boolean(path,L"touch_mode",0);
    show_debug_server_select=read_boolean(path,L"show_debug_server_select",0);
    anti_hx=read_boolean(path,L"anti_hx",0);
    /* One extra character distinguishes a valid 128-character identity from
     * truncated input. A bad prefill must not prevent correcting it in the UI. */
    n=GetPrivateProfileStringW(L"shell",L"open_id",L"",prefill,130,path);
    selected_open_id[0]=0;
    if (n>=129 || (n && !valid_open_id(prefill)))
        log_line("Ignoring invalid prefilled open_id; enter an account in the dialog (value not logged)");
    else wcscpy(selected_open_id,prefill);
    return anti_hx>=0 && show_debug_server_select>=0 && touch_mode>=0 && capture_messages>=0 && tcp_only>=0 && camera_fade>=0 && redirect_api>=0 && local_account>=0 && redirect_appdata>=0 && redirect_registry>=0;
}
#include "live_settings.h"
#include "launcher_ui.h"
#ifdef SHELL_SELF_TEST
#include "client_paths_tests.h"
static DWORD WINAPI log_test_worker(void *value) {
    int i; DWORD expected=0x1234+(DWORD)(uintptr_t)value;
    for (i=0;i<16;++i) {
        SetLastError(expected);
        log_line("worker%u-%d\ncontinued",(unsigned)(uintptr_t)value,i);
        if (GetLastError()!=expected) return 1;
    }
    return 0;
}
static int log_timestamp_test(void) {
    char long_message[5001]; HANDLE threads[2]; DWORD first=1,second=1;
    log_line("first\nsecond\r\n\nlast");
    memset(long_message,'A',5000); long_message[5000]=0; log_line("%s",long_message);
    log_line("tail\n"); log_line("");
    threads[0]=CreateThread(NULL,0,log_test_worker,(void *)1,0,NULL);
    threads[1]=CreateThread(NULL,0,log_test_worker,(void *)2,0,NULL);
    if (!threads[0] || !threads[1] || WaitForMultipleObjects(2,threads,TRUE,5000)!=WAIT_OBJECT_0) ExitProcess(1);
    GetExitCodeThread(threads[0],&first); GetExitCodeThread(threads[1],&second);
    CloseHandle(threads[0]); CloseHandle(threads[1]);
    return !first && !second;
}
static int client_config_name_test(void) {
    wchar_t directory[MAX_PATH],root[MAX_PATH],current[MAX_PATH],legacy[MAX_PATH],value[128];
    wchar_t saved_api[1024],saved_log[1024],saved_account[129];
    int flags[]={redirect_api,local_account,redirect_appdata,redirect_registry,camera_fade,tcp_only,capture_messages};
    DWORD n; int ok=0;
    wcscpy(saved_api,api_url); wcscpy(saved_log,log_url); wcscpy(saved_account,selected_open_id);
    n=GetTempPathW(MAX_PATH,directory);
    if (!n || n>=MAX_PATH || !GetTempFileNameW(directory,L"lps",0,root) || !DeleteFileW(root) || !CreateDirectoryW(root,NULL)) return 0;
    join_path(current,MAX_PATH,root,L"LurukaPS-client.ini"); join_path(legacy,MAX_PATH,root,L"cbt3-shell.ini");
    if (!WritePrivateProfileStringW(L"shell",L"api_url",L"http://127.0.0.1:20123",legacy) ||
        !WritePrivateProfileStringW(L"shell",L"open_id",L"legacy-account",legacy) ||
        !WritePrivateProfileStringW(L"shell",L"log_url",L"https://log.test/client",legacy) ||
        !WritePrivateProfileStringW(L"shell",L"custom_key",L"preserve-me",legacy)) goto done;
    if (!read_config(current) || capture_messages || wcscmp(api_url,L"http://127.0.0.1:20123") || wcscmp(selected_open_id,L"legacy-account") ||
        GetFileAttributesW(current)!=INVALID_FILE_ATTRIBUTES || !save_config(current)) goto done;
    GetPrivateProfileStringW(L"shell",L"custom_key",L"",value,128,current);
    if (wcscmp(value,L"preserve-me")) goto done;
    GetPrivateProfileStringW(L"shell",L"log_url",L"",value,128,current);
    if (wcscmp(value,L"https://log.test/client")) goto done;
    if (!WritePrivateProfileStringW(L"shell",L"api_url",L"http://127.0.0.1:20124",current) ||
        !read_config(current) || wcscmp(api_url,L"http://127.0.0.1:20124")) goto done;
    GetPrivateProfileStringW(L"shell",L"api_url",L"",value,128,legacy);
    ok=!wcscmp(value,L"http://127.0.0.1:20123");
done:
    DeleteFileW(current); DeleteFileW(legacy); RemoveDirectoryW(root);
    wcscpy(api_url,saved_api); wcscpy(log_url,saved_log); wcscpy(selected_open_id,saved_account);
    redirect_api=flags[0]; local_account=flags[1]; redirect_appdata=flags[2]; redirect_registry=flags[3]; camera_fade=flags[4]; tcp_only=flags[5]; capture_messages=flags[6];
    log_line("Client config names: legacy read-only fallback, new-file priority and lossless migration: %s",ok?"PASS":"FAIL");
    return ok;
}
static int prefill_config_self_test(void) {
    wchar_t directory[MAX_PATH],path[MAX_PATH],value[130],saved[130]; size_t i; int ok;
    DWORD length=GetTempPathW(MAX_PATH,directory);
    if (!length || length>=MAX_PATH || !GetTempFileNameW(directory,L"lps",0,path)) return 0;
    for (i=0;i<129;++i) value[i]=L'a';
    value[129]=0;
    ok=WritePrivateProfileStringW(L"shell",L"open_id",value,path) && read_config(path) && !selected_open_id[0];
    GetPrivateProfileStringW(L"shell",L"open_id",L"",saved,130,path);
    ok=ok && !wcscmp(saved,value); /* Reading must not rewrite the user's INI. */
    value[128]=0;
    ok=ok && WritePrivateProfileStringW(L"shell",L"open_id",value,path) && read_config(path) && !wcscmp(selected_open_id,value);
    for (i=0;i<43;++i) value[i]=0x4e2d;
    value[43]=0; /* 129 UTF-8 bytes, despite fitting the UTF-16 buffer. */
    ok=ok && WritePrivateProfileStringW(L"shell",L"open_id",value,path) && read_config(path) && !selected_open_id[0];
    DeleteFileW(path);
    log_line("Account prefill: invalid input cleared, valid boundary retained and INI unchanged: %s",ok?"PASS":"FAIL");
    return ok;
}
typedef uintptr_t (*TestNineFn)(void *,void *,void *,void *,void *,int32_t,int32_t,void *,void *);
static TestNineFn test_nine_original;
static uintptr_t test_nine_logic(void *a,void *b,void *c,void *d,void *e,int32_t f,int32_t g,void *h,void *i) {
    return (uintptr_t)a+(uintptr_t)b+(uintptr_t)c+(uintptr_t)d+(uintptr_t)e+f+g+(uintptr_t)h+(uintptr_t)i;
}
static uintptr_t test_nine_hook(void *a,void *b,void *c,void *d,void *e,int32_t f,int32_t g,void *h,void *i) {
    return test_nine_original(a,b,c,d,e,f,g,h,i)+1;
}
static int routing_self_test(void) {
    wchar_t out[4096],input[512],expected[512]; size_t i,j,length;
    const wchar_t *endpoints[]={L"patchV1",L"getCdnV1",L"preDownloadConfV1",L"getAccountV1",L"cdntoken",
        L"v1_0/patch",L"v1_0/getcdn",L"v1_0/predownloadconf",L"v1_0/getaccount"};
    const wchar_t *suffixes[]={L"",L"?zoneId=22&url=/version/client/patchV1#fragment",
        L"#fragment?zoneId=22",L"?"};
    const wchar_t *unchanged[]={L"https://cdn.example/chs/windows/30_package_1938420.hash",
        L"https://api.example/sdk/login",L"https://api.example/version/client/patchV10",
        L"https://api.example/version/client/getCdnV1/asset",L"https://api.example/version/client/preDownloadConfV1/",
        L"https://api.example/version/client/getAccountV1.json",L"https://api.example/version/client/cdntokenX",
        L"https://api.example/version/client/PatchV1",L"https://api.example/path?url=/version/client/patchV1",
        L"https://api.example#url=/version/client/getCdnV1",
        L"https://api.example/version/client/v1_0/patch/",L"https://api.example/version/client/v1_0/patches",
        L"https://api.example/version/client/v1_0/getcdn/asset",L"https://api.example/version/client/v1_0/GetCdn",
        L"https://api.example/version/client/v1_0/getaccount.json",L"https://api.example/version/client/v1_00/patch",
        L"https://api.example/version/client/v1_0/%70atch",L"https://api.example/path?url=/version/client/v1_0/patch",
        L"https://cdn.example/chs/windows/30_raw_streaming_package_3217420.hash",L"https:///version/client/patchV1",
        L"http:///version/client/getCdnV1",L"/version/client/patchV1",L"//api.example/version/client/getCdnV1"};
    for (i=0;i<sizeof(endpoints)/sizeof(endpoints[0]);++i) {
        for (j=0;j<sizeof(suffixes)/sizeof(suffixes[0]);++j) {
            swprintf(input,512,L"https://api.example/version/client/%ls%ls",endpoints[i],suffixes[j]);
            swprintf(expected,512,L"http://127.0.0.1:20001/version/client/%ls%ls",endpoints[i],suffixes[j]);
            length=wcslen(expected);
            if (rewrite_discovery(input,wcslen(input),out,4096)!=1 || wcscmp(out,expected)) return 0;
            if (rewrite_discovery(input,wcslen(input),out,length+1)!=1 || wcscmp(out,expected)) return 0;
            if (rewrite_discovery(input,wcslen(input),out,length)!=-1 ||
                rewrite_discovery(input,wcslen(input),out,0)!=-1) return 0;
            if (rewrite_discovery(expected,length,out,4096)!=0 ||
                rewrite_discovery(expected,length,out,0)!=0) return 0;
        }
        swprintf(input,512,L"http://api.example/version/client/%ls",endpoints[i]);
        swprintf(expected,512,L"http://127.0.0.1:20001/version/client/%ls",endpoints[i]);
        if (rewrite_discovery(input,wcslen(input),out,4096)!=1 || wcscmp(out,expected)) return 0;
    }
    for (i=0;i<sizeof(unchanged)/sizeof(unchanged[0]);++i)
        if (rewrite_discovery(unchanged[i],wcslen(unchanged[i]),out,4096)!=0) return 0;
    log_line("Startup routing: 9 exact endpoints, query/fragment, resource/SDK exclusions, idempotence and capacity: PASS");
    return 1;
}
static int identity_test_writes,identity_test_calls,identity_test_seen;
static size_t test_code_offset=0x14,test_info_offset=0x30,test_open_offset=0x18;
static wchar_t identity_test_string[129];
static void *identity_test_class(void *object) { void *klass; memcpy(&klass,object,sizeof(klass)); return klass; }
static const char *identity_test_name(void *klass) { return klass==(void *)1?"MJSDKLoginData":"MJSDKUserInfo"; }
static const char *identity_test_namespace(void *klass) { (void)klass; return "MJUnionSDK"; }
static void *identity_test_field(void *klass,const char *name) {
    if (klass==(void *)1 && !strcmp(name,"userInfo")) return (void *)test_info_offset;
    if (klass==(void *)1 && !strcmp(name,"code")) return (void *)test_code_offset;
    if (klass==(void *)2 && !strcmp(name,"openId")) return (void *)test_open_offset;
    return NULL;
}
static size_t identity_test_offset(void *field) { return (size_t)field; }
static const void *identity_test_type(void *field) {
    return (size_t)field==test_info_offset?"MJUnionSDK.MJSDKUserInfo":(size_t)field==test_code_offset?"System.Int32":"System.String";
}
static char *test_type_name(const void *type) {
    size_t size=strlen(type)+1; char *text=malloc(size); if (text) memcpy(text,type,size); return text;
}
static size_t identity_test_size(void *object) { (void)object; return 48; }
static void identity_test_value(void *object,void *field,void *output) {
    memcpy(output,(BYTE *)object+(size_t)field,(size_t)field==test_code_offset?4:sizeof(void *));
}
static void *identity_test_new(const uint16_t *text,int32_t length) {
    memcpy(identity_test_string,text,(size_t)length*2); identity_test_string[length]=0; return identity_test_string;
}
static void identity_test_barrier(void *object,void **slot,void *value) {
    if (slot==(void **)((BYTE *)object+test_open_offset)) { memcpy(slot,&value,sizeof(value)); ++identity_test_writes; }
}
static void identity_test_original(void *handler,int32_t type,void *data,void *method) {
    void *user,*value; (void)handler; (void)method; ++identity_test_calls;
    memcpy(&user,(BYTE *)data+test_info_offset,sizeof(user)); memcpy(&value,(BYTE *)user+test_open_offset,sizeof(value));
    if (type==login_event && value==identity_test_string && !wcscmp(value,L"offline-test")) identity_test_seen=1;
}
static int identity_self_test(void) {
    BYTE data[96]={0},user[48]={0}; void *klass=(void *)1,*user_pointer=user; int32_t failure=7;
    wchar_t long_text[130],chinese[44]; size_t i;
    for (i=0;i<129;++i) long_text[i]=L'a';
    long_text[129]=0;
    for (i=0;i<43;++i) chinese[i]=L'中';
    chinese[43]=0;
    if (valid_open_id(L"") || valid_open_id(L"   ") || valid_open_id(L" leading") || valid_open_id(long_text) || valid_open_id(chinese)) return 0;
    long_text[128]=0; chinese[42]=0;
    if (!valid_open_id(long_text) || !valid_open_id(chinese)) return 0;
    memcpy(data,&klass,8); klass=(void *)2; memcpy(user,&klass,8); memcpy(data+test_info_offset,&user_pointer,8);
    object_class=identity_test_class; class_name=identity_test_name; class_namespace=identity_test_namespace;
    class_field=identity_test_field; field_offset=identity_test_offset; write_barrier=identity_test_barrier;
    string_new=identity_test_new; trigger_original=identity_test_original;
    rt.field_value=identity_test_value; rt.field_type=identity_test_type;
    rt.type_name=test_type_name; rt.free_memory=free; rt.object_size=identity_test_size; login_event=9;
    wcscpy(selected_open_id,L"offline-test");
    trigger_replacement(NULL,0,data,NULL);
    if (identity_test_calls!=1 || identity_test_writes) return 0;
    trigger_replacement(NULL,login_event,data,NULL);
    if (identity_test_calls!=2 || identity_test_writes!=1 || !identity_test_seen) return 0;
    memcpy(data+test_code_offset,&failure,4); trigger_replacement(NULL,login_event,data,NULL);
    if (identity_test_calls!=3 || identity_test_writes!=1) return 0;
    memset(data+test_info_offset,0,8);
    return !fill_login_identity(data);
}
#include "runtime_tests.h"
#include "server_selection_tests.h"
#include "launch_options_tests.h"
#include "anti_hx_tests.h"
#include "local_sdk_tests.h"
#include "transport_routing_tests.h"
#include "portable_paths_tests.h"
#include "unity_registry_tests.h"
#include "restart_routing_tests.h"
#include "protocol_capture_tests.h"
#include "live_settings_tests.h"
#include "localization_tests.h"
#include "touch_mode_tests.h"
#include "optimization_tests.h"
static int unity_icon_resource_test(void) {
    HINSTANCE host=GetModuleHandleW(NULL);
    HICON ansi=LoadIconA(host,MAKEINTRESOURCEA(103)),wide=LoadIconW(host,MAKEINTRESOURCEW(103));
    HICON small=(HICON)LoadImageW(host,MAKEINTRESOURCEW(103),IMAGE_ICON,
        GetSystemMetrics(SM_CXSMICON),GetSystemMetrics(SM_CYSMICON),LR_SHARED);
    HICON large=(HICON)LoadImageW(host,MAKEINTRESOURCEW(103),IMAGE_ICON,0,0,LR_DEFAULTSIZE|LR_SHARED);
    HICON fallback96=(HICON)LoadImageW(host,MAKEINTRESOURCEW(103),IMAGE_ICON,96,96,LR_SHARED);
    HICON fallback192=(HICON)LoadImageW(host,MAKEINTRESOURCEW(103),IMAGE_ICON,192,192,LR_SHARED);
    ICONINFO info={0}; int ok=ansi && wide && small && large && fallback96 && fallback192 && GetIconInfo(wide,&info);
    if (info.hbmMask) DeleteObject(info.hbmMask);
    if (info.hbmColor) DeleteObject(info.hbmColor);
    log_line("Unity icon resource 103: ANSI/Unicode, launcher icons and 96/192px fallback: %s",ok?"PASS":"FAIL");
    return ok;
}
static int self_test(void) {
    BYTE *page=VirtualAlloc(NULL,4096,MEM_RESERVE|MEM_COMMIT,PAGE_READWRITE);
    Patch patches[2]; DWORD previous; MEMORY_BASIC_INFORMATION info; int ok;
    typedef int (*TestFn)(void);
    if (!page) return 1;
    if (!report_dpi_awareness()) { VirtualFree(page,0,MEM_RELEASE); return 1; }
    {
        HMODULE host=GetModuleHandleW(NULL);
        FARPROC nv=GetProcAddress(host,"NvOptimusEnablement");
        FARPROC amd=GetProcAddress(host,"AmdPowerXpressRequestHighPerformance");
        DWORD nv_value=0,amd_value=0;
        if (nv) memcpy(&nv_value,(const void *)nv,sizeof(nv_value));
        if (amd) memcpy(&amd_value,(const void *)amd,sizeof(amd_value));
        if (nv_value!=1 || amd_value!=1) { VirtualFree(page,0,MEM_RELEASE); return 1; }
        log_line("Hybrid-GPU EXE exports: PASS");
    }
    if (!unity_icon_resource_test()) { VirtualFree(page,0,MEM_RELEASE); return 1; }
    memset(patches,0,sizeof(patches));
    page[0]=0xb8; page[1]=7; page[5]=0xc3;
    page[32]=0xb8; page[33]=9; page[37]=0xc3;
    patches[0].address=page; patches[0].length=6; patches[0].name="test A";
    memcpy(patches[0].before,page,6); memcpy(patches[0].after,page+32,6);
    patches[1].address=page+64; patches[1].length=1; patches[1].name="test B";
    patches[1].before[0]=0xff; patches[1].after[0]=0xc3;
    VirtualProtect(page,4096,PAGE_EXECUTE_READ,&previous);
    ok=!apply_patches(patches,2) && ((TestFn)page)()==7;
    ok=ok && apply_patches(patches,1) && ((TestFn)page)()==9;
    VirtualQuery(page,&info,sizeof(info)); ok=ok && info.Protect==PAGE_EXECUTE_READ;
    ok=ok && write_code(page,patches[0].before,6) && ((TestFn)page)()==7;
    if (!write_code(page,(const BYTE *)"\x48\x89\x5c\x24\x08",5)) ok=0;
    {
        BYTE jump[14]; Site test_site={"nine-argument trampoline",NULL,{0},NULL}; Patch hook;
        absolute_jump(jump,(const void *)test_nine_logic);
        if (!write_code(page+5,jump,14)) ok=0;
        memcpy(test_site.expected,page,16);
        if (!prepare_hook_at(page,&test_site,(const void *)test_nine_hook,0,&hook)) ok=0;
        else {
            memcpy(&test_nine_original,&hook_pages[0],sizeof(test_nine_original));
            ok=ok && apply_patches(&hook,1) && ((TestNineFn)page)((void *)1,(void *)2,(void *)3,(void *)4,(void *)5,6,7,(void *)8,(void *)9)==46;
            if (!write_code(page,hook.before,hook.length)) ok=0;
            ok=ok && ((TestNineFn)page)((void *)1,(void *)2,(void *)3,(void *)4,(void *)5,6,7,(void *)8,(void *)9)==45;
            release_hook_slot(0);
        }
    }
    ok=ok && client_config_name_test() && launch_switches_test() && prefill_config_self_test() && routing_self_test() && identity_self_test() && assembly_manifest_test() && runtime_resolution_test(page) && staged_loading_test(page+512) && local_sdk_self_test() && transport_routing_test(page) && bootstrap_trampoline_test(page+128) && server_selection_self_test() && anti_hx_self_test();
    VirtualFree(page,0,MEM_RELEASE);
    log_line("Patch transaction, executable code and page protection: %s",ok?"PASS":"FAIL");
    log_line("Selective discovery routing and 9-argument Win64 trampoline: %s",ok?"PASS":"FAIL");
    log_line("Local identity validation, GC field assignment and callback ordering: %s",ok?"PASS":"FAIL");
    log_line("Dynamic metadata versions, overload guards and init bootstrap: %s",ok?"PASS":"FAIL");
    log_line("Deferred scripting assembly lookup and manifest validation: %s",ok?"PASS":"FAIL");
    return ok?0:1;
}
#endif
int WINAPI wWinMain(HINSTANCE instance,HINSTANCE previous,LPWSTR command,int show) {
    wchar_t dir[32768], path[32768],data_dir[32768]; wchar_t **argv; int argc,i,rc=1;
    Image image={INVALID_HANDLE_VALUE,NULL,NULL,0}, metadata={INVALID_HANDLE_VALUE,NULL,NULL,0};
    HMODULE unity=NULL,game=NULL; FARPROC procedure;
    UnityMainFn unity_main=NULL; (void)previous;
    argv=CommandLineToArgvW(GetCommandLineW(),&argc);
    if (!argv) return error("Cannot parse arguments");
    for (i=1;i<argc;++i) if (!wcscmp(argv[i],L"--check") || !wcscmp(argv[i],L"--self-test") || !wcscmp(argv[i],L"--launch-options-test") || !wcscmp(argv[i],L"--help") || !wcscmp(argv[i],L"--ui-smoke-test") || !wcscmp(argv[i],L"--portable-test") || !wcscmp(argv[i],L"--registry-test") || !wcscmp(argv[i],L"--dpi-check")) check_mode=1;
    for (i=1;i<argc;++i) if (!wcscmp(argv[i],L"--console")) {
        if (AllocConsole() || AttachConsole(ATTACH_PARENT_PROCESS)) {
            FILE *stream; stream=_wfreopen(L"CONOUT$",L"w",stderr); (void)stream;
        }
    }
    if (!executable_directory(dir,32768)) goto done;
    for (i=1;i<argc;++i) {
        if (!wcscmp(argv[i],L"--dpi-check")) { rc=report_dpi_awareness()?0:1; goto done; }
#ifdef SHELL_SELF_TEST
        if (!wcscmp(argv[i],L"--launch-options-test")) { rc=launch_options_self_test()?0:1; goto done; }
        if (!wcscmp(argv[i],L"--client-paths-test")) { rc=i+1<argc && client_paths_test(argv[i+1])?0:1; goto done; }
        if (!wcscmp(argv[i],L"--localization-test")) { rc=i+1<argc && localization_test(argv[i+1])?0:1; goto done; }
        if (!wcscmp(argv[i],L"--live-settings-test")) { rc=i+1<argc && live_settings_test(argv[i+1])?0:1; goto done; }
        if (!wcscmp(argv[i],L"--live-ui-smoke-test")) { rc=i+1<argc && live_ui_smoke_test(argv[i+1])?0:1; goto done; }
        if (!wcscmp(argv[i],L"--live-ui-preview")) {
            if (i+1>=argc || !read_config(argv[i+1])) goto done;
            runtime_controls_enabled=1; InterlockedExchange(&live_settings_ready,1);
            rc=show_settings_dialog_mode(instance,argv[i+1],1)>=0?0:1; goto done;
        }
        if (!wcscmp(argv[i],L"--log-test")) {
            if (i+1>=argc || !(log_file=_wfopen(argv[i+1],L"wb"))) goto done;
            rc=log_timestamp_test()?0:1; goto done;
        }
        if (!wcscmp(argv[i],L"--restart-test")) {
            if (i+1<argc) { log_file=_wfopen(argv[i+1],L"wb"); if (!log_file) goto done; }
            log_line("Restart test Sandboxie module: %s",GetModuleHandleW(L"SbieDll.dll")?"present":"absent");
            rc=restart_routing_test()?0:1; goto done;
        }
        if (!wcscmp(argv[i],L"--restart-marker-check")) {
            rc=i+1<argc && GetFileAttributesW(argv[i+1])!=INVALID_FILE_ATTRIBUTES?0:1; goto done;
        }
        if (!wcscmp(argv[i],L"--ui-smoke-test")) {
            wchar_t temporary[MAX_PATH],fixture[MAX_PATH],saved[129]; int shown;
            DWORD n=GetTempPathW(MAX_PATH,temporary);
            if (!n || n>=MAX_PATH || !GetTempFileNameW(temporary,L"lps",0,fixture)) goto done;
            account_dialog_smoke=1;
            shown=show_settings_dialog(instance,fixture);
            GetPrivateProfileStringW(L"shell",L"open_id",L"",saved,129,fixture);
            rc=shown==1 && !wcscmp(selected_open_id,L"ui-smoke-account")?0:1;
            if (wcscmp(saved,L"ui-smoke-account") || !read_config(fixture) || !capture_messages || redirect_api || local_account ||
                redirect_appdata || redirect_registry || camera_fade || tcp_only || !touch_mode || !show_debug_server_select || !anti_hx) rc=1;
            DeleteFileW(fixture);
            log_line("Native account dialog smoke test: %s",rc?"FAIL":"PASS"); goto done;
        }
        if (!wcscmp(argv[i],L"--ui-preview")) {
            if (i+1>=argc || !read_config(argv[i+1])) { error("UI preview requires a valid fixture INI"); goto done; }
            rc=show_settings_dialog(instance,argv[i+1])>=0?0:1; goto done;
        }
        if (!wcscmp(argv[i],L"--self-test")) { rc=self_test(); goto done; }
        if (!wcscmp(argv[i],L"--capture-test")) {
            rc=i+1<argc && protocol_capture_test(argv[i+1])?0:1; goto done;
        }
        if (!wcscmp(argv[i],L"--optimization-test")) {
            rc=i+1<argc && hook_pool_test() && capture_cache_test(argv[i+1]) && runtime_notifications_test(argv[i+1])?0:1; goto done;
        }
        if (!wcscmp(argv[i],L"--touch-mode-test")) {
            rc=i+1<argc && touch_mode_test(argv[i+1])?0:1; goto done;
        }
        if (!wcscmp(argv[i],L"--portable-test")) {
            if (i+1<argc) { log_file=_wfopen(argv[i+1],L"wb"); if (!log_file) goto done; }
            log_line("Portable test Sandboxie module: %s",GetModuleHandleW(L"SbieDll.dll")?"present":"absent");
            rc=portable_paths_test()?0:1; goto done;
        }
        if (!wcscmp(argv[i],L"--registry-test")) {
            if (i+1<argc) { log_file=_wfopen(argv[i+1],L"wb"); if (!log_file) goto done; }
            log_line("Registry test Sandboxie module: %s",GetModuleHandleW(L"SbieDll.dll")?"present":"absent");
            rc=unity_registry_test()?0:1; goto done;
        }
#else
        if (!wcscmp(argv[i],L"--self-test") || !wcscmp(argv[i],L"--capture-test") || !wcscmp(argv[i],L"--ui-smoke-test") || !wcscmp(argv[i],L"--ui-preview") || !wcscmp(argv[i],L"--portable-test") || !wcscmp(argv[i],L"--registry-test") || !wcscmp(argv[i],L"--restart-test") || !wcscmp(argv[i],L"--restart-marker-check") || !wcscmp(argv[i],L"--log-test") || !wcscmp(argv[i],L"--live-settings-test") || !wcscmp(argv[i],L"--live-ui-smoke-test") || !wcscmp(argv[i],L"--live-ui-preview") || !wcscmp(argv[i],L"--localization-test")) {
            log_line("Self-tests are not included in this build; use build.ps1 -SelfTest"); goto done;
        }
#endif
        if (!wcscmp(argv[i],L"--client-paths-test")) {
            log_line("Self-tests are not included in this build; use build.ps1 -SelfTest"); goto done;
        }
        if (!wcscmp(argv[i],L"--touch-mode-test") || !wcscmp(argv[i],L"--optimization-test")) {
            log_line("Self-tests are not included in this build; use build.ps1 -SelfTest"); goto done;
        }
        if (!wcscmp(argv[i],L"--help")) {
            log_line("Place LurukaPS.exe and LurukaPS-client.ini beside AzurPromilia_Data (preferred), or a single AzurPromilia*_Data folder such as AzurPromiliaJP_Data.\nAppData I/O is redirected into LuruksPSData in this directory.\n--check <game-directory>: validate without loading/executing DLLs\n--dpi-check: verify DPI awareness without loading Unity\n--console: show log console");
#ifdef SHELL_SELF_TEST
            log_line("--self-test: patch engine test\n--ui-smoke-test: native account dialog test, no Unity\n--portable-test: isolated native filesystem redirection test, no Unity\n--registry-test: temporary registry redirection test, no Unity");
#endif
            rc=0; goto done;
        }
        if (!wcscmp(argv[i],L"--check")) {
            DWORD length;
            if (i+1>=argc) { error("--check requires game directory"); goto done; }
            length=GetFullPathNameW(argv[++i],32768,dir,NULL);
            if (!length || length>=32768) { error("Invalid/overlong game directory"); goto done; }
        }
    }
    if (!join_path(path,32768,dir,L"LurukaPS-client.log")) goto done;
    /* --check is read-only, including the supplied client directory. */
    if (!check_mode) log_file=_wfopen(path,L"ab");
    log_line("LurukaPS Client");
    (void)report_dpi_awareness();
    log_line("Hybrid-GPU high-performance hints: NVIDIA=1 AMD=1; actual adapter is reported in Player.log");
    if (!join_path(path,32768,dir,L"LurukaPS-client.ini") || !read_config(path)) { error("Invalid LurukaPS-client.ini"); goto done; }
    {
        TextId result=find_client_data_directory(dir,data_dir,32768);
        if (result!=TXT_NONE) { client_path_error(result,dir); goto done; }
        log_client_path("Client data directory",data_dir);
        configure_client_profile(data_dir);
    }
    if (!join_path(path,32768,dir,L"GameAssembly.dll") || !open_image(&image,path)) { error("Cannot open GameAssembly.dll"); goto done; }
    if (!verify_il2cpp_image(&image)) { error("Unsupported IL2CPP PE/exports; no patches applied"); goto done; }
    if (!join_path(path,32768,data_dir,L"ScriptingAssemblies.json")) {
        SetLastError(ERROR_FILENAME_EXCED_RANGE); client_path_error(TXT_ERROR_CLIENT_PATH_LENGTH,data_dir); goto done;
    }
    if (!read_assembly_manifest(path)) {
        client_path_error(TXT_ERROR_CLIENT_MANIFEST,path); goto done;
    }
    {
        if (!join_path(path,32768,data_dir,L"il2cpp_data\\Metadata\\global-metadata.dat")) {
            SetLastError(ERROR_FILENAME_EXCED_RANGE); client_path_error(TXT_ERROR_CLIENT_PATH_LENGTH,data_dir); goto done;
        }
        if (!open_image(&metadata,path)) { client_path_error(TXT_ERROR_CLIENT_METADATA,path); goto done; }
    }
    {
        Image player={INVALID_HANDLE_VALUE,NULL,NULL,0};
        int valid=join_path(path,32768,dir,L"UnityPlayer.dll") && open_image(&player,path) && pe_header(&player);
        close_image(&player);
        if (!valid) { error("Missing/invalid Windows x64 UnityPlayer.dll"); goto done; }
    }
    if (check_mode) { log_line("CHECK PASS; no DLL loaded, no game started"); rc=0; goto done; }
    if (!join_path(path,32768,dir,L"LurukaPS-client.ini")) goto done;
    {
        int shown=show_settings_dialog(instance,path);
        if (shown<=0) { if (shown<0) error("Cannot open account input dialog"); else rc=0; goto done; }
    }
    runtime_controls_enabled=1;
    if (!open_protocol_capture(dir,NULL)) { error("Cannot open protocol capture JSONL"); goto done; }
    if (!SetCurrentDirectoryW(dir) || !SetDllDirectoryW(dir)) { error("Cannot set game directory"); goto done; }
    if (redirect_appdata && !install_portable_paths()) { error("Cannot install process-local AppData redirection"); goto done; }
    if (!join_path(path,32768,dir,L"UnityPlayer.dll")) goto done;
    unity=LoadLibraryExW(path,NULL,LOAD_WITH_ALTERED_SEARCH_PATH);
    if (!unity) { error("Cannot load UnityPlayer.dll"); goto done; }
    if (redirect_registry && !install_unity_registry(unity)) { error("Cannot redirect Unity registry imports"); goto done; }
    procedure=GetProcAddress(unity,"UnityMain");
    memcpy(&unity_main,&procedure,sizeof(unity_main));
    if (!unity_main) { error("UnityPlayer.dll has no UnityMain export"); goto done; }
    if (!join_path(path,32768,dir,L"GameAssembly.dll")) goto done;
    game=LoadLibraryExW(path,NULL,LOAD_WITH_ALTERED_SEARCH_PATH);
    if (!game) { error("Cannot load GameAssembly.dll"); goto done; }
    procedure=GetProcAddress(game,"il2cpp_string_new_utf16");
    memcpy(&string_new,&procedure,sizeof(string_new));
    procedure=GetProcAddress(game,"il2cpp_gc_wbarrier_set_field"); memcpy(&write_barrier,&procedure,sizeof(write_barrier));
    procedure=GetProcAddress(game,"il2cpp_object_get_class"); memcpy(&object_class,&procedure,sizeof(object_class));
    procedure=GetProcAddress(game,"il2cpp_class_get_field_from_name"); memcpy(&class_field,&procedure,sizeof(class_field));
    procedure=GetProcAddress(game,"il2cpp_field_get_offset"); memcpy(&field_offset,&procedure,sizeof(field_offset));
    procedure=GetProcAddress(game,"il2cpp_class_get_name"); memcpy(&class_name,&procedure,sizeof(class_name));
    procedure=GetProcAddress(game,"il2cpp_class_get_namespace"); memcpy(&class_namespace,&procedure,sizeof(class_namespace));
    if (!write_barrier || !object_class || !class_field || !field_offset || !class_name || !class_namespace) {
        error("Missing IL2CPP identity/GC exports; Unity will not start"); goto done;
    }
    runtime_module=game;
    if (!string_new || !bind_runtime_api(game) || !install_bootstrap(game)) { error("Native patch validation/installation failed; Unity will not start"); goto done; }
    log_line("Initialization hook installed; UnityMain will initialize metadata, then resolve/install semantic patches.");
    if (!join_path(path,32768,dir,L"LurukaPS-client.ini") || !start_runtime_settings_window(path)) {
        error("Cannot open runtime settings window"); goto done;
    }
    rc=unity_main(instance,data_dir,command,show);
    if (!InterlockedCompareExchange(&patches_ready,0,0)) { error("Unity returned without completing runtime patch initialization"); rc=1; }
    log_line("UnityMain returned %d",rc);
done:
    stop_runtime_settings_window();
    close_protocol_capture();
    close_image(&image);
    close_image(&metadata);
    /* Let process termination unload Unity; plugins/threads may still own DLLs. */
    if (log_file) fclose(log_file);
    LocalFree(argv);
    return rc;
}
