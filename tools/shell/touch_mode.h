/* Startup-only UI/input selection, following the current client's mobile UI
 * debug action. The real AppConfigManager.Platform and SDK stay unchanged. */
static int32_t touch_android_platform;
static int apply_touch_platforms(int32_t android,int32_t mobile) {
    const size_t setters[]={SITE_TouchMultiPlatform,SITE_TouchBehaviorPlatform,SITE_TouchUIPlatform}; size_t i;
    if (!touch_mode) return 1;
    for (i=0;i<sizeof(setters)/sizeof(setters[0]);++i) {
        void *exception=NULL; int32_t value=i==2?android:mobile; void *arguments[]={&value};
        if (!rt.invoke || !sites[setters[i]].method) return 0;
        rt.invoke(sites[setters[i]].method,NULL,arguments,&exception);
        if (exception) { log_line("Touch mode managed setter failed: %s",method_specs[setters[i]].name); return 0; }
    }
    touch_android_platform=android; return 1;
}
static int prepare_touch_mode(void) {
    int32_t android,mobile;
    if (!touch_mode) return 1;
    if (!bind_export(runtime_module,"il2cpp_runtime_invoke",&rt.invoke,sizeof(rt.invoke)) ||
        !resolve_enum_literal("Lens.Framework.Managers","EAppPlatform","Android","Lens.Framework.Managers.EAppPlatform",&android) ||
        !resolve_enum_literal("Lens.Framework.Utility","EPlatform","Mobile","Lens.Framework.Utility.EPlatform",&mobile) ||
        !apply_touch_platforms(android,mobile)) return 0;
    log_line("Touch mode: mobile UI/input override and platform layouts applied before Lua main; runtime platform unchanged");
    return 1;
}
static int finish_touch_mode(void) {
    void *script,*exception=NULL,*arguments[1];
    if (!touch_mode) return 1;
    /* The client entry also selects AOTBehaviorOnPlatform on [UI Root] and
     * notifies RuntimeContextChanged. Run after Lua main initialized that root,
     * before refreshing device caches. Do not call the resolution/input-policy
     * launch-argument entry or alter the actual AppConfigManager.Platform. */
    if (!rt.invoke || !sites[SITE_TouchUIContext].method) return 0;
    arguments[0]=&touch_android_platform;
    rt.invoke(sites[SITE_TouchUIContext].method,NULL,arguments,&exception);
    if (exception) { log_line("Touch mode client UI context synchronization failed"); return 0; }
    log_line("Touch mode: client AOT UI-root adaptation and runtime-context notification applied");
    script=string_new(touch_mode_script,(int32_t)(sizeof(touch_mode_script)/sizeof(touch_mode_script[0])-1));
    if (!script) return 0;
    arguments[0]=script;
    rt.invoke(sites[SITE_LuaDoString].method,NULL,arguments,&exception);
    if (exception) { log_line("Touch mode Lua layout initialization failed"); return 0; }
    log_line("Touch mode: mobile device cache and input adapter initialized; canvas adaptation left to client");
    return 1;
}
