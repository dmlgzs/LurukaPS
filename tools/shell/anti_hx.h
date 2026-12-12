/* Keep initialization side effects and its once-only guard. The native init
 * can reach an inlined/bridged writer, so enforce the real property on return
 * as well as intercepting later property writes. No localization file edits. */
typedef void (*AntiHXInitFn)(void *,const void *);
typedef void (*AntiHXSetFn)(BYTE,const void *);
static AntiHXInitFn anti_hx_init_original;
static AntiHXSetFn anti_hx_set_original;
static volatile LONG anti_hx_notified;
static void anti_hx_set(BYTE value,const void *method) {
    anti_hx_set_original(anti_hx?1:value,method);
}
static void anti_hx_init(void *self,const void *method) {
    anti_hx_init_original(self,method);
    if (anti_hx) {
        anti_hx_set(1,sites[SITE_AntiHXSet].method);
        if (!InterlockedCompareExchange(&anti_hx_notified,1,0)) log_line("AntiHXEnabled forced true after client initialization");
    }
}
