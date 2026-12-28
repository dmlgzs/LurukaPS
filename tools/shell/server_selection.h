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
static int selection_failed(const char *reason) {
    log_line("Local selector: %s",reason); return 0;
}
static int selection_same_text(void *a,void *b) {
    int32_t length; const uint16_t *left,*right;
    if (!a || !b || (length=rt.string_length(a))<0 || length>128 || rt.string_length(b)!=length) return 0;
    left=rt.string_chars(a); right=rt.string_chars(b);
    return left && right && !memcmp(left,right,(size_t)length*sizeof(uint16_t));
}
static int selection_sync_manual_version(void *assets,void *entry) {
    static const MethodSpec set_text={"manual version input","TMPro","TMP_InputField","SetTextWithoutNotify","System.Void",0,1,{"System.String"}};
    void *field=class_field(object_class(assets),"isOpenVersion"),*toggle=NULL,*input,*text=NULL,*args[1],*exception=NULL,*klass;
    const void *setter; BYTE enabled=0;
    if (!field) return 1; /* Older pages without a manual override need no sync. */
    if (!type_matches(rt.field_type(field),"UnityEngine.UI.Toggle")) return selection_failed("manual version toggle type mismatch");
    rt.field_value(assets,field,&toggle);
    if (!toggle) return 1;
    field=class_field(object_class(toggle),"m_IsOn");
    if (!field || !type_matches(rt.field_type(field),"System.Boolean")) return selection_failed("manual version toggle state unavailable");
    rt.field_value(toggle,field,&enabled);
    if (!enabled) return 1;
    input=server_select_reference(assets,"PageServerAssets","inpuVersion","TMPro.TMP_InputField");
    if (!input) return selection_failed("enabled manual version input unavailable");
    klass=object_class(input); field=class_field(klass,"m_Text");
    if (!field || !type_matches(rt.field_type(field),"System.String")) return selection_failed("manual version text field mismatch");
    setter=selection_method(klass,&set_text);
    if (!setter) {
        klass=find_runtime_class("TMPro","TMP_InputField");
        if (klass) setter=selection_method(klass,&set_text);
    }
    if (!setter) return selection_failed("manual version input setter missing/ambiguous");
    /* Native SuccessSelect replaces versionSelect.version with this text when
     * the toggle is on. A restored old input must not override our default.
     * Suppress value-change callbacks; explicit user edits after Start remain. */
    args[0]=selection_string(entry,"version");
    rt.invoke(setter,input,args,&exception);
    if (exception) return selection_failed("manual version input update threw");
    rt.field_value(input,field,&text);
    if (!selection_same_text(text,args[0])) return selection_failed("manual version input did not retain the selected Release");
    log_line("Local selector: synchronized active manual version input with Release");
    return 1;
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
    if (!list || !rt.invoke) return selection_failed("version list or managed invocation unavailable");
    field=class_field(object_class(list),"_size");
    if (!field || !type_matches(rt.field_type(field),"System.Int32")) return selection_failed("version list size field mismatch");
    rt.field_value(list,field,&count);
    if (count<1 || count>32) return selection_failed("version list size outside supported bounds");
    if (!(get_item=selection_method(object_class(list),&item))) return selection_failed("version list item accessor missing/ambiguous");
    args[0]=&i;
    for (i=0;i<count;i++) {
        candidate=rt.invoke(get_item,list,args,&exception);
        if (exception) return selection_failed("version list item invocation threw");
        if (!release_entry(candidate)) continue;
        if (selected) return selection_failed("multiple usable Release entries");
        selected=candidate;
    }
    if (!selected) return selection_failed("no valid Release entry in this response");
    field=class_field(object_class(assets),"versionSelect");
    if (!field || !type_matches(rt.field_type(field),"Lens.GameLaunchVersion")) return selection_failed("selected version field mismatch");
    offset=field_offset(field); size=rt.object_size(assets);
    if (offset<2*sizeof(void *) || offset>size || sizeof(void *)>size-offset || offset%sizeof(void *)) return selection_failed("selected version field outside object bounds");
    refresh_list=selection_method(object_class(assets),&refresh);
    if (show_debug_server_select && !refresh_list) return selection_failed("version list refresh method missing/ambiguous");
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
    if (exception || !release_entry(candidate) ||
        !selection_same_text(selection_string(candidate,"version"),selection_string(selected,"version"))) {
        write_barrier(assets,(void **)((BYTE *)assets+offset),previous);
        return selection_failed("client refresh did not retain the selected Release");
    }
    if (!selection_sync_manual_version(assets,candidate)) {
        write_barrier(assets,(void **)((BYTE *)assets+offset),previous);
        return 0;
    }
    log_line("Local selector: selected server Release %ls",(const wchar_t *)rt.string_chars(selection_string(selected,"version")));
    return 1;
}
static void server_select_start(void *page,const void *method) {
    int release_ready=1;
    server_select_start_original(page,method);
    if (local_account && setting_enabled(&redirect_api) && !(release_ready=prefer_server_release(page)))
        log_line("Local selector: no unique usable Release selection; retaining native choice");
    if (!show_debug_server_select) {
        if (!server_select_ready(page)) {
            log_line("No complete client server/version selection; keeping selector available for correction"); return;
        }
        if (!release_ready) {
            log_line("Local selector: Release selection failed; keeping selector available for correction"); return;
        }
        log_line("Debug server selector disabled; confirming current selection");
        server_select_confirm(page,sites[SITE_ServerSelectConfirm].method);
    }
}
