/* PageServerAssets.AssetInit copies the patch version list, but initially
 * selects lastVersion or simulateVersion (the built-in resource version).
 * Prefer the server's release entry once, before the user or auto-confirm. */
typedef void (*ServerSelectFn)(void *,const void *);
static ServerSelectFn server_select_start_original,server_select_confirm;
static void *server_select_reference(void *object,const char *owner,const char *name,const char *type) {
    void *klass,*field,*value=NULL;
    if (!object || !(klass=object_class(object)) || strcmp(class_name(klass),owner) || *class_namespace(klass)) return NULL;
    field=class_field(klass,name);
    if (!field || !type_matches(rt.field_type(field),type)) return NULL;
    rt.field_value(object,field,&value); return value;
}
static int server_select_ready(void *page) {
    void *center=server_select_reference(page,"PageServerChoose","pageServerCenter","PageServerCenter");
    void *assets=server_select_reference(page,"PageServerChoose","pageServerAssets","PageServerAssets");
    return server_select_reference(center,"PageServerCenter","serverSelect","Lens.GameLaunchResponseServer") &&
        server_select_reference(assets,"PageServerAssets","versionSelect","Lens.GameLaunchVersion") &&
        server_select_reference(page,"PageServerChoose","callback","System.Action<Lens.GameLaunchResponseServer,Lens.GameLaunchVersion>");
}
static int server_version_valid(const uint16_t *text,int32_t length) {
    int32_t i,parts=1,digits=0;
    if (!text || length<9 || length>128) return 0;
    for (i=0;i<length;i++) {
        if (text[i]>='0' && text[i]<='9') { digits++; continue; }
        if (text[i]!='.' || !digits || ++parts>5) return 0;
        digits=0;
    }
    return parts==5 && digits>0;
}
static const void *selection_method(void *klass,const MethodSpec *spec) {
    void *iter=NULL;
    const void *method,*match=NULL;
    while ((method=rt.methods(klass,&iter))) {
        if (!method_matches(method,spec)) continue;
        if (match) return NULL;
        match=method;
    }
    return match;
}
static void *selection_string(void *entry,const char *name) {
    void *field=class_field(object_class(entry),name),*value=NULL;
    if (field && type_matches(rt.field_type(field),"System.String")) rt.field_value(entry,field,&value);
    return value;
}
static int release_entry(void *entry) {
    void *klass,*tag,*version;
    const uint16_t *chars;
    if (!entry || !(klass=object_class(entry)) || strcmp(class_name(klass),"GameLaunchVersion") ||
        strcmp(class_namespace(klass),"Lens")) return 0;
    tag=selection_string(entry,"jobTag");
    if (!tag || rt.string_length(tag)!=7 || !(chars=rt.string_chars(tag)) ||
        memcmp(chars,L"Release",7*sizeof(uint16_t))) return 0;
    version=selection_string(entry,"version");
    return version && server_version_valid(rt.string_chars(version),rt.string_length(version));
}
static int prefer_server_release(void *page) {
    static const MethodSpec item={"version list item","","","get_Item","Lens.GameLaunchVersion",0,1,{"System.Int32"}};
    static const MethodSpec refresh={"refresh versions","","PageServerAssets","RefreshVersionList","System.Void",0,0,{0}};
    void *assets=server_select_reference(page,"PageServerChoose","pageServerAssets","PageServerAssets");
    void *list=server_select_reference(assets,"PageServerAssets","versionList","System.Collections.Generic.List<Lens.GameLaunchVersion>");
    static const MethodSpec set_filter={"filter","","PageServerAssets","SetHotTagFilter","System.Void",0,1,{"System.Int32"}};
    void *field,*exception=NULL,*selected=NULL,*candidate,*previous=NULL,*args[1];
    const void *get_item,*refresh_list;
    int32_t count=0,i;
    size_t size,offset;
    if (!list || !rt.invoke) return 0;
    field=class_field(object_class(list),"_size");
    if (!field || !type_matches(rt.field_type(field),"System.Int32")) return 0;
    rt.field_value(list,field,&count);
    if (count<1 || count>32 || !(get_item=selection_method(object_class(list),&item))) return 0;
    args[0]=&i;
    for (i=0;i<count;i++) {
        candidate=rt.invoke(get_item,list,args,&exception);
        if (exception) return 0;
        if (!release_entry(candidate)) continue;
        if (selected) return 0;
        selected=candidate;
    }
    if (!selected) return 0;
    field=class_field(object_class(assets),"versionSelect");
    if (!field || !type_matches(rt.field_type(field),"Lens.GameLaunchVersion")) return 0;
    offset=field_offset(field); size=rt.object_size(assets);
    if (offset<2*sizeof(void *) || offset>size || sizeof(void *)>size-offset || offset%sizeof(void *)) return 0;
    refresh_list=selection_method(object_class(assets),&refresh);
    if (show_debug_server_select && !refresh_list) return 0;
    /* The original list owns the managed version. Keep native confirmation,
     * history persistence and user edits on the normal client path. */
    rt.field_value(assets,field,&previous);
    write_barrier(assets,(void **)((BYTE *)assets+offset),selected);
    if (show_debug_server_select) rt.invoke(refresh_list,assets,NULL,&exception);
    rt.field_value(assets,field,&candidate);
    if (show_debug_server_select && !exception && !candidate) {
        /* A release without hotHistory has tag 0. A saved nonzero UI filter
         * can clear versionSelect during refresh. Retry once with All. */
        const void *reset=selection_method(object_class(assets),&set_filter);
        int32_t all=0;
        if (reset) {
            args[0]=&all;
            rt.invoke(reset,assets,args,&exception);
            if (!exception) {
                write_barrier(assets,(void **)((BYTE *)assets+offset),selected);
                rt.invoke(refresh_list,assets,NULL,&exception);
                rt.field_value(assets,field,&candidate);
            }
        }
    }
    if (exception || candidate!=selected) {
        write_barrier(assets,(void **)((BYTE *)assets+offset),previous);
        return 0;
    }
    log_line("Local selector: selected server Release %ls",(const wchar_t *)rt.string_chars(selection_string(selected,"version")));
    return 1;
}
static void server_select_start(void *page,const void *method) {
    server_select_start_original(page,method);
    if (local_account && setting_enabled(&redirect_api) && !prefer_server_release(page))
        log_line("Local selector: no unique usable Release selection; retaining native choice");
    if (!show_debug_server_select) {
        if (!server_select_ready(page)) {
            log_line("No complete client server/version selection; keeping selector available for correction"); return;
        }
        log_line("Debug server selector disabled; confirming current selection");
        server_select_confirm(page,sites[SITE_ServerSelectConfirm].method);
    }
}
