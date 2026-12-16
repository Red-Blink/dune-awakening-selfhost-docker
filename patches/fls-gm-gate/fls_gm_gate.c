/*
 * Dune: Awakening Dedicated Server (Linux Shipping)
 * Hybrid Auto-Updating FLS-Gated GM / Admin Hook (LD_PRELOAD) — Option C
 *
 * 3-Stage Offset Resolution Architecture:
 *   Stage 1: External Build-ID-keyed cache / admin override (/opt/dune-local/offsets.conf)
 *            Allows instant zero-recompile updates or overrides per ELF GNU Build-ID.
 *   Stage 2: Verified built-in build table (2201293-0-shipping, 2196818-0-shipping)
 *            Matched strictly via build-guarded vtable verification.
 *   Stage 3: Live Runtime Auto-Resolver (for future Funcom server updates!)
 *            Resolves all 12 VTables via dlsym(RTLD_DEFAULT, "_ZTV..."), dynamically
 *            locates vtable slots, helper functions, and struct offsets directly from
 *            live machine code inside verified PT_LOAD bounds, validates every target
 *            before patching, and caches the discovered Build-ID profile to offsets.conf.
 *            Fail-safe: if any critical check fails, hooks are cleanly skipped (no crash).
 *
 * Environment controls:
 *   DUNE_FLS_WHITELIST         Path to FLS whitelist (default: /opt/dune-local/fls-gm-whitelist.txt)
 *   DUNE_FLS_OFFSETS_FILE      Path to offsets.conf  (default: /opt/dune-local/offsets.conf)
 *   DUNE_FLS_PRIVILEGE_LEVEL   Admin (default, 0xff) | GM (0x7f) | PowerTester (0x3f)
 *   DUNE_FLS_FORCE_AUTORESOLVE Set to 1 to bypass Stage 1 & 2 and exercise Stage 3 live
 */

#define _GNU_SOURCE
#include <ctype.h>
#include <stdarg.h>
#include <dlfcn.h>
#include <elf.h>
#include <link.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

typedef struct {
    char build_name[96];

    /* Vtable slots & expected original targets (all RVAs relative to g_base) */
    uintptr_t vtable_try_elevate;
    uintptr_t orig_try_elevate;
    uintptr_t vtable_can_exec;
    uintptr_t orig_can_exec;
    uintptr_t vtable_pc_can_serverexec;
    uintptr_t vtable_pcb_can_serverexec;
    uintptr_t orig_can_serverexec;
    uintptr_t vtable_cm_process_exec;
    uintptr_t orig_cm_process_exec;
    uintptr_t super_cm_process_exec;

    uintptr_t vtable_power_cost;
    uintptr_t vtable_power_cost_fd;
    uintptr_t orig_power_cost;
    uintptr_t vtable_stamina_cost;
    uintptr_t vtable_stamina_cost_fd;
    uintptr_t orig_stamina_cost;
    uintptr_t vtable_melee_stamina;
    uintptr_t orig_melee_stamina;
    uintptr_t vtable_server_stamina;
    uintptr_t orig_server_stamina;

    uintptr_t vtable_attr_post_ge;
    uintptr_t orig_attr_post_ge;
    uintptr_t vtable_attr_pre_change;
    uintptr_t orig_attr_pre_change;
    uintptr_t vtable_attr_pre_base;
    uintptr_t orig_attr_pre_base;

    /* Direct helper functions (RVAs relative to g_base) */
    uintptr_t attr_get_owning_asc;
    uintptr_t asc_set_numeric_base;
    uintptr_t set_player_privs;
    uintptr_t dune_cheat_static_class;
    uintptr_t dune_char_static_class;
    uintptr_t dune_pc_static_class;
    uintptr_t pc_set_cheat_mode;
    uintptr_t asc_get_avatar_actor;
    uintptr_t pc_add_cheats;

    /* Struct field offsets */
    uintptr_t pc_cheat_manager;
    uintptr_t pc_cheat_class;
    uintptr_t pc_fls_id_fstring;
    uintptr_t pc_priv_component;
    uintptr_t pc_cheats_data;
    uintptr_t pc_cheats_num;
    uintptr_t priv_comp_privileges;
    uintptr_t attr_cur_stamina;
    uintptr_t attr_cur_stamina_cur;
    uintptr_t attr_max_stamina_cur;
    uintptr_t attr_cur_power;
    uintptr_t attr_cur_power_cur;
    uintptr_t attr_max_power_cur;
} DuneBuildOffsets;

static const DuneBuildOffsets kBuiltinBuilds[] = {
    {
        /* Verified via live disassembly of seabass-server:2201293-0-shipping */
        .build_name                = "2201293-0-shipping",
        .vtable_try_elevate        = 0x15e79790ULL,
        .orig_try_elevate          = 0x0da08a90ULL,
        .vtable_can_exec           = 0x15e797a8ULL,
        .orig_can_exec             = 0x0da08af0ULL,
        .vtable_pc_can_serverexec  = 0x15dda7a8ULL,
        .vtable_pcb_can_serverexec = 0x15de1418ULL,
        .orig_can_serverexec       = 0x0d74e670ULL,
        .vtable_cm_process_exec    = 0x15db9cd0ULL,
        .orig_cm_process_exec      = 0x0d6787f0ULL,
        .super_cm_process_exec     = 0x12c73f70ULL,

        .vtable_power_cost         = 0x15aeacd8ULL,
        .vtable_power_cost_fd      = 0x15aeb098ULL,
        .orig_power_cost           = 0x0c984a30ULL,
        .vtable_stamina_cost       = 0x15aeb458ULL,
        .vtable_stamina_cost_fd    = 0x15aeb818ULL,
        .orig_stamina_cost         = 0x0c984e30ULL,
        .vtable_melee_stamina      = 0x15aedd98ULL,
        .orig_melee_stamina        = 0x0c986230ULL,
        .vtable_server_stamina     = 0x15aee158ULL,
        .orig_server_stamina       = 0x0c9864f0ULL,

        .vtable_attr_post_ge       = 0x15ad7868ULL,
        .orig_attr_post_ge         = 0x0c955f30ULL,
        .vtable_attr_pre_change    = 0x15ad7870ULL,
        .orig_attr_pre_change      = 0x0c955430ULL,
        .vtable_attr_pre_base      = 0x15ad7880ULL,
        .orig_attr_pre_base        = 0x0a3648b0ULL,

        .attr_get_owning_asc       = 0x0a6dd2b0ULL,
        .asc_set_numeric_base      = 0x0a6bba60ULL,
        .set_player_privs          = 0x0da07e90ULL,
        .dune_cheat_static_class   = 0x0d66b170ULL,
        .dune_char_static_class    = 0x0d4d92d0ULL,
        .dune_pc_static_class      = 0x0d72c790ULL,
        .pc_set_cheat_mode         = 0x0d7415b0ULL,
        .asc_get_avatar_actor      = 0x0a6c0e10ULL,
        .pc_add_cheats             = 0x1335b640ULL,

        .pc_cheat_manager          = 0x04b0ULL,
        .pc_cheat_class            = 0x04b8ULL,
        .pc_fls_id_fstring         = 0x0a28ULL,
        .pc_priv_component         = 0x0c70ULL,
        .pc_cheats_data            = 0x1050ULL,
        .pc_cheats_num             = 0x1058ULL,
        .priv_comp_privileges      = 0x0148ULL,
        .attr_cur_stamina          = 0x0290ULL,
        .attr_cur_stamina_cur      = 0x029cULL,
        .attr_max_stamina_cur      = 0x02bcULL,
        .attr_cur_power            = 0x0320ULL,
        .attr_cur_power_cur        = 0x032cULL,
        .attr_max_power_cur        = 0x033cULL,
    },
    {
        /* Verified offsets for seabass-server:2196818-0-shipping */
        .build_name                = "2196818-0-shipping",
        .vtable_try_elevate        = 0x15e6c7b0ULL,
        .orig_try_elevate          = 0x0da04630ULL,
        .vtable_can_exec           = 0x15e6c7c8ULL,
        .orig_can_exec             = 0x0da04690ULL,
        .vtable_pc_can_serverexec  = 0x15dcd878ULL,
        .vtable_pcb_can_serverexec = 0x15dd44e8ULL,
        .orig_can_serverexec       = 0x0d749fa0ULL,
        .vtable_cm_process_exec    = 0x15dacdc0ULL,
        .orig_cm_process_exec      = 0x0d674190ULL,
        .super_cm_process_exec     = 0x12c6ac60ULL,

        .vtable_power_cost         = 0x15addcd8ULL,
        .vtable_power_cost_fd      = 0x15ade098ULL,
        .orig_power_cost           = 0x0c97fd70ULL,
        .vtable_stamina_cost       = 0x15ade458ULL,
        .vtable_stamina_cost_fd    = 0x15ade818ULL,
        .orig_stamina_cost         = 0x0c980170ULL,
        .vtable_melee_stamina      = 0x15ae0d98ULL,
        .orig_melee_stamina        = 0x0c981570ULL,
        .vtable_server_stamina     = 0x15ae1158ULL,
        .orig_server_stamina       = 0x0c981830ULL,

        .vtable_attr_post_ge       = 0x15aca868ULL,
        .orig_attr_post_ge         = 0x0c9512a0ULL,
        .vtable_attr_pre_change    = 0x15aca870ULL,
        .orig_attr_pre_change      = 0x0c950800ULL,
        .vtable_attr_pre_base      = 0x15aca880ULL,
        .orig_attr_pre_base        = 0x0a3608b0ULL,

        .attr_get_owning_asc       = 0x0a6d92b0ULL,
        .asc_set_numeric_base      = 0x0a6b7a60ULL,
        .set_player_privs          = 0x0da03a30ULL,
        .dune_cheat_static_class   = 0x0d666b40ULL,
        .dune_char_static_class    = 0x0d4d4f70ULL,
        .dune_pc_static_class      = 0x0d728130ULL,
        .pc_set_cheat_mode         = 0x0d73cee0ULL,
        .asc_get_avatar_actor      = 0x0a6bce10ULL,
        .pc_add_cheats             = 0x133522c0ULL,

        .pc_cheat_manager          = 0x04b0ULL,
        .pc_cheat_class            = 0x04b8ULL,
        .pc_fls_id_fstring         = 0x0a28ULL,
        .pc_priv_component         = 0x0c78ULL,
        .pc_cheats_data            = 0x1000ULL,
        .pc_cheats_num             = 0x1008ULL,
        .priv_comp_privileges      = 0x0148ULL,
        .attr_cur_stamina          = 0x0290ULL,
        .attr_cur_stamina_cur      = 0x029cULL,
        .attr_max_stamina_cur      = 0x02bcULL,
        .attr_cur_power            = 0x0320ULL,
        .attr_cur_power_cur        = 0x032cULL,
        .attr_max_power_cur        = 0x033cULL,
    }
};

/* Core UE 5.2 object offsets (stable across UE 5.2) */
#define OFF_UOBJ_CLASS_PRIVATE        0x0010ULL
#define OFF_UOBJ_OUTER_PRIVATE        0x0020ULL
#define OFF_PAWN_CONTROLLER           0x0380ULL
/* God read-back (activity log): APlayerController::Pawn and AActor's
 * bCanBeDamaged bit, from the 2181988 / 2196818 reflection dumps (idea from
 * drkshrk's dune2 build). Not trusted blindly: the pawn must point back to the
 * controller and be a Dune character, and the flag must actually flip when God
 * runs; otherwise the read-back switches itself off for this process. */
#define OFF_CONTROLLER_PAWN           0x0388ULL
#define OFF_ACTOR_CAN_BE_DAMAGED      0x00BAULL
#define MASK_ACTOR_CAN_BE_DAMAGED     0x04U

#define ECHEAT_DISABLE_STAMINA        3
#define ECHEAT_DISABLE_POWER          4
#define ECHEAT_INFINITE_AMMO          5
#define ECHEAT_INFINITE_AMMO_RELOAD   6

#define DUNE_PRIV_USER                0x00
#define DUNE_PRIV_POWERTESTER         0x3f
#define DUNE_PRIV_GM                  0x7f
#define DUNE_PRIV_ADMIN               0xff

#define DEFAULT_WHITELIST_PATH        "/opt/dune-local/fls-gm-whitelist.txt"
#define DEFAULT_OFFSETS_PATH          "/opt/dune-local/offsets.conf"
#define FALLBACK_SAVED_OFFSETS_PATH   "/home/dune/server/DuneSandbox/Saved/fls-gm-offsets.conf"

typedef struct {
    uint16_t *Data;
    int32_t ArrayNum;
    int32_t ArrayMax;
} FString;

typedef struct {
    uintptr_t start;
    uintptr_t end;
    uint32_t flags;
} MemSeg;

typedef void (*SetPlayerPrivilegesFn)(void *GameSession, void *PlayerController, uint8_t Privileges);
typedef uint8_t (*CanPlayerExecuteCommandFn)(void *GameSession, uint8_t Privileges, const FString *Command);
typedef uint8_t (*CanServerExecFn)(void *PlayerController, const FString *Command);
typedef uint8_t (*ProcessConsoleExecFn)(void *Obj, const uint16_t *Cmd, void *Ar, void *Executor);
typedef float (*CalcCostFn)(void *Self, const void *ExecParams, const void *EvalParams, void *TargetASC, float BaseCost);
typedef void (*PreAttrChangeFn)(void *AttrSet, const void *Attribute, float *NewValue);
typedef void (*PostGeExecFn)(void *AttrSet, const void *Data);
typedef void *(*GetOwningAscFn)(void *AttrSet);
typedef void (*SetNumericAttrBaseFn)(void *ASC, const void *Attribute, float NewBaseValue);
typedef void (*SetCheatModeFn)(void *PlayerController, uint8_t Mode, uint8_t bEnable);
typedef void *(*GetAvatarActorFn)(void *ASC);
typedef void (*AddCheatsFn)(void *PlayerController, uint8_t bForce);
typedef void *(*StaticClassFn)(void);

static uintptr_t g_base = 0;
static MemSeg g_segs[16];
static int g_seg_count = 0;
static char g_build_id[96] = "unknown";

static DuneBuildOffsets g_active_build;
static const DuneBuildOffsets *g_build = NULL;

static SetPlayerPrivilegesFn g_set_privs = NULL;
static CanPlayerExecuteCommandFn g_orig_can_exec = NULL;
static CanServerExecFn g_orig_can_server_exec = NULL;
static ProcessConsoleExecFn g_orig_cm_process_exec = NULL;
static ProcessConsoleExecFn g_super_cm_process_exec = NULL;
static CalcCostFn g_orig_power_cost = NULL;
static CalcCostFn g_orig_stamina_cost = NULL;
static CalcCostFn g_orig_melee_stamina_cost = NULL;
static CalcCostFn g_orig_server_stamina_cost = NULL;
static PreAttrChangeFn g_orig_pre_attr_change = NULL;
static PreAttrChangeFn g_orig_pre_attr_base = NULL;
static PostGeExecFn g_orig_post_ge_exec = NULL;
static GetOwningAscFn g_get_owning_asc = NULL;
static SetNumericAttrBaseFn g_set_numeric_attr_base = NULL;
static SetCheatModeFn g_set_cheat_mode = NULL;
static GetAvatarActorFn g_get_avatar_actor = NULL;
static AddCheatsFn g_add_cheats = NULL;
static StaticClassFn g_get_dune_cheat_class = NULL;
static StaticClassFn g_get_dune_char_class = NULL;
static StaticClassFn g_get_dune_pc_class = NULL;

/* ============================================================================
 * Safe Memory & ELF Inspection Helpers
 * ============================================================================ */

static int is_rva_in_seg(uintptr_t rva, size_t len, uint32_t req_flags) {
    if (rva + len < rva) return 0;
    for (int i = 0; i < g_seg_count; i++) {
        if ((g_segs[i].flags & req_flags) == req_flags &&
            rva >= g_segs[i].start && (rva + len) <= g_segs[i].end) {
            return 1;
        }
    }
    return 0;
}

static int is_readable_rva(uintptr_t rva, size_t len) {
    return is_rva_in_seg(rva, len, PF_R);
}

static int is_exec_rva(uintptr_t rva, size_t len) {
    return is_rva_in_seg(rva, len, PF_R | PF_X);
}

static const uint8_t *rva_ptr(uintptr_t rva) {
    return (const uint8_t *)(g_base + rva);
}

static uint32_t read_u32_rva(uintptr_t rva) {
    uint32_t v = 0;
    memcpy(&v, rva_ptr(rva), sizeof(v));
    return v;
}

static int32_t read_i32_rva(uintptr_t rva) {
    int32_t v = 0;
    memcpy(&v, rva_ptr(rva), sizeof(v));
    return v;
}

static uint64_t read_u64_rva(uintptr_t rva) {
    uint64_t v = 0;
    memcpy(&v, rva_ptr(rva), sizeof(v));
    return v;
}

static uintptr_t read_vtable_fn_rva(uintptr_t vtable_rva, uintptr_t slot_off) {
    uintptr_t slot_rva = vtable_rva + 0x10ULL + slot_off;
    if (!is_readable_rva(slot_rva, 8)) return 0;
    uintptr_t abs_fn = (uintptr_t)read_u64_rva(slot_rva);
    if (abs_fn <= g_base) return 0;
    uintptr_t fn_rva = abs_fn - g_base;
    return is_exec_rva(fn_rva, 8) ? fn_rva : 0;
}

static uintptr_t resolve_dynsym_rva(const char *sym_name) {
    void *p = dlsym(RTLD_DEFAULT, sym_name);
    if (!p) return 0;
    uintptr_t addr = (uintptr_t)p;
    if (addr <= g_base) return 0;
    uintptr_t rva = addr - g_base;
    return is_readable_rva(rva, 16) ? rva : 0;
}

static void extract_gnu_build_id(const Elf64_Phdr *phdr) {
    const uint8_t *p = (const uint8_t *)(g_base + phdr->p_vaddr);
    const uint8_t *end = p + phdr->p_memsz;
    while (p + sizeof(Elf64_Nhdr) <= end) {
        Elf64_Nhdr nh;
        memcpy(&nh, p, sizeof(nh));
        p += sizeof(nh);
        size_t name_aligned = (nh.n_namesz + 3U) & ~3U;
        size_t desc_aligned = (nh.n_descsz + 3U) & ~3U;
        if (p + name_aligned + desc_aligned > end) break;
        if (nh.n_type == NT_GNU_BUILD_ID && nh.n_namesz == 4 && memcmp(p, "GNU", 4) == 0 &&
            nh.n_descsz > 0 && nh.n_descsz <= 40) {
            const uint8_t *desc = p + name_aligned;
            static const char hex[] = "0123456789abcdef";
            size_t out = 0;
            for (uint32_t i = 0; i < nh.n_descsz && out + 2 < sizeof(g_build_id); i++) {
                g_build_id[out++] = hex[(desc[i] >> 4) & 0xf];
                g_build_id[out++] = hex[desc[i] & 0xf];
            }
            g_build_id[out] = '\0';
            return;
        }
        p += name_aligned + desc_aligned;
    }
}

static int phdr_cb(struct dl_phdr_info *info, size_t size, void *data) {
    (void)size;
    (void)data;
    if (info->dlpi_name && info->dlpi_name[0] == '\0') {
        g_base = (uintptr_t)info->dlpi_addr;
        g_seg_count = 0;
        for (int i = 0; i < info->dlpi_phnum; i++) {
            const Elf64_Phdr *ph = &info->dlpi_phdr[i];
            if (ph->p_type == PT_LOAD && g_seg_count < 16) {
                g_segs[g_seg_count].start = (uintptr_t)ph->p_vaddr;
                g_segs[g_seg_count].end   = (uintptr_t)(ph->p_vaddr + ph->p_filesz);
                g_segs[g_seg_count].flags = ph->p_flags;
                g_seg_count++;
            } else if (ph->p_type == PT_NOTE) {
                extract_gnu_build_id(ph);
            }
        }
        return 1;
    }
    return 0;
}

/* ============================================================================
 * Stage 1: External offsets.conf Loader & Atomic Auto-Cache Writer
 * ============================================================================ */

static int parse_offset_kv(DuneBuildOffsets *b, const char *key, const char *val) {
    if (strcmp(key, "build_name") == 0) {
        snprintf(b->build_name, sizeof(b->build_name), "%s", val);
        return 1;
    }
    char *endp = NULL;
    uintptr_t v = (uintptr_t)strtoull(val, &endp, 0);
    if (!endp || *endp != '\0') return 0;

#define MAP_FIELD(fname) if (strcmp(key, #fname) == 0) { b->fname = v; return 1; }
    MAP_FIELD(vtable_try_elevate)
    MAP_FIELD(orig_try_elevate)
    MAP_FIELD(vtable_can_exec)
    MAP_FIELD(orig_can_exec)
    MAP_FIELD(vtable_pc_can_serverexec)
    MAP_FIELD(vtable_pcb_can_serverexec)
    MAP_FIELD(orig_can_serverexec)
    MAP_FIELD(vtable_cm_process_exec)
    MAP_FIELD(orig_cm_process_exec)
    MAP_FIELD(super_cm_process_exec)
    MAP_FIELD(vtable_power_cost)
    MAP_FIELD(vtable_power_cost_fd)
    MAP_FIELD(orig_power_cost)
    MAP_FIELD(vtable_stamina_cost)
    MAP_FIELD(vtable_stamina_cost_fd)
    MAP_FIELD(orig_stamina_cost)
    MAP_FIELD(vtable_melee_stamina)
    MAP_FIELD(orig_melee_stamina)
    MAP_FIELD(vtable_server_stamina)
    MAP_FIELD(orig_server_stamina)
    MAP_FIELD(vtable_attr_post_ge)
    MAP_FIELD(orig_attr_post_ge)
    MAP_FIELD(vtable_attr_pre_change)
    MAP_FIELD(orig_attr_pre_change)
    MAP_FIELD(vtable_attr_pre_base)
    MAP_FIELD(orig_attr_pre_base)
    MAP_FIELD(attr_get_owning_asc)
    MAP_FIELD(asc_set_numeric_base)
    MAP_FIELD(set_player_privs)
    MAP_FIELD(dune_cheat_static_class)
    MAP_FIELD(dune_char_static_class)
    MAP_FIELD(dune_pc_static_class)
    MAP_FIELD(pc_set_cheat_mode)
    MAP_FIELD(asc_get_avatar_actor)
    MAP_FIELD(pc_add_cheats)
    MAP_FIELD(pc_cheat_manager)
    MAP_FIELD(pc_cheat_class)
    MAP_FIELD(pc_fls_id_fstring)
    MAP_FIELD(pc_priv_component)
    MAP_FIELD(pc_cheats_data)
    MAP_FIELD(pc_cheats_num)
    MAP_FIELD(priv_comp_privileges)
    MAP_FIELD(attr_cur_stamina)
    MAP_FIELD(attr_cur_stamina_cur)
    MAP_FIELD(attr_max_stamina_cur)
    MAP_FIELD(attr_cur_power)
    MAP_FIELD(attr_cur_power_cur)
    MAP_FIELD(attr_max_power_cur)
#undef MAP_FIELD
    return 0;
}

static int validate_build_offsets(const DuneBuildOffsets *b) {
    if (!b->vtable_try_elevate || !b->orig_try_elevate ||
        !b->vtable_can_exec || !b->orig_can_exec ||
        !b->set_player_privs || !b->pc_fls_id_fstring || !b->pc_priv_component) {
        return 0;
    }
    if (!is_readable_rva(b->vtable_try_elevate, 8) || !is_readable_rva(b->vtable_can_exec, 8)) {
        return 0;
    }
    uintptr_t cur_elev = (uintptr_t)read_u64_rva(b->vtable_try_elevate);
    uintptr_t cur_exec = (uintptr_t)read_u64_rva(b->vtable_can_exec);
    return (cur_elev == g_base + b->orig_try_elevate) &&
           (cur_exec == g_base + b->orig_can_exec);
}

static int load_offsets_from_file(const char *path, DuneBuildOffsets *out) {
    FILE *fp = fopen(path, "r");
    if (!fp) return 0;

    char target_hdr[128];
    snprintf(target_hdr, sizeof(target_hdr), "[build:%s]", g_build_id);

    DuneBuildOffsets tmp;
    memset(&tmp, 0, sizeof(tmp));
    snprintf(tmp.build_name, sizeof(tmp.build_name), "conf:%.12s", g_build_id);
    /* Sensible UE 5.2 defaults if optional struct keys omitted */
    tmp.pc_cheat_manager     = 0x04b0ULL;
    tmp.pc_cheat_class       = 0x04b8ULL;
    tmp.priv_comp_privileges = 0x0148ULL;
    tmp.attr_cur_stamina     = 0x0290ULL;
    tmp.attr_cur_stamina_cur = 0x029cULL;
    tmp.attr_max_stamina_cur = 0x02bcULL;
    tmp.attr_cur_power       = 0x0320ULL;
    tmp.attr_cur_power_cur   = 0x032cULL;
    tmp.attr_max_power_cur   = 0x033cULL;

    char line[256];
    int in_section = 0;
    int matched_section = 0;
    int parsed_keys = 0;

    while (fgets(line, sizeof(line), fp)) {
        char *p = line;
        while (*p && isspace((unsigned char)*p)) p++;
        if (*p == '#' || *p == ';' || *p == '\0') continue;
        char *end = p + strlen(p);
        while (end > p && isspace((unsigned char)end[-1])) *--end = '\0';

        if (*p == '[') {
            in_section = (strcasecmp(p, target_hdr) == 0);
            if (in_section) matched_section = 1;
            continue;
        }
        if (!in_section) continue;

        char *eq = strchr(p, '=');
        if (!eq) continue;
        *eq = '\0';
        char *k = p;
        char *v = eq + 1;
        char *ke = eq;
        while (ke > k && isspace((unsigned char)ke[-1])) *--ke = '\0';
        while (*v && isspace((unsigned char)*v)) v++;

        if (parse_offset_kv(&tmp, k, v)) {
            parsed_keys++;
        }
    }
    fclose(fp);

    if (matched_section && parsed_keys >= 15 && validate_build_offsets(&tmp)) {
        *out = tmp;
        return 1;
    }
    return 0;
}

static int file_has_build_section(const char *path, const char *build_id) {
    FILE *fp = fopen(path, "r");
    if (!fp) return 0;
    char target_hdr[128];
    snprintf(target_hdr, sizeof(target_hdr), "[build:%s]", build_id);
    char line[256];
    int found = 0;
    while (fgets(line, sizeof(line), fp)) {
        char *p = line;
        while (*p && isspace((unsigned char)*p)) p++;
        char *end = p + strlen(p);
        while (end > p && isspace((unsigned char)end[-1])) *--end = '\0';
        if (strcasecmp(p, target_hdr) == 0) {
            found = 1;
            break;
        }
    }
    fclose(fp);
    return found;
}

static int save_offsets_to_file(const char *path, const DuneBuildOffsets *b) {
    if (!path || !path[0] || strcmp(g_build_id, "unknown") == 0) return 0;
    if (file_has_build_section(path, g_build_id)) return 1;

    FILE *fp = fopen(path, "a");
    if (!fp) return 0;

    fprintf(fp, "\n# Auto-resolved by libdune_fls_gm_gate.so (Option C Hybrid)\n");
    fprintf(fp, "[build:%s]\n", g_build_id);
    fprintf(fp, "build_name=%s\n", b->build_name);
#define WRITE_HEX(fname) fprintf(fp, #fname "=0x%lx\n", (unsigned long)b->fname)
    WRITE_HEX(vtable_try_elevate);
    WRITE_HEX(orig_try_elevate);
    WRITE_HEX(vtable_can_exec);
    WRITE_HEX(orig_can_exec);
    WRITE_HEX(vtable_pc_can_serverexec);
    WRITE_HEX(vtable_pcb_can_serverexec);
    WRITE_HEX(orig_can_serverexec);
    WRITE_HEX(vtable_cm_process_exec);
    WRITE_HEX(orig_cm_process_exec);
    WRITE_HEX(super_cm_process_exec);
    WRITE_HEX(vtable_power_cost);
    WRITE_HEX(vtable_power_cost_fd);
    WRITE_HEX(orig_power_cost);
    WRITE_HEX(vtable_stamina_cost);
    WRITE_HEX(vtable_stamina_cost_fd);
    WRITE_HEX(orig_stamina_cost);
    WRITE_HEX(vtable_melee_stamina);
    WRITE_HEX(orig_melee_stamina);
    WRITE_HEX(vtable_server_stamina);
    WRITE_HEX(orig_server_stamina);
    WRITE_HEX(vtable_attr_post_ge);
    WRITE_HEX(orig_attr_post_ge);
    WRITE_HEX(vtable_attr_pre_change);
    WRITE_HEX(orig_attr_pre_change);
    WRITE_HEX(vtable_attr_pre_base);
    WRITE_HEX(orig_attr_pre_base);
    WRITE_HEX(attr_get_owning_asc);
    WRITE_HEX(asc_set_numeric_base);
    WRITE_HEX(set_player_privs);
    WRITE_HEX(dune_cheat_static_class);
    WRITE_HEX(dune_char_static_class);
    WRITE_HEX(dune_pc_static_class);
    WRITE_HEX(pc_set_cheat_mode);
    WRITE_HEX(asc_get_avatar_actor);
    WRITE_HEX(pc_add_cheats);
    WRITE_HEX(pc_cheat_manager);
    WRITE_HEX(pc_cheat_class);
    WRITE_HEX(pc_fls_id_fstring);
    WRITE_HEX(pc_priv_component);
    WRITE_HEX(pc_cheats_data);
    WRITE_HEX(pc_cheats_num);
    WRITE_HEX(priv_comp_privileges);
    WRITE_HEX(attr_cur_stamina);
    WRITE_HEX(attr_cur_stamina_cur);
    WRITE_HEX(attr_max_stamina_cur);
    WRITE_HEX(attr_cur_power);
    WRITE_HEX(attr_cur_power_cur);
    WRITE_HEX(attr_max_power_cur);
#undef WRITE_HEX
    fclose(fp);
    return 1;
}

/* ============================================================================
 * Stage 3: Live Runtime Auto-Resolver (dlsym + Bytecode Signature Decoders)
 * ============================================================================ */

static int match_utf16le_ascii(uintptr_t str_rva, const char *ascii) {
    size_t len = strlen(ascii);
    if (!is_readable_rva(str_rva, (len + 1) * 2)) return 0;
    const uint16_t *u16 = (const uint16_t *)rva_ptr(str_rva);
    for (size_t i = 0; i <= len; i++) {
        if (u16[i] != (uint16_t)(unsigned char)ascii[i]) return 0;
    }
    return 1;
}

static uintptr_t find_static_class_near(uintptr_t center_rva, uintptr_t span, const char *class_name) {
    if (!center_rva) return 0;
    uintptr_t start = (center_rva > span) ? (center_rva - span) : 0x10000ULL;
    start = (start + 15ULL) & ~15ULL;
    uintptr_t end = center_rva + span;

    for (uintptr_t rva = start; rva + 0x80 <= end; rva += 16) {
        if (!is_exec_rva(rva, 0x80)) continue;
        const uint8_t *c = rva_ptr(rva);
        /* UE5 GetPrivateStaticClass prologue: mov rax, [rip+...]; test rax, rax; je ... */
        if (c[0] == 0x48 && c[1] == 0x8b && c[2] == 0x05 &&
            c[7] == 0x48 && c[8] == 0x85 && c[9] == 0xc0 && c[10] == 0x74) {
            for (size_t k = 12; k + 7 <= 0x78; k++) {
                /* lea [rip+rel32], %rsi (48 8d 35 <rel32>) */
                if (c[k] == 0x48 && c[k + 1] == 0x8d && c[k + 2] == 0x35) {
                    int32_t rel = read_i32_rva(rva + k + 3);
                    uintptr_t target = (uintptr_t)((int64_t)(rva + k + 7) + (int64_t)rel);
                    if (match_utf16le_ascii(target, class_name)) {
                        return rva;
                    }
                }
            }
        }
    }
    return 0;
}

static int auto_resolve_offsets(DuneBuildOffsets *out) {
    memset(out, 0, sizeof(*out));
    snprintf(out->build_name, sizeof(out->build_name), "auto:%.12s", g_build_id);

    /* Defaults for stable UE 5.2 core offsets (overridden below when decoded) */
    out->pc_cheat_manager     = 0x04b0ULL;
    out->pc_cheat_class       = 0x04b8ULL;
    out->pc_fls_id_fstring    = 0x0a28ULL;
    out->priv_comp_privileges = 0x0148ULL;
    out->attr_cur_stamina     = 0x0290ULL;
    out->attr_cur_stamina_cur = 0x029cULL;
    out->attr_max_stamina_cur = 0x02bcULL;
    out->attr_cur_power       = 0x0320ULL;
    out->attr_cur_power_cur   = 0x032cULL;
    out->attr_max_power_cur   = 0x033cULL;

    /* 1. Resolve all 14 VTables directly from .dynsym */
    uintptr_t vt_gs       = resolve_dynsym_rva("_ZTV16ADuneGameSession");
    uintptr_t vt_pc       = resolve_dynsym_rva("_ZTV21ADunePlayerController");
    uintptr_t vt_pcb      = resolve_dynsym_rva("_ZTV25ADunePlayerControllerBase");
    uintptr_t vt_apc      = resolve_dynsym_rva("_ZTV17APlayerController");
    uintptr_t vt_cm       = resolve_dynsym_rva("_ZTV17UDuneCheatManager");
    uintptr_t vt_base_cm  = resolve_dynsym_rva("_ZTV13UCheatManager");
    uintptr_t vt_char     = resolve_dynsym_rva("_ZTV14ADuneCharacter");
    uintptr_t vt_pwr      = resolve_dynsym_rva("_ZTV23UDunePowerCostExecution");
    uintptr_t vt_pwr_fd   = resolve_dynsym_rva("_ZTV35UDunePowerCost_ForceDelay_Execution");
    uintptr_t vt_stm      = resolve_dynsym_rva("_ZTV25UDuneStaminaCostExecution");
    uintptr_t vt_stm_fd   = resolve_dynsym_rva("_ZTV37UDuneStaminaCost_ForceDelay_Execution");
    uintptr_t vt_melee    = resolve_dynsym_rva("_ZTV42UDuneMeleeWeaponAttackStaminaCostExecution");
    uintptr_t vt_srv_stm  = resolve_dynsym_rva("_ZTV38UDuneServerSettingStaminaCostExecution");
    uintptr_t vt_attr     = resolve_dynsym_rva("_ZTV26UDuneCharacterAttributeSet");
    uintptr_t vt_base_atr = resolve_dynsym_rva("_ZTV13UAttributeSet");

    if (!vt_gs || !vt_pc || !vt_pcb || !vt_cm || !vt_base_cm) {
        fprintf(stderr, "[FLS-GM-Gate] Auto-resolve failed: core vtable symbol missing.\n");
        return 0;
    }

    /* 2. ADuneGameSession: Find TryElevatePlayerPermissions (+0x9b0), RemovePlayerPrivileges (+0x9b8),
     *    GetPlayerPrivileges (+0x9c0 -> decodes pc_priv_component & priv_comp_privileges),
     *    CanPlayerExecuteCommand (+0x9c8), and SetPlayerPrivileges (from RemovePlayerPrivileges call!) */
    static const uint8_t kStubRet4[8] = { 0x55, 0x48, 0x89, 0xe5, 0xb0, 0x04, 0x5d, 0xc3 };
    static const uint8_t kRemovePriv[11] = { 0x55, 0x48, 0x89, 0xe5, 0x48, 0x8b, 0x07, 0x31, 0xd2, 0xff, 0x90 };

    for (uintptr_t off = 0x800; off <= 0xb80; off += 8) {
        uintptr_t fn_elev = read_vtable_fn_rva(vt_gs, off);
        uintptr_t fn_rem  = read_vtable_fn_rva(vt_gs, off + 8);
        uintptr_t fn_get  = read_vtable_fn_rva(vt_gs, off + 16);
        uintptr_t fn_can  = read_vtable_fn_rva(vt_gs, off + 24);
        if (!fn_elev || !fn_rem || !fn_get || !fn_can) continue;
        if (!is_exec_rva(fn_elev, 8) || !is_exec_rva(fn_rem, 16) || !is_exec_rva(fn_get, 24)) continue;

        if (memcmp(rva_ptr(fn_elev), kStubRet4, 8) == 0 &&
            memcmp(rva_ptr(fn_rem), kRemovePriv, 11) == 0) {
            const uint8_t *g = rva_ptr(fn_get);
            /* mov rax, [rsi + disp32] (48 8b 86 <off32>) ; test rax, rax (48 85 c0) ; je (74 ..) ; movzx eax, byte ptr [rax + disp32] (0f b6 80 <off32>) */
            if (g[0] == 0x48 && g[1] == 0x8b && g[2] == 0x86 &&
                g[7] == 0x48 && g[8] == 0x85 && g[9] == 0xc0 && g[10] == 0x74 &&
                g[12] == 0x0f && g[13] == 0xb6 && g[14] == 0x80) {
                uint32_t set_priv_voff = read_u32_rva(fn_rem + 11);
                uintptr_t fn_set_priv = read_vtable_fn_rva(vt_gs, set_priv_voff);
                if (fn_set_priv) {
                    out->vtable_try_elevate   = vt_gs + 0x10ULL + off;
                    out->orig_try_elevate     = fn_elev;
                    out->vtable_can_exec      = vt_gs + 0x10ULL + off + 24;
                    out->orig_can_exec        = fn_can;
                    out->set_player_privs     = fn_set_priv;
                    out->pc_priv_component    = read_u32_rva(fn_get + 3);
                    out->priv_comp_privileges = read_u32_rva(fn_get + 15);
                    break;
                }
            }
        }
    }

    if (!out->vtable_try_elevate || !out->set_player_privs) {
        fprintf(stderr, "[FLS-GM-Gate] Auto-resolve failed: ADuneGameSession privilege slots not matched.\n");
        return 0;
    }

    /* 3. ADuneGameSession::PostLogin -> decode pc_fls_id_fstring (4d 8b b7 <off32> 4d 63 a7 <off32+8>) */
    for (uintptr_t off = 0x800; off <= 0x9a0; off += 8) {
        uintptr_t fn = read_vtable_fn_rva(vt_gs, off);
        if (!fn || !is_exec_rva(fn, 0x140)) continue;
        const uint8_t *c = rva_ptr(fn);
        int found = 0;
        for (size_t i = 0; i + 14 <= 0x140; i++) {
            if (c[i] == 0x4d && c[i + 1] == 0x8b && c[i + 2] == 0xb7 &&
                c[i + 7] == 0x4d && c[i + 8] == 0x63 && c[i + 9] == 0xa7) {
                uint32_t o1 = read_u32_rva(fn + i + 3);
                uint32_t o2 = read_u32_rva(fn + i + 10);
                if (o2 == o1 + 8 && o1 >= 0x400 && o1 < 0x2000) {
                    out->pc_fls_id_fstring = o1;
                    found = 1;
                    break;
                }
            }
        }
        if (found) break;
    }

    /* 4. ADunePlayerController(Base)::CanServerExec (scan +0xc80..+0xec0 for matching prologue) */
    static const uint8_t kCanSePrologue[16] = {
        0x55, 0x48, 0x89, 0xe5, 0x53, 0x48, 0x83, 0xec,
        0x28, 0x48, 0x89, 0xfb, 0xc5, 0xf8, 0x57, 0xc0
    };
    for (uintptr_t off = 0xc80; off <= 0xec0; off += 8) {
        uintptr_t f_pc  = read_vtable_fn_rva(vt_pc, off);
        uintptr_t f_pcb = read_vtable_fn_rva(vt_pcb, off);
        if (f_pc && f_pc == f_pcb && is_exec_rva(f_pc, 16) &&
            memcmp(rva_ptr(f_pc), kCanSePrologue, 16) == 0) {
            out->vtable_pc_can_serverexec  = vt_pc  + 0x10ULL + off;
            out->vtable_pcb_can_serverexec = vt_pcb + 0x10ULL + off;
            out->orig_can_serverexec       = f_pc;
            break;
        }
    }
    /* Fallback: check canonical +0xda8 if prologue changed slightly */
    if (!out->orig_can_serverexec) {
        uintptr_t f_pc  = read_vtable_fn_rva(vt_pc, 0xda8);
        uintptr_t f_pcb = read_vtable_fn_rva(vt_pcb, 0xda8);
        uintptr_t f_apc = vt_apc ? read_vtable_fn_rva(vt_apc, 0xda8) : 0;
        if (f_pc && f_pc == f_pcb && f_pc != f_apc) {
            out->vtable_pc_can_serverexec  = vt_pc  + 0x10ULL + 0xda8;
            out->vtable_pcb_can_serverexec = vt_pcb + 0x10ULL + 0xda8;
            out->orig_can_serverexec       = f_pc;
        }
    }

    /* 5. UDuneCheatManager::ProcessConsoleExec & UCheatManager::ProcessConsoleExec (+0x2c8) */
    {
        uintptr_t f_cm = read_vtable_fn_rva(vt_cm, 0x2c8);
        uintptr_t f_su = read_vtable_fn_rva(vt_base_cm, 0x2c8);
        if (f_cm && f_su && f_cm != f_su) {
            out->vtable_cm_process_exec = vt_cm + 0x10ULL + 0x2c8;
            out->orig_cm_process_exec   = f_cm;
            out->super_cm_process_exec  = f_su;
        }
    }

    /* 6. Power & Stamina Cost Execution vtables (dynamically locate CalculateCost slot where all 4 families are distinct) */
    if (vt_pwr && vt_pwr_fd && vt_stm && vt_stm_fd && vt_melee && vt_srv_stm) {
        for (uintptr_t off = 0x280; off <= 0x420; off += 8) {
            uintptr_t fp1 = read_vtable_fn_rva(vt_pwr, off);
            uintptr_t fp2 = read_vtable_fn_rva(vt_pwr_fd, off);
            uintptr_t fs1 = read_vtable_fn_rva(vt_stm, off);
            uintptr_t fs2 = read_vtable_fn_rva(vt_stm_fd, off);
            uintptr_t fm  = read_vtable_fn_rva(vt_melee, off);
            uintptr_t fv  = read_vtable_fn_rva(vt_srv_stm, off);
            if (fp1 && fp1 == fp2 && fs1 && fs1 == fs2 && fm && fv &&
                fp1 != fs1 && fm != fp1 && fm != fs1 && fv != fp1 && fv != fs1 && fm != fv) {
                out->vtable_power_cost      = vt_pwr     + 0x10ULL + off;
                out->vtable_power_cost_fd   = vt_pwr_fd  + 0x10ULL + off;
                out->orig_power_cost        = fp1;
                out->vtable_stamina_cost    = vt_stm     + 0x10ULL + off;
                out->vtable_stamina_cost_fd = vt_stm_fd  + 0x10ULL + off;
                out->orig_stamina_cost      = fs1;
                out->vtable_melee_stamina   = vt_melee   + 0x10ULL + off;
                out->orig_melee_stamina     = fm;
                out->vtable_server_stamina  = vt_srv_stm + 0x10ULL + off;
                out->orig_server_stamina    = fv;
                break;
            }
        }
    }

    /* 7. UDuneCharacterAttributeSet: PostGE, PreChange, PreBase + decode Power/Stamina offsets,
     *    UAttributeSet::GetOwningAbilitySystemComponent & UAbilitySystemComponent::SetNumericAttributeBase */
    static const uint8_t kEmptyStub[6] = { 0x55, 0x48, 0x89, 0xe5, 0x5d, 0xc3 };
    if (vt_attr && vt_base_atr) {
        for (uintptr_t off = 0x280; off <= 0x420; off += 8) {
            uintptr_t b0 = read_vtable_fn_rva(vt_base_atr, off);
            uintptr_t b1 = read_vtable_fn_rva(vt_base_atr, off + 8);
            uintptr_t b3 = read_vtable_fn_rva(vt_base_atr, off + 24);
            uintptr_t d0 = read_vtable_fn_rva(vt_attr, off);
            uintptr_t d1 = read_vtable_fn_rva(vt_attr, off + 8);
            uintptr_t d3 = read_vtable_fn_rva(vt_attr, off + 24);
            if (!b0 || !b1 || !b3 || !d0 || !d1 || !d3) continue;
            if (memcmp(rva_ptr(b0), kEmptyStub, 6) == 0 &&
                memcmp(rva_ptr(b1), kEmptyStub, 6) == 0 &&
                memcmp(rva_ptr(b3), kEmptyStub, 6) == 0 &&
                d0 != b0 && d1 != b1 && d3 == b3) {
                out->vtable_attr_post_ge    = vt_attr + 0x10ULL + off;
                out->orig_attr_post_ge      = d0;
                out->vtable_attr_pre_change = vt_attr + 0x10ULL + off + 8;
                out->orig_attr_pre_change   = d1;
                out->vtable_attr_pre_base   = vt_attr + 0x10ULL + off + 24;
                out->orig_attr_pre_base     = d3;
                break;
            }
        }
    }

    if (out->orig_attr_post_ge && is_exec_rva(out->orig_attr_post_ge, 0x340)) {
        uintptr_t pge = out->orig_attr_post_ge;
        const uint8_t *c = rva_ptr(pge);
        uint32_t lea_offs[8];
        int lea_cnt = 0;
        for (size_t i = 0; i + 12 <= 0x340; i++) {
            /* lea disp32(%rbx), %rdi ; call ... (48 8d bb <disp32> e8) */
            if (c[i] == 0x48 && c[i + 1] == 0x8d && c[i + 2] == 0xbb && c[i + 7] == 0xe8) {
                uint32_t d = read_u32_rva(pge + i + 3);
                if (d >= 0x100 && d < 0x1000 && lea_cnt < 8) {
                    lea_offs[lea_cnt++] = d;
                }
            }
            /* mov %rbx, %rdi ; call GetOwningASC ; test %rax, %rax (48 89 df e8 <rel32> 48 85 c0) */
            if (!out->attr_get_owning_asc &&
                c[i] == 0x48 && c[i + 1] == 0x89 && c[i + 2] == 0xdf && c[i + 3] == 0xe8 &&
                c[i + 8] == 0x48 && c[i + 9] == 0x85 && c[i + 10] == 0xc0) {
                int32_t rel = read_i32_rva(pge + i + 4);
                uintptr_t fn = (uintptr_t)((int64_t)(pge + i + 8) + (int64_t)rel);
                /* Verify GetOwningASC body: mov 0x20(%rdi), %rdi; mov $1, %esi; call ... */
                if (is_exec_rva(fn, 16)) {
                    const uint8_t *fc = rva_ptr(fn);
                    if (fc[4] == 0x48 && fc[5] == 0x8b && fc[6] == 0x7f && fc[7] == 0x20 &&
                        fc[8] == 0xbe && fc[9] == 0x01 && fc[13] == 0xe8) {
                        out->attr_get_owning_asc = fn;
                    }
                }
            }
            /* mov %rax, %rdi ; mov %r14, %rsi ; call SetNumericAttributeBase (48 89 c7 4c 89 f6 e8) */
            if (!out->asc_set_numeric_base &&
                c[i] == 0x48 && c[i + 1] == 0x89 && c[i + 2] == 0xc7 &&
                c[i + 3] == 0x4c && c[i + 4] == 0x89 && c[i + 5] == 0xf6 && c[i + 6] == 0xe8) {
                int32_t rel = read_i32_rva(pge + i + 7);
                uintptr_t fn = (uintptr_t)((int64_t)(pge + i + 11) + (int64_t)rel);
                if (is_exec_rva(fn, 16)) {
                    out->asc_set_numeric_base = fn;
                }
            }
        }
        /* PostGE checks CurrentPower(0), MaxPower(1), CurrentStamina(2), MinStamina(3), MaxStamina(4) */
        if (lea_cnt >= 5) {
            out->attr_cur_power       = lea_offs[0];
            out->attr_cur_power_cur   = lea_offs[0] + 0x0cULL;
            out->attr_max_power_cur   = lea_offs[1] + 0x0cULL;
            out->attr_cur_stamina     = lea_offs[2];
            out->attr_cur_stamina_cur = lea_offs[2] + 0x0cULL;
            out->attr_max_stamina_cur = lea_offs[4] + 0x0cULL;
        }
    }

    /* 8. UAbilitySystemComponent::GetAvatarActor (scan 256 KB before GetOwningASC) */
    if (out->attr_get_owning_asc > 0x30000ULL) {
        uintptr_t start = out->attr_get_owning_asc - 0x30000ULL;
        uintptr_t end   = out->attr_get_owning_asc;
        uintptr_t best  = 0;
        for (uintptr_t rva = start; rva + 22 <= end; rva++) {
            if (!is_exec_rva(rva, 22)) { rva = (rva + 4096) & ~4095ULL; continue; }
            const uint8_t *c = rva_ptr(rva);
            /* push rbp; mov rbp, rsp; mov [rdi + disp32], rdi; add rdi, 0x10; call ...; pop rbp; ret */
            if (c[0] == 0x55 && c[1] == 0x48 && c[2] == 0x89 && c[3] == 0xe5 &&
                c[4] == 0x48 && c[5] == 0x8b && c[6] == 0xbf &&
                c[9] == 0x00 && c[10] == 0x00 &&
                c[11] == 0x48 && c[12] == 0x83 && c[13] == 0xc7 && c[14] == 0x10 &&
                c[15] == 0xe8 && c[20] == 0x5d && c[21] == 0xc3) {
                uint32_t disp = read_u32_rva(rva + 7);
                if (disp >= 0x400 && disp < 0x800) {
                    best = rva; /* last hit in pair is GetAvatarActor() */
                }
            }
        }
        out->asc_get_avatar_actor = best;
    }

    /* 9. ADunePlayerController::SetCheatMode + m_PlayerCheats offset (scan 192 KB before CanServerExec) */
    if (out->orig_can_serverexec > 0x30000ULL) {
        uintptr_t start = out->orig_can_serverexec - 0x30000ULL;
        uintptr_t end   = out->orig_can_serverexec;
        for (uintptr_t rva = start; rva + 140 <= end; rva++) {
            if (!is_exec_rva(rva, 140)) { rva = (rva + 4096) & ~4095ULL; continue; }
            const uint8_t *c = rva_ptr(rva);
            /* mov $0x7f, %esi ; call HasPrivilege */
            if (c[0] == 0xbe && c[1] == 0x7f && c[2] == 0x00 && c[3] == 0x00 && c[4] == 0x00 && c[5] == 0xe8) {
                for (size_t k = 10; k + 10 <= 128; k++) {
                    /* lea disp32(%r14), %r11 ; test %bl, %bl ; je */
                    if (c[k] == 0x4d && c[k + 1] == 0x8d && c[k + 2] == 0x9e &&
                        c[k + 7] == 0x84 && c[k + 8] == 0xdb && c[k + 9] == 0x74) {
                        uint32_t cheats_off = read_u32_rva(rva + k + 3);
                        /* Walk back up to 0x40 bytes to function entry (cc 55 48 89 e5) */
                        for (size_t b = 1; b <= 0x40 && rva > b; b++) {
                            const uint8_t *p = rva_ptr(rva - b);
                            if (p[-1] == 0xcc && p[0] == 0x55 && p[1] == 0x48 && p[2] == 0x89 && p[3] == 0xe5) {
                                out->pc_set_cheat_mode = rva - b;
                                out->pc_cheats_data    = cheats_off;
                                out->pc_cheats_num     = cheats_off + 8ULL;
                                break;
                            }
                        }
                        if (out->pc_set_cheat_mode) break;
                    }
                }
                if (out->pc_set_cheat_mode) break;
            }
        }
    }

    /* 10. APlayerController::AddCheats + pc_cheat_manager / pc_cheat_class via _ZTV17APlayerController */
    if (vt_apc) {
        uintptr_t destroy_cm = 0;
        for (uintptr_t off = 0x980; off <= 0xb80; off += 8) {
            uintptr_t fn = read_vtable_fn_rva(vt_apc, off);
            if (!fn || !is_exec_rva(fn, 32)) continue;
            const uint8_t *c = rva_ptr(fn);
            /* mov disp32(%rdi), %rdi ; test %rdi, %rdi ; je +0x0e ; push rbp ; mov rbp, rsp ; mov (%rdi), %rax ; call *...(%rax) */
            if (c[0] == 0x48 && c[1] == 0x8b && c[2] == 0xbf &&
                c[7] == 0x48 && c[8] == 0x85 && c[9] == 0xff && c[10] == 0x74 &&
                c[12] == 0x55 && c[13] == 0x48 && c[14] == 0x89 && c[15] == 0xe5 &&
                c[16] == 0x48 && c[17] == 0x8b && c[18] == 0x07 && c[19] == 0xff && c[20] == 0x90) {
                uint32_t disp = read_u32_rva(fn + 3);
                if (disp >= 0x400 && disp <= 0x600) {
                    out->pc_cheat_manager = disp;
                    out->pc_cheat_class   = out->pc_cheat_manager + 8ULL;
                    destroy_cm = fn;
                    break;
                }
            }
        }
        if (destroy_cm > 0x4000ULL) {
            uint32_t cm_off  = (uint32_t)out->pc_cheat_manager;
            uint32_t cls_off = (uint32_t)out->pc_cheat_class;
            uintptr_t start  = destroy_cm - 0x4000ULL;
            uintptr_t end    = destroy_cm + 0x1000ULL;
            for (uintptr_t rva = start; rva + 64 <= end; rva++) {
                if (!is_exec_rva(rva, 64)) continue;
                const uint8_t *c = rva_ptr(rva);
                /* cmpq $0, cm_off(%rbx) (48 83 bb <cm_off32> 00) */
                if (c[0] == 0x48 && c[1] == 0x83 && c[2] == 0xbb &&
                    read_u32_rva(rva + 3) == cm_off && c[7] == 0x00) {
                    /* Look for mov cls_off(%rbx), %r15 (4c 8b bb <cls_off32>) within 48 bytes */
                    int has_cls = 0;
                    for (size_t k = 8; k + 7 <= 48; k++) {
                        if (c[k] == 0x4c && c[k + 1] == 0x8b && c[k + 2] == 0xbb &&
                            read_u32_rva(rva + k + 3) == cls_off) {
                            has_cls = 1;
                            break;
                        }
                    }
                    if (has_cls) {
                        for (size_t b = 1; b <= 0x40 && rva > b; b++) {
                            const uint8_t *p = rva_ptr(rva - b);
                            if (p[-1] == 0xcc && p[0] == 0x55 && p[1] == 0x48 && p[2] == 0x89 && p[3] == 0xe5) {
                                out->pc_add_cheats = rva - b;
                                break;
                            }
                        }
                        if (out->pc_add_cheats) break;
                    }
                }
            }
        }
    }

    /* 11. GetPrivateStaticClass for DuneCheatManager, DunePlayerController, DuneCharacter */
    out->dune_cheat_static_class = find_static_class_near(out->orig_cm_process_exec, 0x30000ULL, "DuneCheatManager");
    out->dune_pc_static_class    = find_static_class_near(out->orig_can_serverexec,  0x40000ULL, "DunePlayerController");
    if (vt_char) {
        uintptr_t char_anchor = read_vtable_fn_rva(vt_char, 0x0);
        if (char_anchor) {
            out->dune_char_static_class = find_static_class_near(char_anchor, 0x80000ULL, "DuneCharacter");
        }
    }

    return validate_build_offsets(out);
}

/* ============================================================================
 * Hook Infrastructure & Runtime Hooks
 * ============================================================================ */

static int patch_vtable_slot(uintptr_t slot_off, uintptr_t expected_off, void *hook_fn, uintptr_t *out_orig) {
    if (!slot_off || !expected_off || !is_readable_rva(slot_off, 8)) return 0;

    uintptr_t slot_addr = g_base + slot_off;
    uintptr_t expected  = g_base + expected_off;
    uintptr_t current   = *(volatile uintptr_t *)slot_addr;

    if (current != expected) {
        fprintf(stderr,
                "[FLS-GM-Gate] Build mismatch at slot 0x%lx: got 0x%lx, expected 0x%lx. Skipped.\n",
                (unsigned long)slot_off, (unsigned long)current, (unsigned long)expected);
        return 0;
    }

    long page_size = sysconf(_SC_PAGESIZE);
    uintptr_t page_start = slot_addr & ~(uintptr_t)(page_size - 1);
    if (mprotect((void *)page_start, (size_t)page_size, PROT_READ | PROT_WRITE) != 0) {
        perror("[FLS-GM-Gate] mprotect(RW) failed");
        return 0;
    }

    if (out_orig) *out_orig = current;
    *(volatile uintptr_t *)slot_addr = (uintptr_t)hook_fn;
    mprotect((void *)page_start, (size_t)page_size, PROT_READ);
    return 1;
}

/* ----------------------------------------------------------------------------
 * Whitelist: parsed once and re-read only when the file changes (inode, size or
 * mtime), so it can be checked on every GM command without file I/O. A missing
 * or unreadable file means "nobody is authorized" (fail closed).
 * ------------------------------------------------------------------------- */
#define WL_MAX_IDS 256
static char g_wl_ids[WL_MAX_IDS][17];
static int g_wl_count = 0;
static struct stat g_wl_stat;
static int g_wl_loaded = 0;

static int same_file_state(const struct stat *a, const struct stat *b) {
    return a->st_ino == b->st_ino && a->st_size == b->st_size &&
           a->st_mtim.tv_sec == b->st_mtim.tv_sec && a->st_mtim.tv_nsec == b->st_mtim.tv_nsec;
}

static void reload_whitelist_if_changed(void) {
    const char *path = getenv("DUNE_FLS_WHITELIST");
    if (!path || !path[0]) path = DEFAULT_WHITELIST_PATH;

    struct stat st;
    if (stat(path, &st) != 0) {
        if (g_wl_loaded) fprintf(stderr, "[FLS-GM-Gate] Whitelist file not readable: %s (nobody is authorized)\n", path);
        g_wl_count = 0;
        g_wl_loaded = 0;
        return;
    }
    if (g_wl_loaded && same_file_state(&st, &g_wl_stat)) return;

    FILE *fp = fopen(path, "r");
    g_wl_count = 0;
    g_wl_loaded = 0;
    if (!fp) {
        fprintf(stderr, "[FLS-GM-Gate] Whitelist file not readable: %s (nobody is authorized)\n", path);
        return;
    }
    char line[128];
    while (fgets(line, sizeof(line), fp)) {
        if (g_wl_count == WL_MAX_IDS) {
            fprintf(stderr, "[FLS-GM-Gate] WARNING: whitelist has more than %d ids; the rest are ignored\n", WL_MAX_IDS);
            break;
        }
        char *p = line;
        while (*p && isspace((unsigned char)*p)) p++;
        char *end = p + strlen(p);
        while (end > p && isspace((unsigned char)end[-1])) *--end = '\0';
        if (end - p != 16) continue;               /* comments, blanks, junk */
        int hex = 1;
        for (int i = 0; i < 16; i++) if (!isxdigit((unsigned char)p[i])) { hex = 0; break; }
        if (!hex) continue;
        for (int i = 0; i < 16; i++) g_wl_ids[g_wl_count][i] = (char)toupper((unsigned char)p[i]);
        g_wl_ids[g_wl_count][16] = '\0';
        g_wl_count++;
    }
    fclose(fp);
    g_wl_stat = st;
    g_wl_loaded = 1;
    fprintf(stderr, "[FLS-GM-Gate] Whitelist loaded: %d FLS id(s)\n", g_wl_count);
}

static int is_fls_whitelisted(const char *fls_id) {
    reload_whitelist_if_changed();
    for (int i = 0; i < g_wl_count; i++) {
        if (strcasecmp(g_wl_ids[i], fls_id) == 0) return 1;
    }
    return 0;
}

/* Copies the PlayerController's server-side FLS id into out[65] as ASCII.
 * Returns 0 when the id is missing or malformed. */
static int pc_fls_ascii(void *PlayerController, char out[65]) {
    if (!PlayerController || !g_build) return 0;
    const FString *fls = (const FString *)((const uint8_t *)PlayerController + g_build->pc_fls_id_fstring);
    if (!fls->Data || fls->ArrayNum < 2 || fls->ArrayNum > 64) return 0;
    int len = fls->ArrayNum - 1;
    for (int i = 0; i < len; i++) {
        uint16_t ch = fls->Data[i];
        out[i] = (ch >= 0x20 && ch <= 0x7e && ch != '"' && ch != '\\') ? (char)ch : '?';
    }
    out[len] = '\0';
    return 1;
}

/* The controller's FLS id, or "?" when it cannot be read. */
static const char *pc_fls_or_unknown(void *PlayerController, char out[65]) {
    return pc_fls_ascii(PlayerController, out) ? out : "?";
}

/* ----------------------------------------------------------------------------
 * GM activity file: one JSON object per line in the map's Saved/Logs folder.
 * Saved is mounted from runtime/game/<map>/Saved and survives container
 * recreation; the game process runs as an unprivileged user and owns only the
 * Logs folder in it (Saved itself may belong to root). The console's GM activity log reads it (console/api/src/
 * gmActivity.js). Rotated at 2 MB, keeping .1 and .2.
 * ------------------------------------------------------------------------- */
#ifndef ACTIVITY_PATH
#define ACTIVITY_PATH       "/home/dune/server/DuneSandbox/Saved/Logs/fls-gm-activity.jsonl"
#endif
#define ACTIVITY_ROTATE_AT  (2L * 1024 * 1024)

/* Appends {"at":"<ISO time>",<fields>} as one line; fields is a printf format
 * producing the rest of the JSON object (without braces). */
static void activity_write(const char *fields_fmt, ...) {
    struct stat st;
    if (stat(ACTIVITY_PATH, &st) == 0 && st.st_size > ACTIVITY_ROTATE_AT) {
        rename(ACTIVITY_PATH ".1", ACTIVITY_PATH ".2");
        rename(ACTIVITY_PATH, ACTIVITY_PATH ".1");
    }
    FILE *fp = fopen(ACTIVITY_PATH, "a");
    if (!fp) return;
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    struct tm tm;
    gmtime_r(&ts.tv_sec, &tm);
    char stamp[40];
    strftime(stamp, sizeof(stamp), "%Y-%m-%dT%H:%M:%S", &tm);
    fprintf(fp, "{\"at\":\"%s.%03ldZ\",", stamp, ts.tv_nsec / 1000000L);
    va_list ap;
    va_start(ap, fields_fmt);
    vfprintf(fp, fields_fmt, ap);
    va_end(ap);
    fputs("}\n", fp);
    fclose(fp);
}

/* Copies an FString into out as printable ASCII safe inside a JSON string
 * (quotes and backslashes become '?'). */
static void fstring_json_safe(const FString *str, char *out, size_t cap) {
    size_t n = 0;
    if (str && str->Data && str->ArrayNum > 1) {
        for (int32_t i = 0; i < str->ArrayNum - 1 && n < cap - 1; i++) {
            uint16_t ch = str->Data[i];
            out[n++] = (ch >= 0x20 && ch <= 0x7e && ch != '"' && ch != '\\') ? (char)ch : '?';
        }
    }
    out[n] = '\0';
}

static uint8_t *pc_privilege_byte(void *PlayerController) {
    if (!PlayerController || !g_build) return NULL;
    void *priv_comp = *(void * const *)((const uint8_t *)PlayerController + g_build->pc_priv_component);
    return priv_comp ? (uint8_t *)priv_comp + g_build->priv_comp_privileges : NULL;
}

/* True when the controller holds GM privileges AND its FLS id is still on the
 * whitelist. A controller that holds privileges without being whitelisted
 * (removed from the list after elevating, or elevated by any other path) is
 * demoted on the spot, so revoking takes effect with its next command. */
static int pc_is_authorized_admin(void *PlayerController) {
    uint8_t *priv = pc_privilege_byte(PlayerController);
    if (!priv || *priv == DUNE_PRIV_USER) return 0;

    char fls[65];
    if (pc_fls_ascii(PlayerController, fls) && is_fls_whitelisted(fls)) {
        return *priv == DUNE_PRIV_ADMIN;
    }
    const char *who = pc_fls_or_unknown(PlayerController, fls);
    fprintf(stderr, "[FLS-GM-Gate] REVOKED privileges (0x%02x) for FLS=%s: not on the whitelist\n", (unsigned)*priv, who);
    activity_write("\"type\":\"revoked\",\"fls\":\"%s\"", who);
    /* Only the server-side byte is reset: the game session is not at hand here,
     * and every GM check reads this byte. */
    *priv = DUNE_PRIV_USER;
    if (g_set_cheat_mode) {
        g_set_cheat_mode(PlayerController, ECHEAT_DISABLE_STAMINA, 0);
        g_set_cheat_mode(PlayerController, ECHEAT_DISABLE_POWER, 0);
        g_set_cheat_mode(PlayerController, ECHEAT_INFINITE_AMMO, 0);
        g_set_cheat_mode(PlayerController, ECHEAT_INFINITE_AMMO_RELOAD, 0);
    }
    return 0;
}

static uint8_t get_grant_privilege_level(void) {
    const char *lvl = getenv("DUNE_FLS_PRIVILEGE_LEVEL");
    if (lvl) {
        if (strcasecmp(lvl, "GM") == 0) return DUNE_PRIV_GM;
        if (strcasecmp(lvl, "PowerTester") == 0) return DUNE_PRIV_POWERTESTER;
    }
    return DUNE_PRIV_ADMIN;
}

/* This check only receives the privilege level, not the player, so it cannot
 * consult the whitelist. Revocation is enforced by the hooks above, which do
 * see the player (ServerExec and the cheat manager). */
static uint8_t Hook_CanPlayerExecuteCommand(void *GameSession, uint8_t Privileges, const FString *Command) {
    if (Privileges == DUNE_PRIV_ADMIN) {
        return 1;
    }
    if (g_orig_can_exec) {
        return g_orig_can_exec(GameSession, Privileges, Command);
    }
    return 0;
}

static void log_server_exec(void *PlayerController, const FString *Command, uint8_t allowed);

static uint8_t Hook_CanServerExec(void *PlayerController, const FString *Command) {
    uint8_t allowed = pc_is_authorized_admin(PlayerController) ? 1
                    : (g_orig_can_server_exec ? g_orig_can_server_exec(PlayerController, Command) : 0);
    log_server_exec(PlayerController, Command, allowed);
    return allowed;
}

static int uobj_is_a(const void *obj, const void *target_cls) {
    if (!obj || !target_cls) return 0;
    const uint8_t *obj_cls = *(const uint8_t * const *)((const uint8_t *)obj + OFF_UOBJ_CLASS_PRIVATE);
    if (!obj_cls) return 0;
    int32_t target_idx = *(const int32_t *)((const uint8_t *)target_cls + 0x38ULL);
    int32_t obj_idx = *(const int32_t *)(obj_cls + 0x38ULL);
    if (target_idx < 0 || target_idx > obj_idx) return 0;
    const void * const *chain_arr = *(const void * const * const *)(obj_cls + 0x30ULL);
    if (!chain_arr) return 0;
    const void *target_chain = (const uint8_t *)target_cls + 0x30ULL;
    return chain_arr[target_idx] == target_chain;
}

static int actor_has_player_cheat(void *actor, uint8_t cheat_mode) {
    if (!actor || !g_build || !g_build->pc_cheats_data || !g_get_dune_char_class || !g_get_dune_pc_class) return 0;
    if ((*(const uint8_t *)((const uint8_t *)actor + 0x0bULL) & 0x60U) != 0) return 0;
    if (!uobj_is_a(actor, g_get_dune_char_class())) return 0;
    void *controller = *(void * const *)((const uint8_t *)actor + OFF_PAWN_CONTROLLER);
    if (!controller) return 0;
    if ((*(const uint8_t *)((const uint8_t *)controller + 0x0bULL) & 0x60U) != 0) return 0;
    if (!uobj_is_a(controller, g_get_dune_pc_class())) return 0;

    const uint8_t *arr = *(const uint8_t * const *)((const uint8_t *)controller + g_build->pc_cheats_data);
    int32_t num = *(const int32_t *)((const uint8_t *)controller + g_build->pc_cheats_num);
    if (arr && num > 0 && num <= 64) {
        for (int32_t i = 0; i < num; i++) {
            if (arr[i] == cheat_mode) return 1;
        }
    }
    return 0;
}

/* Writes the controller's enabled cheat modes as "3,5" into out; "" when none
 * or when the object is not a Dune player controller. */
static void pc_cheat_list(void *PlayerController, char *out, size_t cap) {
    out[0] = '\0';
    if (!PlayerController || !g_build || !g_build->pc_cheats_data || !g_get_dune_pc_class) return;
    if (!uobj_is_a(PlayerController, g_get_dune_pc_class())) return;
    const uint8_t *arr = *(const uint8_t * const *)((const uint8_t *)PlayerController + g_build->pc_cheats_data);
    int32_t num = *(const int32_t *)((const uint8_t *)PlayerController + g_build->pc_cheats_num);
    if (!arr || num <= 0 || num > 64) return;
    size_t used = 0;
    for (int32_t i = 0; i < num && used + 5 < cap; i++) {
        used += (size_t)snprintf(out + used, cap - used, "%s%u", used ? "," : "", (unsigned)arr[i]);
    }
}

/* Log budget per 10 s window: per player, so one player spamming commands
 * cannot push other players' lines out of the activity log, plus an overall
 * cap so the map's log cannot be flooded by many players at once. */
#define EXEC_LOG_WINDOW_S     10
#define EXEC_LOG_PER_PLAYER   20
#define EXEC_LOG_TOTAL        200
#define EXEC_LOG_SLOTS        64
/* Refused commands from players who are not on the whitelist get a much
 * smaller budget, so ordinary accounts cannot rotate GM history away. */
#define EXEC_LOG_PER_STRANGER 2
#define EXEC_LOG_STRANGERS    20

static struct { char fls[17]; int lines, dropped; } g_exec_slots[EXEC_LOG_SLOTS];
static int g_exec_slot_count = 0, g_exec_total = 0, g_exec_total_dropped = 0, g_exec_strangers = 0;
static time_t g_exec_window = 0;

static void flush_exec_window(time_t now) {
    for (int i = 0; i < g_exec_slot_count; i++) {
        if (g_exec_slots[i].dropped) {
            fprintf(stderr, "[FLS-GM-Gate] EXEC-SUPPRESSED FLS=%s count=%d\n", g_exec_slots[i].fls, g_exec_slots[i].dropped);
            activity_write("\"type\":\"suppressed\",\"fls\":\"%s\",\"count\":%d", g_exec_slots[i].fls, g_exec_slots[i].dropped);
        }
    }
    if (g_exec_total_dropped) {
        fprintf(stderr, "[FLS-GM-Gate] EXEC-SUPPRESSED FLS=? count=%d\n", g_exec_total_dropped);
        activity_write("\"type\":\"suppressed\",\"fls\":null,\"count\":%d", g_exec_total_dropped);
    }
    g_exec_slot_count = 0;
    g_exec_total = 0;
    g_exec_total_dropped = 0;
    g_exec_strangers = 0;
    g_exec_window = now;
}

/* Returns 1 when this player's line may be logged now. stranger: a refused
 * command from a player who is not on the whitelist. */
static int exec_log_budget(const char *fls, int stranger) {
    time_t now = time(NULL);
    if (now - g_exec_window >= EXEC_LOG_WINDOW_S) flush_exec_window(now);
    int slot = -1;
    for (int i = 0; i < g_exec_slot_count; i++) {
        if (strncmp(g_exec_slots[i].fls, fls, 16) == 0) { slot = i; break; }
    }
    if (slot < 0 && g_exec_slot_count < EXEC_LOG_SLOTS) {
        slot = g_exec_slot_count++;
        snprintf(g_exec_slots[slot].fls, sizeof(g_exec_slots[slot].fls), "%.16s", fls);
        g_exec_slots[slot].lines = 0;
        g_exec_slots[slot].dropped = 0;
    }
    if (g_exec_total >= EXEC_LOG_TOTAL || slot < 0) { g_exec_total_dropped++; return 0; }
    if (stranger && g_exec_strangers >= EXEC_LOG_STRANGERS) { g_exec_slots[slot].dropped++; return 0; }
    if (g_exec_slots[slot].lines >= (stranger ? EXEC_LOG_PER_STRANGER : EXEC_LOG_PER_PLAYER)) { g_exec_slots[slot].dropped++; return 0; }
    g_exec_slots[slot].lines++;
    g_exec_total++;
    if (stranger) g_exec_strangers++;
    return 1;
}

/* One activity line per command that reaches the server through
 * ServerExecRPC. The game runs CanServerExec twice for one command (two calls
 * about 20 microseconds apart), so a repeat of the same controller, command
 * and decision within 50 ms is one command. priv and cheats are read after the
 * decision (a revoked player already shows 0x00). */
static void log_server_exec(void *PlayerController, const FString *Command, uint8_t allowed) {
    static void *last_pc = NULL;
    static uint8_t last_allowed = 2;
    static char last_cmd[161];
    static struct timespec last_at;

    char cmd[161];
    fstring_json_safe(Command, cmd, sizeof(cmd));
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    long since_ms = (now.tv_sec - last_at.tv_sec) * 1000L + (now.tv_nsec - last_at.tv_nsec) / 1000000L;
    if (PlayerController == last_pc && allowed == last_allowed && since_ms < 50 && strcmp(cmd, last_cmd) == 0) return;
    last_pc = PlayerController;
    last_allowed = allowed;
    last_at = now;
    snprintf(last_cmd, sizeof(last_cmd), "%s", cmd);

    char fls_buf[65];
    const char *fls = pc_fls_or_unknown(PlayerController, fls_buf);
    if (!exec_log_budget(fls, !allowed && !is_fls_whitelisted(fls))) return;
    uint8_t *priv = pc_privilege_byte(PlayerController);
    char cheats[200];
    pc_cheat_list(PlayerController, cheats, sizeof(cheats));
    fprintf(stderr, "[FLS-GM-Gate] EXEC allowed=%u FLS=%s priv=0x%02x cheats=%s cmd=%s\n",
            (unsigned)allowed, fls, priv ? (unsigned)*priv : 0U, cheats, cmd);
    activity_write("\"type\":\"exec\",\"allowed\":%s,\"fls\":\"%s\",\"priv\":%u,\"cheats\":[%s],\"command\":\"%s\"",
                   allowed ? "true" : "false", fls, priv ? (unsigned)*priv : 0U, cheats, cmd);
}

static int asc_has_player_cheat(void *TargetASC, uint8_t cheat_mode) {
    if (!TargetASC || !g_get_avatar_actor) return 0;
    void *avatar = g_get_avatar_actor(TargetASC);
    return actor_has_player_cheat(avatar, cheat_mode);
}

static int attrset_has_player_cheat(void *AttrSet, uint8_t cheat_mode) {
    if (!AttrSet) return 0;
    void *owner = *(void * const *)((const uint8_t *)AttrSet + OFF_UOBJ_OUTER_PRIVATE);
    if (actor_has_player_cheat(owner, cheat_mode)) return 1;
    if (g_get_owning_asc) {
        void *asc = g_get_owning_asc(AttrSet);
        if (asc && asc_has_player_cheat(asc, cheat_mode)) return 1;
    }
    return 0;
}

static int32_t get_gameplay_attr_offset(const void *Attribute) {
    if (!Attribute) return -1;
    const uint8_t *prop = *(const uint8_t * const *)((const uint8_t *)Attribute + 0x10ULL);
    if (!prop) return -1;
    return *(const int32_t *)(prop + 0x4cULL);
}

static void clamp_power_or_stamina(void *AttrSet, const void *Attribute, float *NewValue) {
    if (!AttrSet || !Attribute || !NewValue || !g_build) return;
    int32_t off = get_gameplay_attr_offset(Attribute);
    if (off == (int32_t)g_build->attr_cur_power) {
        if (attrset_has_player_cheat(AttrSet, ECHEAT_DISABLE_POWER)) {
            float max_val = *(const float *)((const uint8_t *)AttrSet + g_build->attr_max_power_cur);
            if (max_val > 0.0f && *NewValue < max_val) {
                static int logged_pwr = 0;
                if (!logged_pwr) {
                    logged_pwr = 1;
                    fprintf(stderr, "[FLS-GM-Gate] Clamping CurrentPower (%.2f -> %.2f) for DisablePower\n", *NewValue, max_val);
                }
                *NewValue = max_val;
            }
        }
    } else if (off == (int32_t)g_build->attr_cur_stamina) {
        if (attrset_has_player_cheat(AttrSet, ECHEAT_DISABLE_STAMINA)) {
            float max_val = *(const float *)((const uint8_t *)AttrSet + g_build->attr_max_stamina_cur);
            if (max_val > 0.0f && *NewValue < max_val) {
                static int logged_stm = 0;
                if (!logged_stm) {
                    logged_stm = 1;
                    fprintf(stderr, "[FLS-GM-Gate] Clamping CurrentStamina (%.2f -> %.2f) for DisableStamina\n", *NewValue, max_val);
                }
                *NewValue = max_val;
            }
        }
    }
}

static void Hook_AttrPreAttributeChange(void *AttrSet, const void *Attribute, float *NewValue) {
    if (g_orig_pre_attr_change) g_orig_pre_attr_change(AttrSet, Attribute, NewValue);
    clamp_power_or_stamina(AttrSet, Attribute, NewValue);
}

static void Hook_AttrPreAttributeBaseChange(void *AttrSet, const void *Attribute, float *NewValue) {
    if (g_orig_pre_attr_base) g_orig_pre_attr_base(AttrSet, Attribute, NewValue);
    clamp_power_or_stamina(AttrSet, Attribute, NewValue);
}

static void Hook_AttrPostGameplayEffectExecute(void *AttrSet, const void *Data) {
    if (g_orig_post_ge_exec) g_orig_post_ge_exec(AttrSet, Data);
    if (!AttrSet || !Data || !g_build || !g_get_owning_asc || !g_set_numeric_attr_base) return;
    const void *attr = *(const void * const *)((const uint8_t *)Data + 0x08ULL);
    int32_t off = get_gameplay_attr_offset(attr);
    if (off == (int32_t)g_build->attr_cur_power && attrset_has_player_cheat(AttrSet, ECHEAT_DISABLE_POWER)) {
        float max_val = *(const float *)((const uint8_t *)AttrSet + g_build->attr_max_power_cur);
        float cur_val = *(const float *)((const uint8_t *)AttrSet + g_build->attr_cur_power_cur);
        if (max_val > 0.0f && cur_val < max_val) {
            void *asc = g_get_owning_asc(AttrSet);
            if (asc) g_set_numeric_attr_base(asc, attr, max_val);
        }
    } else if (off == (int32_t)g_build->attr_cur_stamina && attrset_has_player_cheat(AttrSet, ECHEAT_DISABLE_STAMINA)) {
        float max_val = *(const float *)((const uint8_t *)AttrSet + g_build->attr_max_stamina_cur);
        float cur_val = *(const float *)((const uint8_t *)AttrSet + g_build->attr_cur_stamina_cur);
        if (max_val > 0.0f && cur_val < max_val) {
            void *asc = g_get_owning_asc(AttrSet);
            if (asc) g_set_numeric_attr_base(asc, attr, max_val);
        }
    }
}

static float Hook_CalcPowerCost(void *Self, const void *ExecParams, const void *EvalParams, void *TargetASC, float BaseCost) {
    if (asc_has_player_cheat(TargetASC, ECHEAT_DISABLE_POWER)) return 0.0f;
    return g_orig_power_cost ? g_orig_power_cost(Self, ExecParams, EvalParams, TargetASC, BaseCost) : BaseCost;
}

static float Hook_CalcStaminaCost(void *Self, const void *ExecParams, const void *EvalParams, void *TargetASC, float BaseCost) {
    if (asc_has_player_cheat(TargetASC, ECHEAT_DISABLE_STAMINA)) return 0.0f;
    return g_orig_stamina_cost ? g_orig_stamina_cost(Self, ExecParams, EvalParams, TargetASC, BaseCost) : BaseCost;
}

static float Hook_CalcMeleeStaminaCost(void *Self, const void *ExecParams, const void *EvalParams, void *TargetASC, float BaseCost) {
    if (asc_has_player_cheat(TargetASC, ECHEAT_DISABLE_STAMINA)) return 0.0f;
    return g_orig_melee_stamina_cost ? g_orig_melee_stamina_cost(Self, ExecParams, EvalParams, TargetASC, BaseCost) : BaseCost;
}

static float Hook_CalcServerSettingStaminaCost(void *Self, const void *ExecParams, const void *EvalParams, void *TargetASC, float BaseCost) {
    if (asc_has_player_cheat(TargetASC, ECHEAT_DISABLE_STAMINA)) return 0.0f;
    return g_orig_server_stamina_cost ? g_orig_server_stamina_cost(Self, ExecParams, EvalParams, TargetASC, BaseCost) : BaseCost;
}

static int parse_utf16_bool_cmd(const uint16_t *cmd, const char *prefix, uint8_t *out_val) {
    if (!cmd) return 0;
    while (*cmd == ' ' || *cmd == '\t') cmd++;
    size_t i = 0;
    while (prefix[i]) {
        uint16_t ch = cmd[i];
        if (ch > 0x7f || tolower((unsigned char)ch) != tolower((unsigned char)prefix[i])) return 0;
        i++;
    }
    uint16_t sep = cmd[i];
    if (sep != 0 && sep != ' ' && sep != '\t') return 0;
    while (cmd[i] == ' ' || cmd[i] == '\t') i++;
    *out_val = (cmd[i] == '0' || tolower((unsigned char)cmd[i]) == 'f') ? 0 : 1;
    return 1;
}

/* ----------------------------------------------------------------------------
 * God read-back. 1 = confirmed for this process (the flag flipped when God
 * ran), 0 = not yet confirmed, -1 = switched off (offsets do not fit).
 * ------------------------------------------------------------------------- */
static int g_god_readback = 0;
static int g_god_misses = 0;

/* The controller's pawn, only if it is a live Dune character that points back
 * to this controller; NULL otherwise. */
static void *pc_checked_pawn(void *pc) {
    if (!pc || !g_get_dune_char_class) return NULL;
    void *pawn = *(void * const *)((const uint8_t *)pc + OFF_CONTROLLER_PAWN);
    if (!pawn) return NULL;
    if ((*(const uint8_t *)((const uint8_t *)pawn + 0x0bULL) & 0x60U) != 0) return NULL;
    if (!uobj_is_a(pawn, g_get_dune_char_class())) return NULL;
    if (*(void * const *)((const uint8_t *)pawn + OFF_PAWN_CONTROLLER) != pc) return NULL;
    return pawn;
}

/* 1 when God is on (the pawn cannot be damaged), 0 when off, -1 unknown. */
static int pawn_god_state(void *pawn) {
    if (!pawn) return -1;
    uint8_t bits = *(const uint8_t *)((const uint8_t *)pawn + OFF_ACTOR_CAN_BE_DAMAGED);
    return (bits & MASK_ACTOR_CAN_BE_DAMAGED) ? 0 : 1;
}

/* Runs the God command and records the state before and after it. */
static uint8_t run_god_with_readback(void *pc, void *CheatManager, const uint16_t *Cmd, void *Ar, void *Executor) {
    int before = pawn_god_state(pc_checked_pawn(pc));
    uint8_t result = g_super_cm_process_exec(CheatManager, Cmd, Ar, Executor);
    int after = pawn_god_state(pc_checked_pawn(pc));
    if (before < 0 || after < 0) return result;
    if (before != after) {
        if (g_god_readback == 0) fprintf(stderr, "[FLS-GM-Gate] God read-back confirmed for this build\n");
        g_god_readback = 1;
    } else if (g_god_readback == 0 && ++g_god_misses >= 2) {
        g_god_readback = -1;
        fprintf(stderr, "[FLS-GM-Gate] God read-back switched off: the flag did not change, offsets do not fit this build\n");
        return result;
    }
    if (g_god_readback == 1) {
        char fls_buf[65];
        activity_write("\"type\":\"god\",\"fls\":\"%s\",\"before\":%s,\"after\":%s",
                       pc_fls_or_unknown(pc, fls_buf), before ? "true" : "false", after ? "true" : "false");
    }
    return result;
}

/* Cheat toggles the gate implements itself; "clear" is switched off when the
 * toggle is switched on (infinite ammo and no-reload exclude each other). */
static const struct { const char *cmd; uint8_t mode; int clear; } k_gate_cheats[] = {
    { "SetStaminaConsumption",    ECHEAT_DISABLE_STAMINA,      -1 },
    { "SetPowerConsumption",      ECHEAT_DISABLE_POWER,        -1 },
    { "WeaponInfiniteAmmo",       ECHEAT_INFINITE_AMMO,        ECHEAT_INFINITE_AMMO_RELOAD },
    { "WeaponInfiniteAmmoReload", ECHEAT_INFINITE_AMMO_RELOAD, ECHEAT_INFINITE_AMMO },
};

static uint8_t Hook_CheatManager_ProcessConsoleExec(void *CheatManager, const uint16_t *Cmd, void *Ar, void *Executor) {
    void *pc = NULL;
    if (CheatManager && g_build && g_super_cm_process_exec &&
        (*(const uint32_t *)((const uint8_t *)CheatManager + 0x08ULL) & 0x10U) == 0) {
        pc = *(void * const *)((const uint8_t *)CheatManager + OFF_UOBJ_OUTER_PRIVATE);
    }
    if (!pc || !pc_is_authorized_admin(pc)) {
        return g_orig_cm_process_exec ? g_orig_cm_process_exec(CheatManager, Cmd, Ar, Executor) : 0;
    }

    uint8_t flag_val = 1;
    for (size_t i = 0; g_set_cheat_mode && i < sizeof(k_gate_cheats) / sizeof(k_gate_cheats[0]); i++) {
        if (!parse_utf16_bool_cmd(Cmd, k_gate_cheats[i].cmd, &flag_val)) continue;
        g_set_cheat_mode(pc, k_gate_cheats[i].mode, flag_val);
        if (flag_val && k_gate_cheats[i].clear >= 0) g_set_cheat_mode(pc, (uint8_t)k_gate_cheats[i].clear, 0);
        char fls_buf[65];
        const char *fls = pc_fls_or_unknown(pc, fls_buf);
        fprintf(stderr, "[FLS-GM-Gate] SWITCH FLS=%s name=%s value=%u\n", fls, k_gate_cheats[i].cmd, (unsigned)flag_val);
        activity_write("\"type\":\"switch\",\"fls\":\"%s\",\"mode\":%u,\"clear\":%d,\"value\":%s",
                       fls, (unsigned)k_gate_cheats[i].mode, k_gate_cheats[i].clear, flag_val ? "true" : "false");
        return 1;
    }
    uint8_t god_arg = 0;
    if (g_god_readback >= 0 && parse_utf16_bool_cmd(Cmd, "God", &god_arg)) {
        return run_god_with_readback(pc, CheatManager, Cmd, Ar, Executor);
    }
    return g_super_cm_process_exec(CheatManager, Cmd, Ar, Executor);
}

static uint8_t Hook_TryElevatePlayerPermissions(void *GameSession, void *PlayerController, const FString *Password) {
    (void)Password;   /* the game's admin password is never accepted: only the whitelist counts */

    if (!GameSession || !PlayerController || !g_build || !g_set_privs) return 4;

    /* Refused unlock attempts count against the strangers' log budget, so a
     * player who is not on the whitelist cannot fill the log by retrying. */
    char fls_ascii[65];
    if (!pc_fls_ascii(PlayerController, fls_ascii)) {
        if (exec_log_budget("?", 1)) {
            fprintf(stderr, "[FLS-GM-Gate] DENIED: invalid or empty FLS ID on PlayerController=%p\n", PlayerController);
        }
        return 4;
    }
    if (!is_fls_whitelisted(fls_ascii)) {
        if (exec_log_budget(fls_ascii, 1)) {
            fprintf(stderr, "[FLS-GM-Gate] DENIED elevation for FLS=%s\n", fls_ascii);
            activity_write("\"type\":\"denied\",\"fls\":\"%s\"", fls_ascii);
        }
        return 4;
    }

    uint8_t priv = get_grant_privilege_level();
    void *full_cheat_cls = NULL;
    if (priv == DUNE_PRIV_ADMIN && g_get_dune_cheat_class) {
        full_cheat_cls = g_get_dune_cheat_class();
        if (full_cheat_cls) {
            *(void **)((uint8_t *)PlayerController + g_build->pc_cheat_class) = full_cheat_cls;
        }
    }

    fprintf(stderr, "[FLS-GM-Gate] GRANTED privileges (0x%02x) for whitelisted FLS=%s\n", priv, fls_ascii);
    activity_write("\"type\":\"granted\",\"fls\":\"%s\",\"priv\":%u", fls_ascii, (unsigned)priv);
    g_set_privs(GameSession, PlayerController, priv);

    if (priv == DUNE_PRIV_ADMIN && full_cheat_cls && g_add_cheats) {
        void **cm_slot = (void **)((uint8_t *)PlayerController + g_build->pc_cheat_manager);
        void *cur_cm = *cm_slot;
        int is_full_cm = 0;
        if (cur_cm) {
            void *cur_cls = *(void * const *)((const uint8_t *)cur_cm + OFF_UOBJ_CLASS_PRIVATE);
            if (cur_cls == full_cheat_cls) is_full_cm = 1;
        }
        if (!is_full_cm) {
            *cm_slot = NULL;
            *(void **)((uint8_t *)PlayerController + g_build->pc_cheat_class) = full_cheat_cls;
            g_add_cheats(PlayerController, 1);
        }
        fprintf(stderr, "[FLS-GM-Gate] Full UDuneCheatManager active: CheatManager=%p (Class=%p) for FLS=%s\n",
                *cm_slot, full_cheat_cls, fls_ascii);
    }

    return 0;
}

/* ============================================================================
 * Constructor: Hybrid 3-Stage Startup
 * ============================================================================ */

__attribute__((constructor))
static void fls_gm_gate_init(void) {
    char exe[512];
    ssize_t n = readlink("/proc/self/exe", exe, sizeof(exe) - 1);
    if (n <= 0) return;
    exe[n] = '\0';
    if (!strstr(exe, "DuneSandboxServer-Linux-Shipping")) return;

    dl_iterate_phdr(phdr_cb, NULL);
    if (!g_base) {
        fprintf(stderr, "[FLS-GM-Gate] Could not determine PIE base address.\n");
        return;
    }

    const char *offsets_path = getenv("DUNE_FLS_OFFSETS_FILE");
    if (!offsets_path || !offsets_path[0]) offsets_path = DEFAULT_OFFSETS_PATH;

    const char *force_auto_env = getenv("DUNE_FLS_FORCE_AUTORESOLVE");
    int force_auto = (force_auto_env && force_auto_env[0] == '1');

    const char *source = NULL;

    /* Stage 1: External offsets.conf (admin override or previously auto-cached build) */
    if (!force_auto) {
        if (load_offsets_from_file(offsets_path, &g_active_build)) {
            source = "offsets.conf";
        } else if (load_offsets_from_file(FALLBACK_SAVED_OFFSETS_PATH, &g_active_build)) {
            source = "saved-offsets.conf";
        }
    }

    /* Stage 2: Verified built-in build table */
    if (!source && !force_auto) {
        size_t count = sizeof(kBuiltinBuilds) / sizeof(kBuiltinBuilds[0]);
        for (size_t i = 0; i < count; i++) {
            if (validate_build_offsets(&kBuiltinBuilds[i])) {
                g_active_build = kBuiltinBuilds[i];
                source = "builtin";
                break;
            }
        }
    }

    /* Stage 3: Live Runtime Auto-Resolver (zero-downtime automatic update adaptation!) */
    if (!source) {
        fprintf(stderr,
                "[FLS-GM-Gate] Running live auto-resolver for build_id=%s (force=%d)...\n",
                g_build_id, force_auto);
        if (auto_resolve_offsets(&g_active_build)) {
            source = "auto-resolved";
            if (!save_offsets_to_file(offsets_path, &g_active_build)) {
                save_offsets_to_file(FALLBACK_SAVED_OFFSETS_PATH, &g_active_build);
            }
        }
    }

    if (!source) {
        fprintf(stderr,
                "[FLS-GM-Gate] Unsupported server build (build_id=%s, base=0x%lx) - build guard skipped all hooks safely.\n",
                g_build_id, (unsigned long)g_base);
        return;
    }

    g_build = &g_active_build;

    g_set_privs             = g_build->set_player_privs        ? (SetPlayerPrivilegesFn)(g_base + g_build->set_player_privs)        : NULL;
    g_get_dune_cheat_class  = g_build->dune_cheat_static_class ? (StaticClassFn)(g_base + g_build->dune_cheat_static_class)         : NULL;
    g_get_dune_char_class   = g_build->dune_char_static_class  ? (StaticClassFn)(g_base + g_build->dune_char_static_class)          : NULL;
    g_get_dune_pc_class     = g_build->dune_pc_static_class    ? (StaticClassFn)(g_base + g_build->dune_pc_static_class)            : NULL;
    g_set_cheat_mode        = g_build->pc_set_cheat_mode       ? (SetCheatModeFn)(g_base + g_build->pc_set_cheat_mode)              : NULL;
    g_get_avatar_actor      = g_build->asc_get_avatar_actor    ? (GetAvatarActorFn)(g_base + g_build->asc_get_avatar_actor)         : NULL;
    g_get_owning_asc        = g_build->attr_get_owning_asc     ? (GetOwningAscFn)(g_base + g_build->attr_get_owning_asc)            : NULL;
    g_set_numeric_attr_base = g_build->asc_set_numeric_base    ? (SetNumericAttrBaseFn)(g_base + g_build->asc_set_numeric_base)     : NULL;
    g_add_cheats            = g_build->pc_add_cheats           ? (AddCheatsFn)(g_base + g_build->pc_add_cheats)                     : NULL;
    g_super_cm_process_exec = g_build->super_cm_process_exec   ? (ProcessConsoleExecFn)(g_base + g_build->super_cm_process_exec)    : NULL;

    int ok_elev = patch_vtable_slot(g_build->vtable_try_elevate, g_build->orig_try_elevate,
                                    (void *)&Hook_TryElevatePlayerPermissions, NULL);
    if (!ok_elev) return;

    uintptr_t orig_exec = 0;
    int ok_exec = patch_vtable_slot(g_build->vtable_can_exec, g_build->orig_can_exec,
                                    (void *)&Hook_CanPlayerExecuteCommand, &orig_exec);
    if (ok_exec) g_orig_can_exec = (CanPlayerExecuteCommandFn)orig_exec;

    uintptr_t orig_se = 0;
    int ok_se1 = patch_vtable_slot(g_build->vtable_pc_can_serverexec, g_build->orig_can_serverexec,
                                   (void *)&Hook_CanServerExec, &orig_se);
    int ok_se2 = patch_vtable_slot(g_build->vtable_pcb_can_serverexec, g_build->orig_can_serverexec,
                                   (void *)&Hook_CanServerExec, &orig_se);
    if (ok_se1 || ok_se2) g_orig_can_server_exec = (CanServerExecFn)orig_se;

    uintptr_t orig_cm_exec = 0;
    int ok_cm = patch_vtable_slot(g_build->vtable_cm_process_exec, g_build->orig_cm_process_exec,
                                  (void *)&Hook_CheatManager_ProcessConsoleExec, &orig_cm_exec);
    if (ok_cm) g_orig_cm_process_exec = (ProcessConsoleExecFn)orig_cm_exec;

    uintptr_t orig_pwr = 0;
    int ok_p1 = patch_vtable_slot(g_build->vtable_power_cost, g_build->orig_power_cost,
                                  (void *)&Hook_CalcPowerCost, &orig_pwr);
    int ok_p2 = patch_vtable_slot(g_build->vtable_power_cost_fd, g_build->orig_power_cost,
                                  (void *)&Hook_CalcPowerCost, &orig_pwr);
    if (ok_p1 || ok_p2) g_orig_power_cost = (CalcCostFn)orig_pwr;

    uintptr_t orig_stm = 0;
    int ok_s1 = patch_vtable_slot(g_build->vtable_stamina_cost, g_build->orig_stamina_cost,
                                  (void *)&Hook_CalcStaminaCost, &orig_stm);
    int ok_s2 = patch_vtable_slot(g_build->vtable_stamina_cost_fd, g_build->orig_stamina_cost,
                                  (void *)&Hook_CalcStaminaCost, &orig_stm);
    if (ok_s1 || ok_s2) g_orig_stamina_cost = (CalcCostFn)orig_stm;

    uintptr_t orig_melee = 0;
    int ok_s3 = patch_vtable_slot(g_build->vtable_melee_stamina, g_build->orig_melee_stamina,
                                  (void *)&Hook_CalcMeleeStaminaCost, &orig_melee);
    if (ok_s3) g_orig_melee_stamina_cost = (CalcCostFn)orig_melee;

    uintptr_t orig_srv = 0;
    int ok_s4 = patch_vtable_slot(g_build->vtable_server_stamina, g_build->orig_server_stamina,
                                  (void *)&Hook_CalcServerSettingStaminaCost, &orig_srv);
    if (ok_s4) g_orig_server_stamina_cost = (CalcCostFn)orig_srv;

    uintptr_t orig_pre_chg = 0;
    int ok_a1 = patch_vtable_slot(g_build->vtable_attr_pre_change, g_build->orig_attr_pre_change,
                                  (void *)&Hook_AttrPreAttributeChange, &orig_pre_chg);
    if (ok_a1) g_orig_pre_attr_change = (PreAttrChangeFn)orig_pre_chg;

    uintptr_t orig_pre_base = 0;
    int ok_a2 = patch_vtable_slot(g_build->vtable_attr_pre_base, g_build->orig_attr_pre_base,
                                  (void *)&Hook_AttrPreAttributeBaseChange, &orig_pre_base);
    if (ok_a2) g_orig_pre_attr_base = (PreAttrChangeFn)orig_pre_base;

    uintptr_t orig_post_ge = 0;
    int ok_a3 = patch_vtable_slot(g_build->vtable_attr_post_ge, g_build->orig_attr_post_ge,
                                  (void *)&Hook_AttrPostGameplayEffectExecute, &orig_post_ge);
    if (ok_a3) g_orig_post_ge_exec = (PostGeExecFn)orig_post_ge;

    fprintf(stderr,
            "[FLS-GM-Gate] Source=%s | Build=%s (id=%.12s) | Hooks: TryElevate=%s, CanExec=%s, CanServerExec=%d/%d, CheatExec=%s, PowerCost=%d/2, StaminaCost=%d/4, AttrClamp=%d/3, Helpers=%d/9 | Structs: PrivComp=0x%lx FLS=0x%lx Cheats=0x%lx (base=0x%lx)\n",
            source, g_build->build_name, g_build_id,
            ok_elev ? "OK" : "SKIP", ok_exec ? "OK" : "SKIP", ok_se1, ok_se2, ok_cm ? "OK" : "SKIP",
            ok_p1 + ok_p2, ok_s1 + ok_s2 + ok_s3 + ok_s4, ok_a1 + ok_a2 + ok_a3,
            (g_set_privs != NULL) + (g_get_dune_cheat_class != NULL) + (g_get_dune_char_class != NULL) +
            (g_get_dune_pc_class != NULL) + (g_set_cheat_mode != NULL) + (g_get_avatar_actor != NULL) +
            (g_get_owning_asc != NULL) + (g_set_numeric_attr_base != NULL) + (g_add_cheats != NULL),
            (unsigned long)g_build->pc_priv_component, (unsigned long)g_build->pc_fls_id_fstring,
            (unsigned long)g_build->pc_cheats_data, (unsigned long)g_base);
}
