/* Install once during the existing initialization stages. Runtime edits only
 * publish atomic policy values; they never rewrite executing instructions. */
typedef BYTE (*LiveBoolFn)(const void *);
typedef void (*LiveCameraFn)(void *,void *,void *,const void *,const void *,const void *);
typedef void (*LiveNpcFn)(void *,const void *,const void *,void *,const void *);
typedef void (*LiveClearFn)(void *,const void *);
static LiveBoolFn live_info_tls_original,live_info_kcp_original,live_net_kcp_original,live_net_ssl_original;
static LiveCameraFn live_camera_fade_original;
static LiveNpcFn live_npc_fade_original;
static LiveClearFn live_camera_clear;
static BYTE live_info_tls(const void *method) { return setting_enabled(&tcp_only)?0:live_info_tls_original(method); }
static BYTE live_info_kcp(const void *method) { return setting_enabled(&tcp_only)?0:live_info_kcp_original(method); }
static BYTE live_net_kcp(const void *method) { return setting_enabled(&tcp_only)?0:live_net_kcp_original(method); }
static BYTE live_net_ssl(const void *method) { return setting_enabled(&tcp_only)?0:live_net_ssl_original(method); }
/* Win64 passes each 12-byte Vector3 by an indirect pointer. Forward the
 * original pointers unchanged, including the hidden MethodInfo argument. */
static void live_camera_fade(void *self,void *camera,void *pov,const void *from,const void *to,const void *method) {
    if (setting_enabled(&camera_fade)) live_camera_clear(self,sites[SITE_CameraClear].method);
    else live_camera_fade_original(self,camera,pov,from,to,method);
}
static void live_npc_fade(void *self,const void *from,const void *to,void *pov,const void *method) {
    if (setting_enabled(&camera_fade)) live_camera_clear(self,sites[SITE_CameraClear].method);
    else live_npc_fade_original(self,from,to,pov,method);
}
