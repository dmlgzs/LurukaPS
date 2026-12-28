/* Resolve once; manifest, metadata and UnityMain must use the same directory. */
static void log_client_path(const char *label,const wchar_t *path) {
    int size=WideCharToMultiByte(CP_UTF8,0,path,-1,NULL,0,NULL,NULL);
    char *text=size>0?malloc((size_t)size):NULL;
    if (text) {
        if (WideCharToMultiByte(CP_UTF8,0,path,-1,text,size,NULL,NULL)) log_line("%s: %s",label,text);
        free(text);
    }
}
static TextId find_client_data_directory(const wchar_t *root,wchar_t *output,size_t capacity) {
    wchar_t pattern[32768]; WIN32_FIND_DATAW entry; HANDLE search; DWORD attributes,code; unsigned matches=0;
    if (!join_path(output,capacity,root,L"AzurPromilia_Data")) goto overlong;
    attributes=GetFileAttributesW(output);
    if (attributes!=INVALID_FILE_ATTRIBUTES) {
        if (attributes&FILE_ATTRIBUTE_DIRECTORY) return TXT_NONE;
        SetLastError(ERROR_DIRECTORY); return TXT_ERROR_CLIENT_DATA_NOT_DIRECTORY;
    }
    code=GetLastError();
    if (code!=ERROR_FILE_NOT_FOUND && code!=ERROR_PATH_NOT_FOUND) return TXT_ERROR_CLIENT_DATA_SCAN;
    if (!join_path(pattern,32768,root,L"*")) goto overlong;
    search=FindFirstFileW(pattern,&entry);
    if (search==INVALID_HANDLE_VALUE) {
        if (GetLastError()==ERROR_FILE_NOT_FOUND) return TXT_ERROR_CLIENT_DATA_MISSING;
        return TXT_ERROR_CLIENT_DATA_SCAN;
    }
    do {
        size_t length=wcslen(entry.cFileName);
        if (!(entry.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY) || length<17 ||
            _wcsnicmp(entry.cFileName,L"AzurPromilia",12) || _wcsicmp(entry.cFileName+length-5,L"_Data")) continue;
        log_client_path("Client data directory candidate",entry.cFileName);
        if (!matches && !join_path(output,capacity,root,entry.cFileName)) {
            FindClose(search); goto overlong;
        }
        ++matches;
    } while (FindNextFileW(search,&entry));
    code=GetLastError(); FindClose(search);
    if (code!=ERROR_NO_MORE_FILES) { SetLastError(code); return TXT_ERROR_CLIENT_DATA_SCAN; }
    if (!matches) { SetLastError(ERROR_PATH_NOT_FOUND); return TXT_ERROR_CLIENT_DATA_MISSING; }
    if (matches>1) { SetLastError(ERROR_DUP_NAME); return TXT_ERROR_CLIENT_DATA_AMBIGUOUS; }
    return TXT_NONE;
overlong:
    SetLastError(ERROR_FILENAME_EXCED_RANGE); return TXT_ERROR_CLIENT_PATH_LENGTH;
}
static int client_path_error(TextId message,const wchar_t *path) {
    DWORD code=GetLastError(); wchar_t text[33792];
    log_client_path("ERROR",ui_tr(message));
    log_client_path("Client path",path);
    log_line("Win32=%lu; see LurukaPS-client.log",(unsigned long)code);
    if (!check_mode) {
        _snwprintf(text,33792,L"%ls\n\n%ls\n\nWin32: %lu\nLurukaPS-client.log",ui_tr(message),path,(unsigned long)code);
        text[33791]=0;
        MessageBoxW(NULL,text,L"LurukaPS",MB_OK|MB_ICONERROR);
    }
    SetLastError(code); return 1;
}
