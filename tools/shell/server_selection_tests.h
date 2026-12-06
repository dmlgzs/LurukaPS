/* Only native fixtures are used; no Unity objects or game session are started. */
static int server_select_test_order,server_select_test_failed;
static void *server_select_test_page;
typedef struct { void *klass,*references[3]; } ServerSelectTestObject;
typedef struct { const char *type; size_t index; } ServerSelectTestField;
static ServerSelectTestField server_select_test_fields[]={
    {"PageServerCenter",0},{"PageServerAssets",1},{"System.Action`2<Lens.GameLaunchResponseServer, Lens.GameLaunchVersion>",2},
    {"Lens.GameLaunchResponseServer",0},{"Lens.GameLaunchVersion",0}
};
static void *server_select_test_class(void *object) { return ((ServerSelectTestObject *)object)->klass; }
static const char *server_select_test_name(void *klass) {
    return klass==(void *)81?"PageServerChoose":klass==(void *)82?"PageServerCenter":"PageServerAssets";
}
static const char *server_select_test_namespace(void *klass) { (void)klass; return ""; }
static void *server_select_test_field(void *klass,const char *name) {
    if (klass==(void *)81) {
        if (!strcmp(name,"pageServerCenter")) return server_select_test_fields;
        if (!strcmp(name,"pageServerAssets")) return server_select_test_fields+1;
        if (!strcmp(name,"callback")) return server_select_test_fields+2;
    }
    if (klass==(void *)82 && !strcmp(name,"serverSelect")) return server_select_test_fields+3;
    if (klass==(void *)83 && !strcmp(name,"versionSelect")) return server_select_test_fields+4;
    return NULL;
}
static const void *server_select_test_type(void *field) { return ((ServerSelectTestField *)field)->type; }
static void server_select_test_value(void *object,void *field,void *out) {
    void *value=((ServerSelectTestObject *)object)->references[((ServerSelectTestField *)field)->index];
    memcpy(out,&value,sizeof(value));
}
static void server_select_test_start(void *page,const void *method) {
    if (page!=server_select_test_page || method!=(const void *)71 || server_select_test_order) server_select_test_failed=1;
    server_select_test_order=1;
}
static void server_select_test_confirm(void *page,const void *method) {
    if (page!=server_select_test_page || method!=(const void *)72 || server_select_test_order!=1) server_select_test_failed=1;
    server_select_test_order=2;
}
static int server_selection_self_test(void) {
    wchar_t directory[MAX_PATH],config[MAX_PATH],saved[16]; int ok=0,preference=show_debug_server_select;
    ServerSelectFn original=server_select_start_original,confirm=server_select_confirm;
    RuntimeApi api=rt; ObjectClassFn before_class=object_class; ClassFieldFn before_field=class_field;
    ClassNameFn before_name=class_name,before_namespace=class_namespace;
    ServerSelectTestObject center={(void *)82,{(void *)91,NULL,NULL}},assets={(void *)83,{(void *)92,NULL,NULL}};
    ServerSelectTestObject page={(void *)81,{&center,&assets,(void *)93}};
    const void *method=sites[SITE_ServerSelectConfirm].method;
    DWORD length=GetTempPathW(MAX_PATH,directory);
    config[0]=0;
    if (!length || length>=MAX_PATH || !GetTempFileNameW(directory,L"lss",0,config)) goto done;
    if (!read_config(config) || show_debug_server_select) goto done;
    if (!site_enabled(SITE_ServerSelectStart) || !site_enabled(SITE_ServerSelectConfirm) ||
        binding_only_site(SITE_ServerSelectStart) || !binding_only_site(SITE_ServerSelectConfirm) ||
        !bootstrap_required(SITE_ServerSelectStart) || !bootstrap_required(SITE_ServerSelectConfirm)) goto done;
    server_select_start_original=server_select_test_start; server_select_confirm=server_select_test_confirm;
    sites[SITE_ServerSelectConfirm].method=(const void *)72; server_select_test_page=&page;
    object_class=server_select_test_class; class_field=server_select_test_field;
    class_name=server_select_test_name; class_namespace=server_select_test_namespace;
    rt.field_type=server_select_test_type; rt.field_value=server_select_test_value;
    rt.type_name=test_type_name; rt.free_memory=free;
    server_select_test_order=server_select_test_failed=0;
    server_select_start(server_select_test_page,(const void *)71);
    if (server_select_test_order!=2 || server_select_test_failed) goto done;
    center.references[0]=NULL; server_select_test_order=0;
    server_select_start(server_select_test_page,(const void *)71);
    if (server_select_test_order!=1 || server_select_test_failed) goto done;
    center.references[0]=(void *)91; assets.references[0]=NULL; server_select_test_order=0;
    server_select_start(server_select_test_page,(const void *)71);
    if (server_select_test_order!=1 || server_select_test_failed) goto done;
    assets.references[0]=(void *)92; page.references[2]=NULL; server_select_test_order=0;
    server_select_start(server_select_test_page,(const void *)71);
    if (server_select_test_order!=1 || server_select_test_failed) goto done;
    page.references[2]=(void *)93;
    if (!WritePrivateProfileStringW(L"shell",L"show_debug_server_select",L"1",config) ||
        !read_config(config) || !show_debug_server_select || !save_config(config)) goto done;
    GetPrivateProfileStringW(L"shell",L"show_debug_server_select",L"",saved,16,config);
    if (wcscmp(saved,L"1") || site_enabled(SITE_ServerSelectStart) || site_enabled(SITE_ServerSelectConfirm)) goto done;
    server_select_test_order=0; server_select_start(server_select_test_page,(const void *)71);
    if (server_select_test_order!=1 || server_select_test_failed) goto done;
    if (!WritePrivateProfileStringW(L"shell",L"show_debug_server_select",L"0",config) ||
        !read_config(config) || show_debug_server_select || !save_config(config)) goto done;
    GetPrivateProfileStringW(L"shell",L"show_debug_server_select",L"",saved,16,config);
    if (wcscmp(saved,L"0")) goto done;
    server_select_test_order=0; server_select_start(server_select_test_page,(const void *)71);
    if (server_select_test_order!=2 || server_select_test_failed) goto done;
    if (!WritePrivateProfileStringW(L"shell",L"show_debug_server_select",L"invalid",config) || read_config(config)) goto done;
    ok=1;
done:
    if (*config) DeleteFileW(config);
    show_debug_server_select=preference; server_select_start_original=original; server_select_confirm=confirm;
    sites[SITE_ServerSelectConfirm].method=method;
    rt=api; object_class=before_class; class_field=before_field; class_name=before_name; class_namespace=before_namespace;
    log_line("Debug server selector: default off, saved on/off, invalid-value rejection, native init-before-confirm, incomplete-choice fallback and enabled passthrough: %s",ok?"PASS":"FAIL");
    return ok;
}
