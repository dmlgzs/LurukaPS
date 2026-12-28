/* Native contract test with moved fields/enums and a one-shot client handler model. */
typedef struct { size_t offset; const char *type; } SdkTestField;
static SdkTestField sdk_test_handler_field={48,"MJUnionSDK.MJSDKHandler"};
static SdkTestField sdk_test_code_field={32,"System.Int32"};
static SdkTestField sdk_test_user_field={64,"MJUnionSDK.MJSDKUserInfo"};
static SdkTestField sdk_test_open_field={40,"System.String"};
static void *sdk_test_objects[64],*sdk_test_roots[128],*sdk_test_callbacks[256];
static size_t sdk_test_object_count,sdk_test_root_count;
static int sdk_test_events[64],sdk_test_event_count,sdk_test_fail,sdk_test_forward,sdk_test_callback_count;
static wchar_t sdk_test_strings[16][129];
static int sdk_test_string_count,sdk_test_constructors;
static void *sdk_test_object_class(void *object) { void *klass; memcpy(&klass,object,sizeof(klass)); return klass; }
static const char *sdk_test_class_name(void *klass) {
    size_t i; for (i=0;i<LOCAL_TYPE_COUNT;++i) if (klass==local_classes[i]) return local_type_names[i];
    return klass==local_handler_class?"MJSDKHandler":"OtherStrategy";
}
static const char *sdk_test_namespace(void *klass) { (void)klass; return "MJUnionSDK"; }
static void *sdk_test_field(void *klass,const char *name) {
    if (klass==local_classes[LOCAL_STRATEGY] && !strcmp(name,"m_Handler")) return &sdk_test_handler_field;
    if ((klass==local_classes[LOCAL_DATA] || klass==local_classes[LOCAL_INIT_DATA] || klass==local_classes[LOCAL_LOGIN_DATA]) && !strcmp(name,"code")) return &sdk_test_code_field;
    if (klass==local_classes[LOCAL_LOGIN_DATA] && !strcmp(name,"userInfo")) return &sdk_test_user_field;
    if (klass==local_classes[LOCAL_USER] && !strcmp(name,"openId")) return &sdk_test_open_field;
    return NULL;
}
static size_t sdk_test_offset(void *field) { return ((SdkTestField *)field)->offset; }
static const void *sdk_test_field_type(void *field) { return ((SdkTestField *)field)->type; }
static void sdk_test_value(void *object,void *field,void *out) {
    SdkTestField *f=field; memcpy(out,(BYTE *)object+f->offset,!strcmp(f->type,"System.Int32")?4:sizeof(void *));
}
static size_t sdk_test_size(void *object) { (void)object; return 128; }
static void sdk_test_barrier(void *object,void **slot,void *value) {
    if ((BYTE *)slot<(BYTE *)object+16 || (BYTE *)slot+sizeof(void *)>(BYTE *)object+128) sdk_test_fail=1;
    memcpy(slot,&value,sizeof(value));
}
static void sdk_test_class_init(void *klass) { (void)klass; }
static void *sdk_test_new(void *klass) {
    void *object=calloc(1,128);
    if (!object || sdk_test_object_count>=64) { free(object); return NULL; }
    memcpy(object,&klass,sizeof(klass)); sdk_test_objects[sdk_test_object_count++]=object; return object;
}
static uint32_t sdk_test_gc_new(void *object,BYTE pinned) {
    uint32_t i; (void)pinned;
    for (i=1;i<128;++i) if (!sdk_test_roots[i]) { sdk_test_roots[i]=object; ++sdk_test_root_count; return i; }
    return 0;
}
static void *sdk_test_gc_target(uint32_t handle) { return handle<128?sdk_test_roots[handle]:NULL; }
static void sdk_test_gc_free(uint32_t handle) {
    if (!handle || handle>=128 || !sdk_test_roots[handle]) { sdk_test_fail=1; return; }
    sdk_test_roots[handle]=NULL; --sdk_test_root_count;
}
static void *sdk_test_invoke(const void *method,void *object,void **args,void **exception) {
    size_t i; *exception=NULL;
    for (i=0;i<LOCAL_TYPE_COUNT;++i) if (method==local_constructors[i] && object_class(object)==local_classes[i]) break;
    if (i==LOCAL_TYPE_COUNT || args || !sdk_test_root_count) sdk_test_fail=1;
    ++sdk_test_constructors; return NULL;
}
static void *sdk_test_string(const uint16_t *text,int32_t length) {
    wchar_t *out;
    if (sdk_test_string_count>=16 || length>128) return NULL;
    out=sdk_test_strings[sdk_test_string_count++]; memcpy(out,text,(size_t)length*2); out[length]=0; return out;
}
static void sdk_test_register(void *self,int32_t event,void *callback,BYTE once,const void *method) {
    if (!local_sdk_instance(self) || !once || method!=sites[SITE_SdkRegister].method) sdk_test_fail=1;
    sdk_test_events[sdk_test_event_count++]=1000+event; sdk_test_callbacks[event]=callback;
}
static void sdk_test_dispatch(void *handler,int32_t event,void *data,void *method) {
    if (object_class(handler)!=local_handler_class || method!=sites[SITE_SdkTrigger].method || !sdk_test_root_count) sdk_test_fail=1;
    sdk_test_events[sdk_test_event_count++]=2000+event;
    if (event==login_event) {
        void *user=NULL,*open=NULL,*token=(void *)1;
        sdk_test_value(data,&sdk_test_user_field,&user);
        if (!user) sdk_test_fail=1;
        else {
            sdk_test_value(user,&sdk_test_open_field,&open); memcpy(&token,(BYTE *)user+56,sizeof(token));
            if (!open || wcscmp(open,L"sdk-local-test") || token) sdk_test_fail=1;
        }
    }
    if (sdk_test_callbacks[event]) { ++sdk_test_callback_count; sdk_test_callbacks[event]=NULL; }
}
static void *sdk_test_factory_forward(int32_t platform,BYTE enabled,BYTE virt,void *method) {
    if (platform!=8 || !enabled || virt!=1 || method!=(void *)7) sdk_test_fail=1;
    ++sdk_test_forward; return (void *)99;
}
static void *sdk_test_region_forward(void *factory,int32_t platform,BYTE enabled,BYTE virt,void *method) {
    if (factory!=(void *)17) sdk_test_fail=1;
    return sdk_test_factory_forward(platform,enabled,virt,method);
}
static void sdk_test_initialize_forward(void *self,void *go,void *handler,void *method) {
    if (!self || go!=(void *)2 || handler!=(void *)3 || method!=(void *)4) sdk_test_fail=1;
    ++sdk_test_forward;
}
static void sdk_test_init_forward(void *self,void *callback,void *method) {
    if (!self || callback!=(void *)2 || method!=(void *)3) sdk_test_fail=1;
    ++sdk_test_forward;
}
static void sdk_test_login_forward(void *self,void *param,void *callback,void *method) {
    if (!self || param!=(void *)2 || callback!=(void *)3 || method!=(void *)4) sdk_test_fail=1;
    ++sdk_test_forward;
}
static void *sdk_test_get_forward(void *self,int32_t type,void *args,void *method) {
    if (!self || type!=9 || args!=(void *)2 || method!=(void *)3) sdk_test_fail=1;
    ++sdk_test_forward; return (void *)88;
}
static BYTE sdk_test_set_forward(void *self,int32_t type,void *args,void *method) {
    sdk_test_get_forward(self,type,args,method); return 1;
}
static void *sdk_test_legacy_class(void *image,const char *space,const char *name) {
    (void)image;
    return !strcmp(space,"MJUnionSDK") && !strcmp(name,"EditorStrategy")?(void *)888:NULL;
}
static void *sdk_test_cached_user;
static int sdk_test_cached_reads,sdk_test_manager_calls;
static const wchar_t *sdk_test_expected_identity;
static void *sdk_test_cached_get(void *method) {
    if (method!=(void *)13) sdk_test_fail=1;
    ++sdk_test_cached_reads; return sdk_test_cached_user;
}
/* Model MJSDKManager.Login's cached-user branch: callback directly, no Trigger. */
static void sdk_test_manager_login(void *param,void *callback,void *method) {
    void *open=NULL;
    if (param!=(void *)14 || callback!=(void *)15 || method!=(void *)16) sdk_test_fail=1;
    ++sdk_test_manager_calls;
    if (sdk_test_cached_user) sdk_test_value(sdk_test_cached_user,&sdk_test_open_field,&open);
    if (sdk_test_expected_identity && (!open || wcscmp(open,sdk_test_expected_identity))) sdk_test_fail=1;
    if (!sdk_test_expected_identity && open) sdk_test_fail=1;
}
static int sdk_cached_login_test(void) {
    int enabled=local_account,events=sdk_test_event_count,reads,calls; void *open=NULL;
    sdk_test_cached_user=sdk_test_new(local_classes[LOCAL_USER]);
    sdk_cached_user_info=sdk_test_cached_get; sdk_manager_login_original=sdk_test_manager_login;
    sites[SITE_SdkUserInfo].method=(void *)13;
    local_account=1; wcscpy(selected_open_id,L"cache-before");
    if (!fill_user_identity(sdk_test_cached_user)) return 0;
    wcscpy(selected_open_id,L"cache-after"); /* Saving must leave the current SDK identity alone. */
    sdk_test_value(sdk_test_cached_user,&sdk_test_open_field,&open);
    if (!open || wcscmp(open,L"cache-before")) return 0;
    sdk_test_expected_identity=L"cache-after";
    sdk_manager_login_replacement((void *)14,(void *)15,(void *)16);
    wcscpy(selected_open_id,L"cache-third"); sdk_test_expected_identity=L"cache-third";
    sdk_manager_login_replacement((void *)14,(void *)15,(void *)16);
    wcscpy(selected_open_id,L"cache-before"); sdk_test_expected_identity=L"cache-before";
    sdk_manager_login_replacement((void *)14,(void *)15,(void *)16);
    reads=sdk_test_cached_reads; calls=sdk_test_manager_calls;
    local_account=0; wcscpy(selected_open_id,L"must-not-replace-official");
    sdk_manager_login_replacement((void *)14,(void *)15,(void *)16);
    if (sdk_test_cached_reads!=reads || sdk_test_manager_calls!=calls+1) return 0;
    local_account=1; sdk_test_cached_user=NULL; sdk_test_expected_identity=NULL;
    sdk_manager_login_replacement((void *)14,(void *)15,(void *)16);
    local_account=enabled; wcscpy(selected_open_id,L"sdk-local-test");
    return !sdk_test_fail && sdk_test_cached_reads==4 && sdk_test_manager_calls==5 && sdk_test_event_count==events;
}
/* JP metadata fixture: retained concrete editor over an abstract base, shared
 * callback/data types. Negative cases must stop before any managed allocation. */
typedef struct { const char *name; FakeMethod methods[8]; size_t count; } JapanSdkTestClass;
static JapanSdkTestClass japan_test_classes[]={
    {"JapanEditorStrategy",{
        {.name=".ctor",.result="System.Void"},
        {.name="OnInitialize",.result="System.Void",.count=2,.parameters={"UnityEngine.GameObject","MJUnionSDK.MJSDKHandler"}},
        {.name="OnSDKInit",.result="System.Void"},
        {.name="OnLogin",.result="System.Void",.count=1,.parameters={"System.String"}},
        {.name="OnLogout",.result="System.Void",.count=1,.parameters={"System.String"}}
    },5},
    {"JapanSDKStrategy",{
        {.name="Initialize",.result="System.Void",.count=2,.parameters={"UnityEngine.GameObject","MJUnionSDK.MJSDKHandler"}},
        {.name="SDKInit",.result="System.Void",.count=1,.parameters={"System.Action<MJUnionSDK.MJSDKData>"}},
        {.name="Login",.result="System.Void",.count=2,.parameters={"System.String","System.Action<MJUnionSDK.MJSDKData>"}},
        {.name="Logout",.result="System.Void",.count=2,.parameters={"System.String","System.Action<MJUnionSDK.MJSDKData>"}},
        {.name="RegisterEvent",.result="System.Void",.count=3,.parameters={"MJUnionSDK.EMJSDKType","System.Action<MJUnionSDK.MJSDKData>","System.Boolean"}},
        {.name="GetSDKData",.result="System.String",.count=2,.parameters={"MJUnionSDK.EMJSDKParamType","System.String"}},
        {.name="SetSDKData",.result="System.Boolean",.count=2,.parameters={"MJUnionSDK.EMJSDKParamType","System.String"}}
    },7},
    {"JapanSDKFactory",{
        {.name="CreateStrategy",.result="MJUnionSDK.ISDKStrategy",.count=3,.parameters={"UnityEngine.RuntimePlatform","System.Boolean","System.Boolean"}}
    },1},
    {"MJSDKData",{{.name=".ctor",.result="System.Void"}},1},
    {"MJSDKInitData",{{.name=".ctor",.result="System.Void"}},1},
    {"MJSDKLoginData",{{.name=".ctor",.result="System.Void"}},1},
    {"MJSDKUserInfo",{{.name=".ctor",.result="System.Void"}},1}
};
static int japan_test_bad_parent,japan_test_queries;
static uint32_t japan_test_editor_flags;
static void *japan_test_find_class(void *image,const char *space,const char *name) {
    size_t i; (void)image; ++japan_test_queries;
    if (strcmp(space,"MJUnionSDK")) return NULL;
    for (i=0;i<sizeof(japan_test_classes)/sizeof(japan_test_classes[0]);++i)
        if (!strcmp(name,japan_test_classes[i].name)) return japan_test_classes+i;
    return NULL;
}
static void *japan_test_parent(void *klass) {
    return klass==japan_test_classes && !japan_test_bad_parent?japan_test_classes+1:NULL;
}
static uint32_t japan_test_flags(void *klass) { (void)klass; return japan_test_editor_flags; }
static const void *japan_test_methods(void *klass,void **iterator) {
    JapanSdkTestClass *c=klass; size_t index=(size_t)*iterator;
    if (index>=c->count) return NULL;
    *iterator=(void *)(index+1); return c->methods+index;
}
static void *japan_test_field(void *klass,const char *name) {
    if (klass==japan_test_classes+1 && !strcmp(name,"m_Handler")) return &sdk_test_handler_field;
    if ((klass==japan_test_classes+3 || klass==japan_test_classes+4 || klass==japan_test_classes+5) && !strcmp(name,"code")) return &sdk_test_code_field;
    if (klass==japan_test_classes+5 && !strcmp(name,"userInfo")) return &sdk_test_user_field;
    if (klass==japan_test_classes+6 && !strcmp(name,"openId")) return &sdk_test_open_field;
    return NULL;
}
static int japan_sdk_self_test(void) {
    RuntimeApi saved=rt; ClassFieldFn saved_field=class_field; void *saved_classes[LOCAL_TYPE_COUNT];
    int account=local_account,enabled=local_sdk_enabled,ok,queries,constructors=sdk_test_constructors;
    memcpy(saved_classes,local_classes,sizeof(saved_classes));
    local_account=1; fake_image_count=1; manifest_assembly_count=0;
    rt.find_class=japan_test_find_class; rt.image_class_count=NULL; rt.image_class=NULL;
    rt.methods=japan_test_methods; rt.class_parent=japan_test_parent; rt.class_flags=japan_test_flags;
    rt.method_name=fake_method_name; rt.param_count=fake_count; rt.param_type=fake_param;
    rt.return_type=fake_return; rt.method_flags=fake_flags; class_field=japan_test_field;
    ok=setup_local_sdk() && !local_sdk_enabled && !site_enabled(SITE_SdkFactory) && !site_enabled(SITE_SdkRegion) &&
        site_enabled(SITE_SdkTrigger) && site_enabled(SITE_SdkManagerLogin) && site_enabled(SITE_SdkUserInfo);
    japan_test_bad_parent=1; ok=!setup_local_sdk() && ok; japan_test_bad_parent=0;
    japan_test_editor_flags=0x80; ok=!setup_local_sdk() && ok; japan_test_editor_flags=0;
    japan_test_classes[0].methods[3].result="System.Boolean";
    ok=!setup_local_sdk() && ok; japan_test_classes[0].methods[3].result="System.Void";
    japan_test_classes[0].methods[5]=japan_test_classes[0].methods[3]; japan_test_classes[0].count=6;
    ok=!setup_local_sdk() && ok; japan_test_classes[0].count=5;
    sdk_test_code_field.type="System.String"; ok=!setup_local_sdk() && ok; sdk_test_code_field.type="System.Int32";
    japan_test_classes[2].methods[0].parameters[2]="System.Int32";
    ok=!setup_local_sdk() && ok; japan_test_classes[2].methods[0].parameters[2]="System.Boolean";
    ok=setup_local_sdk() && !local_sdk_enabled && sdk_test_constructors==constructors && ok;
    queries=japan_test_queries; local_account=0;
    ok=setup_local_sdk() && japan_test_queries==queries && ok;
    memcpy(local_classes,saved_classes,sizeof(saved_classes));
    rt=saved; class_field=saved_field; local_account=account; local_sdk_enabled=enabled;
    log_line("JP retained SDK: editor/base/factory contracts, shared identity hooks, invalid signatures/layout rejection and original-SDK passthrough: %s",ok?"PASS":"FAIL");
    return ok;
}
static int local_sdk_self_test(void) {
    static const int expected[]={1101,2101,2102,1103,2103,1104,2104,2102,1103,2103};
    void *self,*handler,*other,*klass=(void *)999; size_t i; int ok=1,writes;
    for (i=0;i<LOCAL_TYPE_COUNT;++i) { local_classes[i]=(void *)(uintptr_t)(100+i); local_constructors[i]=(const void *)(uintptr_t)(200+i); }
    local_handler_class=(void *)105; local_sdk_enabled=1;
    local_init_event=101; local_begin_event=102; login_event=103; local_logout_event=104;
    object_class=sdk_test_object_class; class_name=sdk_test_class_name; class_namespace=sdk_test_namespace;
    class_field=sdk_test_field; field_offset=sdk_test_offset; write_barrier=sdk_test_barrier; string_new=sdk_test_string;
    rt.field_type=sdk_test_field_type; rt.field_value=sdk_test_value; rt.object_size=sdk_test_size;
    rt.class_init=sdk_test_class_init; rt.object_new=sdk_test_new; rt.invoke=sdk_test_invoke;
    rt.gc_new=sdk_test_gc_new; rt.gc_target=sdk_test_gc_target; rt.gc_free=sdk_test_gc_free;
    rt.type_name=test_type_name; rt.free_memory=free;
    sdk_register=sdk_test_register; trigger_original=sdk_test_dispatch;
    sdk_factory_original=sdk_test_factory_forward; sdk_region_original=sdk_test_region_forward; sdk_initialize_original=sdk_test_initialize_forward;
    sdk_init_original=sdk_test_init_forward; sdk_login_original=sdk_test_login_forward; sdk_logout_original=sdk_test_login_forward;
    sdk_get_original=sdk_test_get_forward; sdk_set_original=sdk_test_set_forward;
    sites[SITE_SdkRegister].method=(void *)11; sites[SITE_SdkTrigger].method=(void *)12;
    wcscpy(selected_open_id,L"sdk-local-test");
    self=local_sdk_region((void *)17,8,0,0,NULL);
    ok=ok && local_sdk_instance(local_sdk_factory(8,0,0,NULL)); handler=sdk_test_new(local_handler_class);
    local_sdk_initialize(self,NULL,handler,NULL);
    ok=ok && local_sdk_handler(self)==handler && sdk_test_root_count==0;
    local_sdk_init(self,(void *)1,NULL);
    local_sdk_login(self,(void *)2,(void *)3,NULL);
    local_sdk_logout(self,(void *)4,(void *)5,NULL);
    local_sdk_login(self,NULL,(void *)6,NULL);
    ok=ok && sdk_test_event_count==(int)(sizeof(expected)/sizeof(expected[0])) && sdk_test_callback_count==4;
    for (i=0;i<sizeof(expected)/sizeof(expected[0]) && i<(size_t)sdk_test_event_count;++i) ok=ok && sdk_test_events[i]==expected[i];
    ok=ok && !wcscmp(local_sdk_get_data(self,9,NULL,NULL),L"") && !local_sdk_set_data(self,9,NULL,NULL);
    writes=sdk_test_event_count; sdk_test_handler_field.offset=124;
    ok=ok && !local_sdk_reference(self,"MJSDKStrategy","m_Handler","MJUnionSDK.MJSDKHandler",handler) && sdk_test_event_count==writes;
    sdk_test_handler_field.offset=48;
    other=sdk_test_new(klass);
    ok=ok && local_sdk_factory(8,1,1,(void *)7)==(void *)99;
    ok=ok && local_sdk_region((void *)17,8,1,1,(void *)7)==(void *)99;
    local_sdk_initialize(other,(void *)2,(void *)3,(void *)4); local_sdk_init(other,(void *)2,(void *)3);
    local_sdk_login(other,(void *)2,(void *)3,(void *)4); local_sdk_logout(other,(void *)2,(void *)3,(void *)4);
    ok=ok && local_sdk_get_data(other,9,(void *)2,(void *)3)==(void *)88 && local_sdk_set_data(other,9,(void *)2,(void *)3);
    ok=ok && sdk_test_forward==8 && !sdk_test_fail && sdk_test_root_count==0 && sdk_test_constructors==10;
    ok=ok && sdk_cached_login_test();
    rt.domain_get=fake_domain; rt.assemblies=fake_assemblies; rt.assembly_image=fake_image;
    rt.find_class=sdk_test_legacy_class; fake_image_count=1;
    ok=ok && setup_local_sdk() && !local_sdk_enabled && !site_enabled(SITE_SdkFactory) &&
        site_enabled(SITE_SdkManagerLogin) && site_enabled(SITE_SdkUserInfo);
    ok=japan_sdk_self_test() && ok;
    for (i=0;i<sdk_test_object_count;++i) free(sdk_test_objects[i]);
    memset(sites,0,sizeof(sites));
    log_line("Local release SDK: moved fields/enums, callback order, selected identity, GC roots, repeated login/logout and native passthrough: %s",ok?"PASS":"FAIL");
    log_line("Cached SDK login: next-login identity, repeated account changes, direct callback and original-SDK passthrough: %s",ok?"PASS":"FAIL");
    return ok;
}
