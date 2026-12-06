/* Keep the client's initialization, last/default selection, validation and
 * confirmation callback intact. This also covers selection after SDK login.
 * Native confirmation destroys the page as it does on a normal button click. */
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
static void server_select_start(void *page,const void *method) {
    server_select_start_original(page,method);
    if (!show_debug_server_select) {
        if (!server_select_ready(page)) {
            log_line("No complete client server/version selection; keeping selector available for correction"); return;
        }
        log_line("Debug server selector disabled; confirming client last/default selection");
        server_select_confirm(page,sites[SITE_ServerSelectConfirm].method);
    }
}
