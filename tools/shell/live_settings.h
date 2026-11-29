typedef struct { int tcp,capture,api,fade; wchar_t open_id[129]; } LiveSettings;
static SRWLOCK live_commit_lock=SRWLOCK_INIT;
static volatile LONG config_sequence;
/* Windows writes an existing ANSI profile in the active code page. Stage as
 * UTF-16 so every valid open_id survives saving, including surrogate pairs. */
static int stage_config_text(const wchar_t *source,const wchar_t *temporary) {
    HANDLE file=INVALID_HANDLE_VALUE; BYTE *bytes=NULL; wchar_t *text=NULL; LARGE_INTEGER size;
    DWORD read=0,written=0,error=ERROR_SUCCESS; int length=0,ok=0; size_t start=0; UINT encoding=CP_ACP;
    const BYTE bom[]={0xff,0xfe};
    if (source) {
        file=CreateFileW(source,GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,NULL,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,NULL);
        if (file==INVALID_HANDLE_VALUE) goto done;
        if (!GetFileSizeEx(file,&size)) goto done;
        if (size.QuadPart<0 || size.QuadPart>INT32_MAX) { SetLastError(ERROR_FILE_TOO_LARGE); goto done; }
        bytes=malloc((size_t)size.QuadPart+2);
        if (!bytes) { SetLastError(ERROR_NOT_ENOUGH_MEMORY); goto done; }
        if (!ReadFile(file,bytes,(DWORD)size.QuadPart,&read,NULL) || read!=(DWORD)size.QuadPart) goto done;
        CloseHandle(file); file=INVALID_HANDLE_VALUE;
        if (read>=2 && bytes[0]==0xff && bytes[1]==0xfe) {
            if (read%2) { SetLastError(ERROR_INVALID_DATA); goto done; }
            length=(int)(read/2-1); text=malloc(((size_t)length+1)*sizeof(wchar_t));
            if (text) memcpy(text,bytes+2,(size_t)length*sizeof(wchar_t));
        } else if (read) {
            if (read>=3 && bytes[0]==0xef && bytes[1]==0xbb && bytes[2]==0xbf) { start=3; encoding=CP_UTF8; }
            if (read>start) {
                length=MultiByteToWideChar(encoding,MB_ERR_INVALID_CHARS,(const char *)bytes+start,(int)(read-start),NULL,0);
                if (!length) goto done;
                text=malloc(((size_t)length+1)*sizeof(wchar_t));
                if (text && !MultiByteToWideChar(encoding,MB_ERR_INVALID_CHARS,(const char *)bytes+start,(int)(read-start),text,length)) goto done;
            }
        }
        if (length && !text) { SetLastError(ERROR_NOT_ENOUGH_MEMORY); goto done; }
    }
    file=CreateFileW(temporary,GENERIC_WRITE,0,NULL,TRUNCATE_EXISTING,FILE_ATTRIBUTE_NORMAL,NULL);
    if (file==INVALID_HANDLE_VALUE || !WriteFile(file,bom,sizeof(bom),&written,NULL) || written!=sizeof(bom)) goto done;
    if (length && (!WriteFile(file,text,(DWORD)length*sizeof(wchar_t),&written,NULL) || written!=(DWORD)length*sizeof(wchar_t))) goto done;
    ok=1;
done:
    error=GetLastError(); if (file!=INVALID_HANDLE_VALUE) CloseHandle(file);
    free(bytes); free(text); SetLastError(error); return ok;
}
static void snapshot_live_settings(LiveSettings *value) {
    AcquireSRWLockShared(&settings_lock);
    value->tcp=setting_enabled(&tcp_only); value->capture=setting_enabled(&capture_messages);
    value->api=setting_enabled(&redirect_api); value->fade=setting_enabled(&camera_fade);
    wcscpy(value->open_id,selected_open_id);
    ReleaseSRWLockShared(&settings_lock);
}
/* Stage beside the INI and replace only after every write succeeds. Preserve
 * unknown sections/keys and legacy migration; a failed save changes no policy. */
static int save_config_values(const wchar_t *path,const LiveSettings *value) {
    wchar_t temporary[32768],legacy[32768]; const wchar_t *slash=wcsrchr(path,L'\\'),*source=path;
    HANDLE file=INVALID_HANDLE_VALUE; DWORD failure=ERROR_INVALID_NAME; size_t prefix,i; int attempt,ok=0; const char *stage="copy source";
    struct { const wchar_t *key; int value; } flags[]={
        {L"redirect_api",value->api},{L"local_account",local_account},
        {L"redirect_appdata",redirect_appdata},{L"redirect_registry",redirect_registry},
        {L"disable_camera_fade",value->fade},{L"tcp_only",value->tcp},{L"capture_messages",value->capture}};
    if (!slash) { SetLastError(failure); return 0; }
    prefix=(size_t)(slash-path)+1;
    if (prefix>32768-80) { SetLastError(ERROR_FILENAME_EXCED_RANGE); return 0; }
    memcpy(temporary,path,prefix*sizeof(wchar_t));
    for (attempt=0;attempt<16;++attempt) {
        swprintf(temporary+prefix,32768-prefix,L".LurukaPS-%lu-%lu.tmp",(unsigned long)GetCurrentProcessId(),
            (unsigned long)InterlockedIncrement(&config_sequence));
        file=CreateFileW(temporary,GENERIC_WRITE,0,NULL,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,NULL);
        if (file!=INVALID_HANDLE_VALUE || GetLastError()!=ERROR_FILE_EXISTS) break;
    }
    if (file==INVALID_HANDLE_VALUE) return 0;
    CloseHandle(file);
    if (GetFileAttributesW(source)==INVALID_FILE_ATTRIBUTES) {
        failure=GetLastError();
        if (failure!=ERROR_FILE_NOT_FOUND && failure!=ERROR_PATH_NOT_FOUND) goto done;
        source=NULL;
        if (legacy_config_path(path,legacy,32768)) {
            if (GetFileAttributesW(legacy)!=INVALID_FILE_ATTRIBUTES) source=legacy;
            else if (GetLastError()!=ERROR_FILE_NOT_FOUND && GetLastError()!=ERROR_PATH_NOT_FOUND) goto done;
        }
    }
    if (!stage_config_text(source,temporary)) goto done;
    stage="write identity and URL";
    if (!WritePrivateProfileStringW(L"shell",L"api_url",api_url,temporary) ||
        !WritePrivateProfileStringW(L"shell",L"open_id",value->open_id,temporary)) goto done;
    stage="write switches";
    for (i=0;i<sizeof(flags)/sizeof(flags[0]);++i)
        if (!WritePrivateProfileStringW(L"shell",flags[i].key,flags[i].value?L"1":L"0",temporary)) goto done;
    stage="flush staged profile";
    /* This API returns zero for a successful cache flush as documented. */
    (void)WritePrivateProfileStringW(NULL,NULL,NULL,temporary);
    file=CreateFileW(temporary,GENERIC_READ|GENERIC_WRITE,FILE_SHARE_READ,NULL,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,NULL);
    if (file==INVALID_HANDLE_VALUE) goto done;
    ok=FlushFileBuffers(file)!=0; failure=GetLastError(); CloseHandle(file);
    if (!ok) { SetLastError(failure); goto done; }
    ok=0;
    stage="replace configuration";
    ok=MoveFileExW(temporary,path,MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH)!=0;
done:
    failure=GetLastError();
    if (!ok) { log_line("Configuration save failed at %s: Win32=%lu",stage,(unsigned long)failure); DeleteFileW(temporary); }
    SetLastError(failure); return ok;
}
static int save_config(const wchar_t *path) {
    LiveSettings value; snapshot_live_settings(&value); return save_config_values(path,&value);
}
/* Called only by the native settings thread. All managed work remains in the
 * original game callbacks; file preparation/save precede policy publication. */
static const wchar_t *apply_live_settings(const wchar_t *path,const wchar_t *directory,const LiveSettings *next) {
    HANDLE prepared=INVALID_HANDLE_VALUE; const wchar_t *failure=NULL; LiveSettings before; wchar_t checked_url[1024];
    AcquireSRWLockExclusive(&live_commit_lock);
    snapshot_live_settings(&before);
    if (!InterlockedCompareExchange(&live_settings_ready,0,0)) { failure=L"客户端正在初始化，请稍候。"; goto done; }
    if ((unsigned)next->tcp>1 || (unsigned)next->capture>1 || (unsigned)next->api>1 || (unsigned)next->fade>1) {
        failure=L"开关值无效，设置未生效。"; goto done;
    }
    if ((local_account && !valid_open_id(next->open_id)) || (!local_account && wcscmp(before.open_id,next->open_id))) {
        failure=local_account?L"账号须为 1～128 个 UTF-8 字节，首尾不能有空白。":L"当前未使用本地登录，不能修改账号。"; goto done;
    }
    wcscpy(checked_url,api_url);
    if (next->api && !normalize_api_url_text(checked_url)) { failure=L"服务器地址无效，请重启后修改。"; goto done; }
    if (next->capture && capture_file==INVALID_HANDLE_VALUE) {
        prepared=create_protocol_capture_file(directory,&launch_time);
        if (prepared==INVALID_HANDLE_VALUE) { failure=L"无法打开抓包文件，设置未保存或生效。"; goto done; }
    }
    if (!save_config_values(path,next)) { failure=L"配置文件保存失败，设置未生效。"; goto done; }
    /* Wait for complete in-flight snapshots before closing a handle or enabling
     * another interval. Old snapshots cannot spill into a resumed capture. */
    AcquireSRWLockExclusive(&capture_session_lock);
    if (!next->capture && capture_file!=INVALID_HANDLE_VALUE) { CloseHandle(capture_file); capture_file=INVALID_HANDLE_VALUE; }
    if (prepared!=INVALID_HANDLE_VALUE) { capture_file=prepared; prepared=INVALID_HANDLE_VALUE; }
    AcquireSRWLockExclusive(&settings_lock);
    wcscpy(selected_open_id,next->open_id);
    InterlockedExchange(&tcp_only,next->tcp); InterlockedExchange(&redirect_api,next->api);
    InterlockedExchange(&camera_fade,next->fade); InterlockedExchange(&capture_failed,next->capture?0:1);
    InterlockedExchange(&capture_messages,next->capture);
    ReleaseSRWLockExclusive(&settings_lock);
    ReleaseSRWLockExclusive(&capture_session_lock);
    log_line("Live settings saved/applied: tcp=%d capture=%d redirect_api=%d camera_fade=%d; identity applies to next login (value not logged)",
        next->tcp,next->capture,next->api,next->fade);
done:
    if (prepared!=INVALID_HANDLE_VALUE) CloseHandle(prepared);
    ReleaseSRWLockExclusive(&live_commit_lock); return failure;
}
