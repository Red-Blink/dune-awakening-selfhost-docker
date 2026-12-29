"""Read only active wreck positions on Linux build 2207598-0-shipping.

The database contains static POIs, not these encounters. The layout below
belongs to exactly one server executable. Validate a new build against live
wrecks before supporting it. Based on the encounter check in issue #404.
Run once inside the map container using its existing permissions, with the
instance name of the map it must be running as the only argument.
"""
import hashlib
import json
import math
import os
from pathlib import Path
import signal
from struct import iter_unpack, unpack_from
import sys


SERVER = "DuneSandboxServer-Linux-Shipping"
BUILD = "3b321bea187a3e25eff7a84f2c84d5d487db26fcb97a504d7e68922d79665c5a"
WRECKS = {
    "Survival_1": "DE_Tn_SmallShipwreck_01",
    "DeepDesert_1": "DE_120_SmallShipWreck_DeepDesert_01",
}
WORLD_WRECK = "BP_SmallShipwreck_01_C"


class UnsupportedBuild(Exception):
    pass


def require(ok):
    if not ok:
        raise ValueError()


def game_process(map_name):
    matches = []
    for exe in Path("/proc").glob("[0-9]*/exe"):
        try:
            if Path(os.readlink(exe)).name != SERVER:
                continue
            if (exe.parent / "cmdline").read_bytes().split(b"\0")[2:3] == [map_name.encode()]:
                matches.append(exe.parent)
        except FileNotFoundError:
            continue
    require(len(matches) == 1)
    game = matches[0]
    with (game / "exe").open("rb") as binary:
        if hashlib.file_digest(binary, "sha256").hexdigest() != BUILD:
            raise UnsupportedBuild()
    return game


def snapshot(map_name):
    wreck = WRECKS[map_name]
    os.nice(10)
    game = game_process(map_name)
    base, = [int(line.split("-")[0], 16) for line in (game / "maps").read_text().splitlines()
             if line.endswith("/" + SERVER) and int(line.split()[2], 16) == 0]
    # Open just this game's memory, read-only. Drop root before reading it.
    fd = os.open(game / "mem", os.O_RDONLY)
    try:
        if os.geteuid() == 0:
            os.setgroups([])
            os.setgid(65534)
            os.setuid(65534)
        require(os.geteuid() != 0)
        return inspect_wrecks(fd, base, wreck)
    finally:
        os.close(fd)


def occupied(read, address, stride):
    # TMap uses sparse slots. Free slots hold links, not valid encounters.
    header = read(address, 56)
    data, size, capacity = unpack_from("<Qii", header)
    bits, max_bits, first, free = unpack_from("<iiii", header, 40)
    require(0 <= free <= size <= capacity <= 28000 and size == bits <= max_bits)
    vacant = set()
    for _ in range(free):
        require(0 <= first < size and first not in vacant)
        vacant.add(first)
        first, = unpack_from("<i", read(data + stride * first + 4, 4))
    require(not free or first == -1)
    for index in range(size):
        if index not in vacant:
            yield data + stride * index
    require(read(address, 56) == header)


def inspect_wrecks(fd, base, wreck):
    def read(address, size):
        require(65536 <= address < 2**47 and 0 <= size <= 8_388_608)
        data = os.pread(fd, size, address)
        require(len(data) == size)
        return data

    def pointer(address):
        return unpack_from("<Q", read(address, 8))[0]

    def name(key):
        ident, number = unpack_from("<II", key)
        block = pointer(base + 0x172DEF28 + 8 * (ident >> 16))
        pos = block + 2 * (ident & 65535)
        header, = unpack_from("<H", read(pos, 2))
        length = header >> 6
        require(0 < length <= 1024)
        wide = header & 1
        text = read(pos + 2, length * (1 + wide)).decode("utf-16-le" if wide else "utf-8")
        return text + ("_" + str(number - 1) if number else "")

    def class_name(obj):
        return name(read(pointer(obj + 16) + 24, 8))

    # Stop at the first non-template encounter subsystem. No world actor walk.
    require(name(bytes(8)) == "None")
    table, limit, used, capacity, blocks = unpack_from("<Q8xiiii", read(base + 0x17389520, 32))
    require(0 < used <= limit == capacity * 65536 and 1 <= blocks <= capacity <= 2048)
    require(blocks == (used + 65535) // 65536)
    manager_type = base + 0x15EE0898
    manager = None
    for index in range(blocks):
        n = min(65536, used - 65536 * index)
        chunk = read(pointer(table + 8 * index), n * 24)
        for slot, (obj,) in enumerate(iter_unpack("<Q16x", chunk)):
            if not obj:
                continue
            header = os.pread(fd, 16, obj)
            if len(header) != 16:
                continue
            kind, flags, ordinal = unpack_from("<QIi", header)
            if kind == manager_type and not flags & 0x8030 and ordinal == index * 65536 + slot:
                manager = obj
                break
        if manager:
            break
    require(manager is not None)
    catalog, count, capacity = unpack_from("<Qii", read(manager + 0x288, 16))
    require(0 < count <= capacity <= 4096)
    require(any(name(read(catalog + 48 * i, 8)) == wreck for i in range(count)))

    # Match the exact instance key in m_SpawnedInstances and m_InstancesContent.
    # The encounter origin can be 66 m away from the wreck. A consumed wreck
    # may also leave its spawner behind until the encounter itself expires.
    active = {}
    for entry in occupied(read, manager + 0x4B8, 288):
        key = read(entry, 8)
        parts = name(key).split("__")
        if (parts[1] if len(parts) > 1 else parts[0]).casefold() != wreck.casefold():
            continue
        state = read(entry + 8, 1)[0]
        require(state in (0, 1))
        if state == 0 and pointer(entry + 0xF8):
            active[key] = entry

    result = []
    for item in occupied(read, manager + 0x560, 32):
        key = read(item, 8)
        if key not in active:
            continue
        array, count, capacity = unpack_from("<Qii", read(item + 8, 16))
        require(0 <= count <= capacity <= 1024)
        for index in range(count):
            obj = pointer(array + 8 * index)
            if not obj or class_name(obj) != WORLD_WRECK:
                continue
            flags, = unpack_from("<I", read(obj + 8, 4))
            if flags & 0x8030 or class_name(pointer(obj + 32)) != "Level":
                continue
            root = pointer(obj + 0x238)
            require(root and pointer(root + 32) == obj and class_name(root) == "SceneComponent")
            xyz = unpack_from("<3d", read(root + 0x190, 24))
            require(all(map(math.isfinite, xyz)))
            require(xyz[:2] == unpack_from("<2d", read(root + 0x1C8, 16)))
            require(read(active[key], 9) == key + bytes(1) and read(item, 8) == key)
            result.append([hashlib.sha256(key).hexdigest()[:16], *map(round, xyz)])
            break
    require(pointer(manager) == manager_type)
    return result


if __name__ == "__main__":
    signal.alarm(5)
    try:
        print(json.dumps({"status": "ready", "sites": snapshot(sys.argv[1])}, allow_nan=False))
    except UnsupportedBuild:
        print('{"status":"unsupported"}')
    except Exception:
        print('{"status":"unavailable"}')
