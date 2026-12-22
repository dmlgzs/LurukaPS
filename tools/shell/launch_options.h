/* Both clients reach this point after SDK initialization. Their original
 * OpenLaunchOptions predicates differ, so control the UI handoff itself:
 * enabled opens the existing board; disabled completes with Outer defaults. */
typedef void (*LaunchOptionsOpenFn)(void *,const void *);
static LaunchOptionsOpenFn launch_options_open_original;
static void *launch_options_page(void *shell) {
    void *klass=object_class(shell),*field,*page=NULL;
    if (!klass || strcmp(class_name(klass),"AzurShell") || strcmp(class_namespace(klass),"Azur")) return NULL;
    field=class_field(klass,"launchOptionsUI");
    if (!field || !type_matches(rt.field_type(field),"Lens.Gameplay.Managers.AppLaunchOptionsUI")) return NULL;
    rt.field_value(shell,field,&page); return page;
}
static void launch_options_open(void *shell,const void *method) {
    static const MethodSpec constructor={"launch options callback ctor","","",".ctor","System.Void",0,2,{"System.Object","System.IntPtr"}};
    const void *ctor;
    void *options=NULL,*callback=NULL,*klass,*page=NULL,*exception=NULL,*args[2];
    /* Current IL2CPP Action constructors receive a MethodInfo pointer in
     * their IntPtr parameter, as the native OpenLaunchOptions call does. */
    uintptr_t entry=(uintptr_t)sites[SITE_LaunchOptionsComplete].method;
    uint32_t options_root=0,callback_root=0;
    size_t defaults=show_debug_server_select?SITE_LaunchOptionsLocal:SITE_LaunchOptionsOuter;
    if (show_debug_server_select && !(page=launch_options_page(shell))) goto fallback;
    options=rt.invoke(sites[defaults].method,NULL,NULL,&exception);
    if (exception || !options || !(options_root=rt.gc_new(options,0))) goto fallback;
    if (!show_debug_server_select) {
        log_line("Debug startup options disabled; continuing with client Outer defaults");
        args[0]=rt.gc_target(options_root);
        rt.invoke(sites[SITE_LaunchOptionsComplete].method,shell,args,&exception);
    } else {
        /* Use the board's closed generic callback type and the client's own
         * completion method. No delegate field layouts or build RVAs. */
        klass=rt.class_from_type(rt.param_type(sites[SITE_LaunchOptionsBoard].method,1));
        if (!klass || !(ctor=selection_method(klass,&constructor)) ||
            !(callback=rt.object_new(klass)) || !(callback_root=rt.gc_new(callback,0))) goto fallback;
        args[0]=shell; args[1]=&entry;
        rt.invoke(ctor,rt.gc_target(callback_root),args,&exception);
        if (exception) goto fallback;
        args[0]=rt.gc_target(options_root); args[1]=rt.gc_target(callback_root);
        log_line("Debug startup options enabled; opening client launch options board");
        rt.invoke(sites[SITE_LaunchOptionsBoard].method,page,args,&exception);
    }
    /* Either call may already have handed off to the game. Never repeat it
     * after an exception; the native board retains its callback on success. */
    if (exception) log_line("Early launch options: UI/completion threw; not repeating startup");
    if (callback_root) rt.gc_free(callback_root);
    rt.gc_free(options_root);
    return;
fallback:
    if (callback_root) rt.gc_free(callback_root);
    if (options_root) rt.gc_free(options_root);
    log_line("Early launch options: preparation failed; retaining native startup");
    launch_options_open_original(shell,method);
}
