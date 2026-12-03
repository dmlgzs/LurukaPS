/* Reserve near code in allocation-granularity blocks; commit 4 KiB pages only
 * as needed. Published pages stay RX forever. A later patch stage uses a fresh
 * writable page, never toggling protection on an executing trampoline page. */
enum { HOOK_SLOT_SIZE=128,HOOK_PAGE_SIZE=4096 };
typedef struct { BYTE *base,*pending; size_t reserved,committed,used; } HookPool;
static HookPool hook_pools[32];
static int hook_slot_compatible(const BYTE *slot,const BYTE *entry,size_t length) {
    size_t position=0,instruction; int64_t relative=(int64_t)(uintptr_t)(slot+64)-(int64_t)(uintptr_t)(entry+5);
    if (relative<INT32_MIN || relative>INT32_MAX) return 0;
    while (position<length) {
        if (entry[position]==0x80 && entry[position+1]==0x3d) {
            int32_t displacement; instruction=7; memcpy(&displacement,entry+position+2,4);
            relative=(int64_t)(uintptr_t)(entry+position+7)+displacement-(int64_t)(uintptr_t)(slot+position+7);
            if (relative<INT32_MIN || relative>INT32_MAX) return 0;
        } else instruction=prologue_instruction(entry+position);
        if (!instruction || position+instruction>length) return 0;
        position+=instruction;
    }
    return 1;
}
static int seal_hook_page(HookPool *pool) {
    DWORD previous; int ok;
    if (!pool->pending) return 1;
    if (!VirtualProtect(pool->pending,HOOK_PAGE_SIZE,PAGE_EXECUTE_READ,&previous)) return 0;
    ok=FlushInstructionCache(GetCurrentProcess(),pool->pending,HOOK_PAGE_SIZE)!=0;
    pool->pending=NULL; pool->used=0; return ok;
}
static int seal_hook_pages(void) {
    size_t i;
    for (i=0;i<sizeof(hook_pools)/sizeof(hook_pools[0]);++i) if (!seal_hook_page(hook_pools+i)) return 0;
    return 1;
}
static BYTE *reserve_hook_pool(const BYTE *entry,size_t length,size_t *reserved) {
    SYSTEM_INFO system; uintptr_t origin,step,forward,backward,minimum,maximum;
    GetSystemInfo(&system); step=system.dwAllocationGranularity; *reserved=(size_t)step;
    origin=(uintptr_t)entry & ~(step-1);
    minimum=origin>0x7fff0000u?origin-0x7fff0000u:(uintptr_t)system.lpMinimumApplicationAddress;
    if (minimum<(uintptr_t)system.lpMinimumApplicationAddress) minimum=(uintptr_t)system.lpMinimumApplicationAddress;
    maximum=origin+0x7fff0000u;
    if (maximum>(uintptr_t)system.lpMaximumApplicationAddress-step) maximum=(uintptr_t)system.lpMaximumApplicationAddress-step;
    forward=origin+step; backward=origin>=step?origin-step:0;
    while (forward<=maximum || backward>=minimum) {
        size_t direction;
        for (direction=0;direction<2;++direction) {
            uintptr_t cursor=direction?backward:forward,next; MEMORY_BASIC_INFORMATION info;
            if (cursor<minimum || cursor>maximum) continue;
            if (!VirtualQuery((void *)cursor,&info,sizeof(info))) {
                if (direction) backward=0; else forward=maximum+step; continue;
            }
            if (info.State==MEM_FREE && hook_slot_compatible((BYTE *)cursor,entry,length) &&
                cursor>=(uintptr_t)info.BaseAddress && cursor+step<=(uintptr_t)info.BaseAddress+info.RegionSize) {
                BYTE *base=VirtualAlloc((void *)cursor,step,MEM_RESERVE,PAGE_NOACCESS);
                if (base) return base;
                /* Another thread may claim a free block between query/reserve. */
                if (direction) backward=cursor>=step?cursor-step:0; else forward=cursor+step;
            } else if (direction) {
                uintptr_t base=(uintptr_t)info.BaseAddress & ~(step-1);
                backward=base>=step?base-step:0;
            } else {
                next=(uintptr_t)info.BaseAddress+info.RegionSize;
                forward=(next+step-1)&~(step-1);
            }
        }
    }
    return NULL;
}
static BYTE *take_hook_slot(HookPool *pool,const BYTE *entry,size_t length) {
    BYTE *slot;
    if (pool->pending && pool->used+HOOK_SLOT_SIZE>HOOK_PAGE_SIZE && !seal_hook_page(pool)) return NULL;
    if (!pool->pending) {
        slot=pool->base+pool->committed;
        if (pool->committed+HOOK_PAGE_SIZE>pool->reserved || !hook_slot_compatible(slot,entry,length)) return NULL;
        if (!VirtualAlloc(slot,HOOK_PAGE_SIZE,MEM_COMMIT,PAGE_READWRITE)) return NULL;
        pool->pending=slot; pool->committed+=HOOK_PAGE_SIZE; pool->used=0;
    }
    slot=pool->pending+pool->used;
    if (!hook_slot_compatible(slot,entry,length)) return NULL;
    pool->used+=HOOK_SLOT_SIZE; return slot;
}
static BYTE *allocate_hook_slot(const BYTE *entry,size_t length) {
    size_t i; HookPool *unused=NULL; BYTE *slot;
    for (i=0;i<sizeof(hook_pools)/sizeof(hook_pools[0]);++i) {
        HookPool *pool=hook_pools+i;
        if (!pool->base) { if (!unused) unused=pool; continue; }
        slot=take_hook_slot(pool,entry,length); if (slot) return slot;
    }
    if (!unused || !(unused->base=reserve_hook_pool(entry,length,&unused->reserved))) return NULL;
    slot=take_hook_slot(unused,entry,length);
    if (!slot) { VirtualFree(unused->base,0,MEM_RELEASE); memset(unused,0,sizeof(*unused)); }
    return slot;
}
#ifdef SHELL_SELF_TEST
static void release_hook_slot(size_t index) {
    BYTE *slot=hook_pages[index]; size_t i,j; hook_pages[index]=NULL;
    if (!slot) return;
    for (i=0;i<sizeof(hook_pools)/sizeof(hook_pools[0]);++i) {
        HookPool *pool=hook_pools+i;
        if (!pool->base || (uintptr_t)slot<(uintptr_t)pool->base || (uintptr_t)slot>=(uintptr_t)pool->base+pool->reserved) continue;
        for (j=0;j<sizeof(hook_pages)/sizeof(hook_pages[0]);++j)
            if ((uintptr_t)hook_pages[j]>=(uintptr_t)pool->base && (uintptr_t)hook_pages[j]<(uintptr_t)pool->base+pool->reserved) return;
        VirtualFree(pool->base,0,MEM_RELEASE); memset(pool,0,sizeof(*pool)); return;
    }
    VirtualFree(slot,0,MEM_RELEASE);
}
#endif
