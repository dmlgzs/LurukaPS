/* Isolated directory fixtures; no client DLLs are loaded or executed. */
static int client_paths_test(const wchar_t *root) {
    wchar_t output[32768],jp[32768],standard[32768],other[32768],ignored[32768],file[32768];
    HANDLE handle; int ok=0,step=0;
    if (!join_path(jp,32768,root,L"AzurPromiliaJP_Data") ||
        !join_path(standard,32768,root,L"AzurPromilia_Data") ||
        !join_path(other,32768,root,L"AzurPromiliaEN_Data") ||
        !join_path(ignored,32768,root,L"AzurPromiliaJP_Data.backup") ||
        !join_path(file,32768,root,L"AzurPromiliaFile_Data") || !CreateDirectoryW(root,NULL)) return 0;
    check_mode=1;
    if (find_client_data_directory(root,output,32768)!=TXT_ERROR_CLIENT_DATA_MISSING || GetLastError()!=ERROR_PATH_NOT_FOUND) goto done;
    ++step;
    if (!CreateDirectoryW(ignored,NULL)) goto done;
    handle=CreateFileW(file,GENERIC_WRITE,0,NULL,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,NULL);
    if (handle==INVALID_HANDLE_VALUE) goto done;
    CloseHandle(handle);
    if (find_client_data_directory(root,output,32768)!=TXT_ERROR_CLIENT_DATA_MISSING) goto done;
    ++step;
    if (!CreateDirectoryW(jp,NULL) || find_client_data_directory(root,output,32768)!=TXT_NONE || wcscmp(output,jp)) goto done;
    configure_client_profile(output);
    if (client_profile!=client_profiles+1 || wcscmp(unity_registry_source,L"Software\\YostarJP\\AzurPromiliaJP") ||
        wcscmp(unity_registry_target,L"Software\\LurukaPS\\AzurPromiliaJP") ||
        client_profile_for_data(L"C:/sample/azurpromiliajp_data")!=client_profiles+1) goto done;
    ++step;
    if (!CreateDirectoryW(other,NULL) || find_client_data_directory(root,output,32768)!=TXT_ERROR_CLIENT_DATA_AMBIGUOUS || GetLastError()!=ERROR_DUP_NAME) goto done;
    ++step;
    if (!CreateDirectoryW(standard,NULL) || find_client_data_directory(root,output,32768)!=TXT_NONE || wcscmp(output,standard)) goto done;
    configure_client_profile(output);
    if (client_profile!=client_profiles || wcscmp(unity_registry_source,L"Software\\manjuu\\AzurPromilia") ||
        client_profile_for_data(L"C:/AzurPromiliaJP_Data/AzurPromiliaKR_Data")!=client_profiles) goto done;
    ++step;
    /* A broken preferred directory must not silently select another install. */
    if (!RemoveDirectoryW(standard)) goto done;
    handle=CreateFileW(standard,GENERIC_WRITE,0,NULL,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,NULL);
    if (handle==INVALID_HANDLE_VALUE) goto done;
    CloseHandle(handle);
    if (find_client_data_directory(root,output,32768)!=TXT_ERROR_CLIENT_DATA_NOT_DIRECTORY || GetLastError()!=ERROR_DIRECTORY) goto done;
    ++step;
    if (!DeleteFileW(standard) || !RemoveDirectoryW(other) || !RemoveDirectoryW(jp) ||
        !join_path(other,32768,root,L"azurpromiliakr_data") || !CreateDirectoryW(other,NULL) ||
        find_client_data_directory(root,output,32768)!=TXT_NONE || wcscmp(output,other)) goto done;
    ++step;
    if (find_client_data_directory(root,output,8)!=TXT_ERROR_CLIENT_PATH_LENGTH || GetLastError()!=ERROR_FILENAME_EXCED_RANGE) goto done;
    ++step;
    ui_language_apply(UI_LANG_ZH_CN);
    SetLastError(ERROR_PATH_NOT_FOUND); client_path_error(TXT_ERROR_CLIENT_DATA_MISSING,root);
    ui_language_apply(UI_LANG_EN_US);
    SetLastError(ERROR_DUP_NAME); client_path_error(TXT_ERROR_CLIENT_DATA_AMBIGUOUS,root);
    if (!RemoveDirectoryW(other) || !DeleteFileW(file) || !RemoveDirectoryW(ignored) || !RemoveDirectoryW(root)) goto done;
    if (find_client_data_directory(root,output,32768)!=TXT_ERROR_CLIENT_DATA_SCAN) return 0;
    ok=1;
    log_line("Client data paths: missing folder, strict directory matching, JP fallback, ambiguity, default precedence, invalid default, case-insensitive matching, overlong path and scan failure: PASS");
    return ok;
done:
    log_line("Client data paths failed at step %d (Win32=%lu)",step,(unsigned long)GetLastError());
    /* Only named children inside the newly created fixture, never recursive. */
    DeleteFileW(file); DeleteFileW(standard); RemoveDirectoryW(standard);
    RemoveDirectoryW(other); RemoveDirectoryW(jp); RemoveDirectoryW(ignored); RemoveDirectoryW(root);
    return ok;
}
