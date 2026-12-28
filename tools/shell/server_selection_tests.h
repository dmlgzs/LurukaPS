/* Only native fixtures are used; no Unity objects or game session are started. */
static int server_select_test_order,server_select_test_failed;
static void *server_select_test_page;
static int selection_capture_confirm,selection_input_error;
static void *selection_confirmed_version,*selection_refresh_clone;
typedef struct { void *klass,*references[5]; } ServerSelectTestObject;
typedef struct { const char *type; size_t index; } ServerSelectTestField;
static ServerSelectTestField server_select_test_fields[]={
    {"PageServerCenter",0},{"PageServerAssets",1},{"System.Action`2<Lens.GameLaunchResponseServer, Lens.GameLaunchVersion>",2},
    {"Lens.GameLaunchResponseServer",0},{"Lens.GameLaunchVersion",2},
    {"System.Collections.Generic.List`1<Lens.GameLaunchVersion>",1},{"System.Int32",0},
    {"System.String",0},{"System.String",1},
    {"TMPro.TMP_InputField",3},{"UnityEngine.UI.Toggle",4},
    {"System.String",0},{"System.Boolean",0}
};
static void *server_select_test_class(void *object) { return ((ServerSelectTestObject *)object)->klass; }
static const char *server_select_test_name(void *klass) {
    return klass==(void *)85?"GameLaunchVersion":klass==(void *)81?"PageServerChoose":klass==(void *)82?"PageServerCenter":"PageServerAssets";
}
static const char *server_select_test_namespace(void *klass) { return klass==(void *)85?"Lens":""; }
static void *server_select_test_field(void *klass,const char *name) {
    if (klass==(void *)81) {
        if (!strcmp(name,"pageServerCenter")) return server_select_test_fields;
        if (!strcmp(name,"pageServerAssets")) return server_select_test_fields+1;
        if (!strcmp(name,"callback")) return server_select_test_fields+2;
    }
    if (klass==(void *)82 && !strcmp(name,"serverSelect")) return server_select_test_fields+3;
    if (klass==(void *)83 && !strcmp(name,"versionSelect")) return server_select_test_fields+4;
    if (klass==(void *)83 && !strcmp(name,"versionList")) return server_select_test_fields+5;
    if (klass==(void *)83 && !strcmp(name,"inpuVersion")) return server_select_test_fields+9;
    if (klass==(void *)83 && !strcmp(name,"isOpenVersion")) return server_select_test_fields+10;
    if (klass==(void *)84 && !strcmp(name,"_size")) return server_select_test_fields+6;
    if (klass==(void *)85 && !strcmp(name,"jobTag")) return server_select_test_fields+7;
    if (klass==(void *)85 && !strcmp(name,"version")) return server_select_test_fields+8;
    if (klass==(void *)86 && !strcmp(name,"m_Text")) return server_select_test_fields+11;
    if (klass==(void *)87 && !strcmp(name,"m_IsOn")) return server_select_test_fields+12;
    return NULL;
}
static const void *server_select_test_type(void *field) { return ((ServerSelectTestField *)field)->type; }
static void server_select_test_value(void *object,void *field,void *out) {
    void *value=((ServerSelectTestObject *)object)->references[((ServerSelectTestField *)field)->index];
    if (field==server_select_test_fields+6) { *(int32_t *)out=(int32_t)(intptr_t)value; return; }
    if (field==server_select_test_fields+12) { *(BYTE *)out=(BYTE)(intptr_t)value; return; }
    memcpy(out,&value,sizeof(value));
}
static void server_select_test_start(void *page,const void *method) {
    if (page!=server_select_test_page || method!=(const void *)71 || server_select_test_order) server_select_test_failed=1;
    server_select_test_order=1;
}
static void server_select_test_confirm(void *page,const void *method) {
    if (page!=server_select_test_page || method!=(const void *)72 || server_select_test_order!=1) server_select_test_failed=1;
    server_select_test_order=2;
    if (selection_capture_confirm) {
        ServerSelectTestObject *assets=((ServerSelectTestObject *)page)->references[1];
        ServerSelectTestObject *version=assets->references[2],*input=assets->references[3],*toggle=assets->references[4];
        /* Native SuccessSelect: a nonempty manual input overrides the entry. */
        selection_confirmed_version=toggle && toggle->references[0] && input && input->references[0] &&
            *(wchar_t *)input->references[0]?input->references[0]:version->references[1];
    }
}
static size_t selection_test_offset(void *field) {
    (void)field; return offsetof(ServerSelectTestObject,references[2]);
}
static size_t selection_test_size(void *obj) { (void)obj; return sizeof(ServerSelectTestObject); }
static void selection_test_write(void *obj,void **slot,void *value) { (void)obj; *slot=value; }
static int32_t selection_test_length(void *text) { return (int32_t)wcslen(text); }
static const uint16_t *selection_test_chars(void *text) { return text; }
static int selection_refreshes,selection_filtered;
static FakeMethod selection_filter={{0},"SetHotTagFilter","System.Void",1,0,{"System.Int32"}};
static FakeMethod selection_input_setter={{0},"SetTextWithoutNotify","System.Void",1,0,{"System.String"}};
static const void *selection_test_methods(void *klass,void **iterator) {
    if (klass==(void *)86) {
        if (*iterator) return NULL;
        *iterator=(void *)1; return &selection_input_setter;
    }
    if ((size_t)*iterator==2) { *iterator=(void *)3; return &selection_filter; }
    return fake_get_methods(klass,iterator);
}
static void *selection_test_invoke(const void *method,void *obj,void **args,void **exception) {
    if (method==&selection_input_setter) {
        if (selection_input_error) *exception=(void *)1;
        else ((ServerSelectTestObject *)obj)->references[0]=args[0];
        return NULL;
    }
    if (method==fake_methods) return ((ServerSelectTestObject *)obj)->references[1+*(int32_t *)args[0]];
    if (method==&selection_filter) { selection_filtered=*(int32_t *)args[0]; return NULL; }
    if (selection_filtered) ((ServerSelectTestObject *)obj)->references[2]=NULL;
    else if (selection_refresh_clone) ((ServerSelectTestObject *)obj)->references[2]=selection_refresh_clone;
    ++selection_refreshes; return NULL;
}
static int server_selection_self_test(void) {
    wchar_t directory[MAX_PATH],config[MAX_PATH],saved[16]; int ok=0,preference=show_debug_server_select;
    ServerSelectFn original=server_select_start_original,confirm=server_select_confirm;
    FieldOffsetFn saved_offset=field_offset; WriteBarrierFn saved_barrier=write_barrier;
    int saved_account=local_account,saved_api=redirect_api;
    ServerSelectTestObject mother={(void *)85,{L"",L"2868078.2868078.2868078.2868078.2868078",NULL}};
    ServerSelectTestObject release={(void *)85,{L"Release",L"2868078.3403586.3403586.3403586.3403586",NULL}};
    ServerSelectTestObject list={(void *)84,{(void *)2,&mother,&release}};
    RuntimeApi api=rt; ObjectClassFn before_class=object_class; ClassFieldFn before_field=class_field;
    ClassNameFn before_name=class_name,before_namespace=class_namespace;
    ServerSelectTestObject center={(void *)82,{(void *)91,NULL,NULL}},assets={(void *)83,{NULL,NULL,(void *)92}};
    ServerSelectTestObject page={(void *)81,{&center,&assets,(void *)93}};
    ServerSelectTestObject input={(void *)86,{NULL}},toggle={(void *)87,{(void *)1}};
    ServerSelectTestObject clone={(void *)85,{L"Release",NULL}};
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
    /* A ready old choice is insufficient when the required Release is absent. */
    if (server_select_test_order!=1 || server_select_test_failed) goto done;
    local_account=0; server_select_test_order=0;
    server_select_start(server_select_test_page,(const void *)71);
    if (server_select_test_order!=2 || server_select_test_failed) goto done;
    local_account=1;
    center.references[0]=NULL; server_select_test_order=0;
    server_select_start(server_select_test_page,(const void *)71);
    if (server_select_test_order!=1 || server_select_test_failed) goto done;
    center.references[0]=(void *)91; assets.references[2]=NULL; server_select_test_order=0;
    server_select_start(server_select_test_page,(const void *)71);
    if (server_select_test_order!=1 || server_select_test_failed) goto done;
    assets.references[2]=(void *)92; page.references[2]=NULL; server_select_test_order=0;
    server_select_start(server_select_test_page,(const void *)71);
    if (server_select_test_order!=1 || server_select_test_failed) goto done;
    page.references[2]=(void *)93;
    if (!WritePrivateProfileStringW(L"shell",L"show_debug_server_select",L"1",config) ||
        !read_config(config) || !show_debug_server_select || !save_config(config)) goto done;
    GetPrivateProfileStringW(L"shell",L"show_debug_server_select",L"",saved,16,config);
    local_account=0;
    if (wcscmp(saved,L"1") || site_enabled(SITE_ServerSelectStart) || site_enabled(SITE_ServerSelectConfirm)) goto done;
    local_account=1; redirect_api=1;
    if (!site_enabled(SITE_ServerSelectStart) || !site_enabled(SITE_ServerSelectConfirm)) goto done;
    fake_methods[0]=(FakeMethod){{0},"get_Item","Lens.GameLaunchVersion",1,0,{"System.Int32"}};
    fake_methods[1]=(FakeMethod){{0},"RefreshVersionList","System.Void",0,0,{0}};
    fake_method_count=2;
    rt.methods=selection_test_methods; rt.method_name=fake_method_name; rt.param_count=fake_count;
    rt.method_flags=fake_flags; rt.param_type=fake_param; rt.return_type=fake_return;
    rt.string_length=selection_test_length; rt.string_chars=selection_test_chars;
    rt.invoke=selection_test_invoke; rt.object_size=selection_test_size;
    field_offset=selection_test_offset; write_barrier=selection_test_write;
    assets.references[1]=&list; assets.references[2]=&mother; selection_refreshes=0;
    server_select_test_order=0; server_select_start(&page,(void *)71);
    if (server_select_test_order!=1 || assets.references[2]!=&release || selection_refreshes!=1) goto done;
    assets.references[2]=&mother; redirect_api=0;
    server_select_test_order=0; server_select_start(&page,(void *)71);
    if (assets.references[2]!=&mother || selection_refreshes!=1) goto done;
    redirect_api=1; selection_filtered=1;
    if (!prefer_server_release(&page) || selection_filtered || selection_refreshes!=3 || assets.references[2]!=&release) goto done;
    assets.references[2]=&mother; release.references[1]=L"1..3.4.5";
    if (prefer_server_release(&page) || assets.references[2]!=&mother) goto done;
    release.references[1]=L"1.2.3.4.5"; list.references[1]=&release;
    if (prefer_server_release(&page) || assets.references[2]!=&mother) goto done;
    list.references[1]=&mother;
    server_select_test_order=0; server_select_start(server_select_test_page,(const void *)71);
    if (server_select_test_order!=1 || server_select_test_failed) goto done;
    if (!WritePrivateProfileStringW(L"shell",L"show_debug_server_select",L"0",config) ||
        !read_config(config) || show_debug_server_select || !save_config(config)) goto done;
    GetPrivateProfileStringW(L"shell",L"show_debug_server_select",L"",saved,16,config);
    if (wcscmp(saved,L"0")) goto done;
    assets.references[2]=&mother;
    server_select_test_order=0; server_select_start(server_select_test_page,(const void *)71);
    if (server_select_test_order!=2 || server_select_test_failed) goto done;
    if (assets.references[2]!=&release) goto done;
    mother.references[1]=L"3075915.3075915.3075915.3075915.3075915";
    release.references[1]=L"3075915.35381908.3538223.35381908.3538223";
    assets.references[2]=&mother; assets.references[3]=&input; assets.references[4]=&toggle;
    input.references[0]=mother.references[1]; selection_capture_confirm=1; selection_confirmed_version=NULL;
    server_select_test_order=0; server_select_start(&page,(void *)71);
    if (server_select_test_order!=2 || assets.references[2]!=&release ||
        !selection_confirmed_version || wcscmp(selection_confirmed_version,release.references[1])) goto done;
    clone.references[1]=release.references[1]; selection_refresh_clone=&clone; show_debug_server_select=1;
    input.references[0]=mother.references[1]; assets.references[2]=&mother;
    server_select_test_order=0; server_select_start(&page,(void *)71);
    if (server_select_test_order!=1 || assets.references[2]!=&clone ||
        wcscmp(input.references[0],release.references[1])) goto done;
    /* A later explicit edit still reaches the original confirmation path. */
    input.references[0]=L"3075915.1.2.3.4";
    server_select_test_confirm(&page,(void *)72);
    if (server_select_test_order!=2 || wcscmp(selection_confirmed_version,input.references[0])) goto done;
    selection_refresh_clone=NULL; show_debug_server_select=0; selection_input_error=1;
    input.references[0]=mother.references[1]; assets.references[2]=&mother;
    server_select_test_order=0; server_select_start(&page,(void *)71);
    if (server_select_test_order!=1 || assets.references[2]!=&mother ||
        input.references[0]!=mother.references[1]) goto done;
    selection_input_error=0;
    if (!WritePrivateProfileStringW(L"shell",L"show_debug_server_select",L"invalid",config) || read_config(config)) goto done;
    ok=1;
done:
    selection_capture_confirm=selection_input_error=0; selection_confirmed_version=selection_refresh_clone=NULL;
    if (*config) DeleteFileW(config);
    show_debug_server_select=preference; server_select_start_original=original; server_select_confirm=confirm;
    sites[SITE_ServerSelectConfirm].method=method;
    local_account=saved_account; redirect_api=saved_api; field_offset=saved_offset; write_barrier=saved_barrier;
    rt=api; object_class=before_class; class_field=before_field; class_name=before_name; class_namespace=before_namespace;
    log_line("Debug server selector: default off, saved on/off, invalid-value rejection, native init-before-confirm, incomplete-choice fallback and enabled passthrough: %s",ok?"PASS":"FAIL");
    log_line("Server Release selection: stale manual input, hidden/visible selector, equivalent native clones, explicit user edits and failed-selection confirmation guard: %s",ok?"PASS":"FAIL");
    return ok;
}
