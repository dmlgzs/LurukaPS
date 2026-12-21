/* Region-specific Unity names from PlayerSettings; no version/hash whitelist. */
typedef struct {
    const char *name;
    const wchar_t *data_name,*persistent_name,*registry_source,*registry_target,*restart_name;
} ClientProfile;
static const ClientProfile client_profiles[]={
    {"CN",L"AzurPromilia_Data",L"LocalLow\\manjuu\\AzurPromilia",
     L"Software\\manjuu\\AzurPromilia",L"Software\\LurukaPS\\AzurPromilia",L"AzurPromilia.exe"},
    {"JP",L"AzurPromiliaJP_Data",L"LocalLow\\YostarJP\\AzurPromiliaJP",
     L"Software\\YostarJP\\AzurPromiliaJP",L"Software\\LurukaPS\\AzurPromiliaJP",L"AzurPromiliaJP.exe"}
};
static const ClientProfile *client_profile=client_profiles;
static const ClientProfile *client_profile_for_data(const wchar_t *path) {
    const wchar_t *name=path,*p; size_t i;
    for (p=path;*p;++p) if (*p==L'\\' || *p==L'/') name=p+1;
    for (i=0;i<sizeof(client_profiles)/sizeof(client_profiles[0]);++i)
        if (!_wcsicmp(name,client_profiles[i].data_name)) return client_profiles+i;
    /* Preserve the existing generic data-directory fallback for other clients. */
    return client_profiles;
}
