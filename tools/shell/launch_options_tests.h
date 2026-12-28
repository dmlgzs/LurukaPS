/* Native fixtures only: model both original region branches without Unity. */
static FakeMethod launch_test_ctor;
static int launch_test_original_calls,launch_test_opened,launch_test_completed,launch_test_ctor_calls;
static int launch_test_defaulted,launch_test_local,launch_test_failure,launch_test_failed,launch_test_region;
static BYTE launch_test_roots[2];
static const void *launch_test_tokens[5]={(void *)11,(void *)12,(void *)13,(void *)14,(void *)15};
static const void *launch_test_retained_callback;
static uintptr_t launch_test_retained_entry;
static void *launch_test_class(void *object) { return object==(void *)5?(void *)7:NULL; }
static const char *launch_test_name(void *klass) { return klass==(void *)7?"AzurShell":""; }
static const char *launch_test_namespace(void *klass) { return klass==(void *)7?"Azur":""; }
static void *launch_test_field(void *klass,const char *name) {
    return klass==(void *)7 && !strcmp(name,"launchOptionsUI")?(void *)8:NULL;
}
static const void *launch_test_field_type(void *field) { (void)field; return "Lens.Gameplay.Managers.AppLaunchOptionsUI"; }
static void launch_test_value(void *object,void *field,void *out) {
    if (object!=(void *)5 || field!=(void *)8) launch_test_failed=1;
    *(void **)out=launch_test_failure==1?NULL:(void *)6;
}
static const void *launch_test_param(const void *method,uint32_t index) {
    if (method==(void *)12 && index==1) return "System.Action<Lens.LaunchOptions>";
    return fake_param(method,index);
}
static void *launch_test_callback_class(const void *type) {
    if (strcmp(type,"System.Action<Lens.LaunchOptions>")) launch_test_failed=1;
    return (void *)9;
}
static const void *launch_test_methods(void *klass,void **iterator) {
    if (klass!=(void *)9 || *iterator) return NULL;
    *iterator=(void *)1; return &launch_test_ctor;
}
static void *launch_test_new(void *klass) {
    if (klass!=(void *)9) launch_test_failed=1;
    return (void *)2;
}
static uint32_t launch_test_root(void *object,BYTE pinned) {
    int index=object==(void *)2?1:0;
    if (pinned || (index==0 && object!=(void *)3 && object!=(void *)4) || launch_test_roots[index]) launch_test_failed=1;
    launch_test_roots[index]=1; return (uint32_t)index+1;
}
static void *launch_test_target(uint32_t handle) {
    if (handle<1 || handle>2 || !launch_test_roots[handle-1]) { launch_test_failed=1; return NULL; }
    return handle==2?(void *)2:show_debug_server_select?(void *)4:(void *)3;
}
static void launch_test_free(uint32_t handle) {
    if (handle<1 || handle>2 || !launch_test_roots[handle-1]) launch_test_failed=1;
    else launch_test_roots[handle-1]=0;
}
static void launch_test_original(void *shell,const void *method) {
    if (shell!=(void *)5 || method!=(void *)10 || launch_test_roots[0] || launch_test_roots[1]) launch_test_failed=1;
    ++launch_test_original_calls;
    if (launch_test_region) ++launch_test_opened; else ++launch_test_completed;
}
static void *launch_test_invoke(const void *method,void *object,void **args,void **exception) {
    *exception=NULL;
    if (method==(void *)13 || method==(void *)14) {
        if (object || args) launch_test_failed=1;
        if (method==(void *)13) ++launch_test_defaulted; else ++launch_test_local;
        if (launch_test_failure==2) { *exception=(void *)99; return NULL; }
        return method==(void *)13?(void *)3:(void *)4;
    }
    if (method==&launch_test_ctor) {
        if (object!=(void *)2 || args[0]!=(void *)5 || *(uintptr_t *)args[1]!=15 ||
            !launch_test_roots[0] || !launch_test_roots[1]) launch_test_failed=1;
        ++launch_test_ctor_calls;
        launch_test_retained_callback=args[0]; launch_test_retained_entry=*(uintptr_t *)args[1];
        if (launch_test_failure==3) *exception=(void *)99;
        return NULL;
    }
    if (method==(void *)12) {
        if (object!=(void *)6 || args[0]!=(void *)4 || args[1]!=(void *)2 ||
            !launch_test_roots[0] || !launch_test_roots[1]) launch_test_failed=1;
        ++launch_test_opened;
    } else if (method==(void *)15) {
        if (object!=(void *)5 || !args || args[0]!=(void *)3 || !launch_test_roots[0]) launch_test_failed=1;
        ++launch_test_completed;
    } else launch_test_failed=1;
    if (launch_test_failure==4) *exception=(void *)99;
    return NULL;
}
static int launch_options_self_test(void) {
    RuntimeApi saved=rt; ObjectClassFn saved_class=object_class;
    ClassNameFn saved_name=class_name,saved_namespace=class_namespace; ClassFieldFn saved_field=class_field;
    LaunchOptionsOpenFn original=launch_options_open_original;
    Site before[5]; int preference=show_debug_server_select,ok=1,i;
    memcpy(before,sites+SITE_LaunchOptionsOpen,sizeof(before));
    memset(&launch_test_ctor,0,sizeof(launch_test_ctor));
    launch_test_ctor.name=".ctor"; launch_test_ctor.result="System.Void"; launch_test_ctor.count=2;
    launch_test_ctor.parameters[0]="System.Object"; launch_test_ctor.parameters[1]="System.IntPtr";
    rt.methods=launch_test_methods; rt.method_name=fake_method_name; rt.param_count=fake_count;
    rt.param_type=launch_test_param; rt.return_type=fake_return; rt.method_flags=fake_flags;
    rt.type_name=test_type_name; rt.free_memory=free; rt.invoke=launch_test_invoke;
    rt.field_type=launch_test_field_type; rt.field_value=launch_test_value;
    rt.class_from_type=launch_test_callback_class; rt.object_new=launch_test_new;
    rt.gc_new=launch_test_root; rt.gc_target=launch_test_target; rt.gc_free=launch_test_free;
    object_class=launch_test_class; class_name=launch_test_name; class_namespace=launch_test_namespace; class_field=launch_test_field;
    launch_options_open_original=launch_test_original;
    for (i=0;i<5;++i) sites[SITE_LaunchOptionsOpen+i].method=launch_test_tokens[i];
    sites[SITE_LaunchOptionsComplete].address=(BYTE *)(uintptr_t)123;
    for (launch_test_region=0;launch_test_region<2;++launch_test_region) {
        launch_test_original_calls=launch_test_opened=launch_test_completed=launch_test_ctor_calls=0;
        launch_test_defaulted=launch_test_local=launch_test_failure=launch_test_failed=0;
        memset(launch_test_roots,0,sizeof(launch_test_roots));
        show_debug_server_select=1;
        ok=ok && site_enabled(SITE_LaunchOptionsOpen) && !binding_only_site(SITE_LaunchOptionsOpen) &&
            binding_only_site(SITE_LaunchOptionsBoard) && binding_only_site(SITE_LaunchOptionsComplete);
        launch_options_open((void *)5,(void *)10);
        ok=ok && !launch_test_original_calls && launch_test_opened==1 && !launch_test_completed &&
            launch_test_local==1 && !launch_test_defaulted && launch_test_ctor_calls==1 &&
            launch_test_retained_callback==(void *)5 && launch_test_retained_entry==15;
        show_debug_server_select=0;
        launch_options_open((void *)5,(void *)10);
        ok=ok && !launch_test_original_calls && launch_test_opened==1 && launch_test_completed==1 && launch_test_defaulted==1;
        /* Once startup is handed off, throwing must not repeat either path. */
        launch_test_failure=4;
        launch_options_open((void *)5,(void *)10);
        show_debug_server_select=1;
        launch_options_open((void *)5,(void *)10);
        ok=ok && !launch_test_original_calls && launch_test_opened==2 && launch_test_completed==2;
        launch_test_failure=2;
        launch_options_open((void *)5,(void *)10);
        launch_test_failure=3;
        launch_options_open((void *)5,(void *)10);
        launch_test_failure=1;
        launch_options_open((void *)5,(void *)10);
        ok=ok && launch_test_original_calls==3 && !launch_test_roots[0] && !launch_test_roots[1] && !launch_test_failed;
    }
    rt=saved; object_class=saved_class; class_name=saved_name; class_namespace=saved_namespace; class_field=saved_field;
    launch_options_open_original=original; show_debug_server_select=preference;
    memcpy(sites+SITE_LaunchOptionsOpen,before,sizeof(before));
    log_line("Early launch options: CN/JP forced display, auto entry, callback lifetime and single handoff: %s",ok?"PASS":"FAIL");
    return ok;
}
