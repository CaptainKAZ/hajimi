# SPDX-License-Identifier: Apache-2.0
"""Package the shared Zephyr inputs and the West-selected modules."""
import base64
import hashlib
import json
import os
from pathlib import Path
from zipfile import ZipFile
from projects import projects

zephyr = Path(os.environ["ZEPHYR_BASE"]).absolute()
ws = zephyr.parent
modules = [p.path for p in projects(ws)]
Path("www/module-paths.json").write_text(json.dumps(modules))
with ZipFile("www/west.zip") as archive:
    files = {"/work/" + key: archive.read(key).decode()
             for key in [".west/config", "project/west.yml"]}

files["/work/hajimi-tracing.conf"] = (Path(__file__).resolve().parents[2] / "configs/tracing.conf").read_text()

def collect(root, prefix, paths):
    for path in paths:
        if path.is_file() and not path.is_symlink():
            raw = path.read_bytes()
            try:
                content = raw.decode()
            except UnicodeDecodeError:
                content = {"base64": base64.b64encode(raw).decode()}
            files["/work/" + prefix + "/" + path.relative_to(root).as_posix()] = content

for name in ["zephyr", "mambo", *modules]:
    root = ws / name
    if not root.is_dir():
        raise FileNotFoundError(root)
    collect(root, name, (f for f in root.rglob("*") if
            f.name.startswith("Kconfig") or f.name.endswith(("defconfig", ".cmake"))
            or f.name in {"module.yml", "CMakeLists.txt", "soc.yml", "archs.yml"}))

# Include bootloader sources, excluding keys, binaries and examples.
for name in modules:
    if name.startswith("bootloader/"):
        root = ws / name
        collect(root, name, (f for f in (root / "boot").rglob("*")
                if f.suffix in {".c", ".h", ".S", ".ld", ".inc", ".in", ".conf", ".overlay"}))

for folder in ["cmake", "share", "scripts", "dts", "include", "misc/generated",
               "samples/hello_world", "snippets", "boards/shields"]:
    collect(zephyr, "zephyr", (f for f in (zephyr / folder).rglob("*")
            if f.suffix in {".cmake", ".in", ".py", ".c", ".h", ".yml", ".yaml",
                            ".json", ".dts", ".dtsi", ".conf", ".overlay", ".txt", ".ld", ".inc"}))
collect(zephyr, "zephyr", [zephyr / "VERSION", zephyr / "misc/empty_file.c"])
collect(zephyr, "zephyr", zephyr.glob("*.in"))
for folder in ["boards", "dts"]:
    root = ws / "mambo"
    collect(root, "mambo", (f for f in (root / folder).rglob("*")
            if f.suffix in {".yaml", ".yml", ".dts", ".dtsi", ".h", ".txt"}))
# Mambo requests optional compiler intermediates. Clang's -save-temps
# driver requires native subprocesses unavailable in WASI. Keep the actual
# compilation flags and drop only the diagnostic dump in Mambo's own module.
mambo_cmake = "/work/mambo/CMakeLists.txt"
files[mambo_cmake] = files[mambo_cmake].replace(" -save-temps", "")
# Collect sources by subtree, without importing a native build graph.
for folder in [
    "zephyr/kernel", "zephyr/arch/arm", "zephyr/arch/common", "zephyr/lib",
    "zephyr/modules/cmsis_6", "modules/hal/stm32/stm32cube/common_ll/include",
    "zephyr/soc/st/stm32", "zephyr/subsys/logging", "zephyr/subsys/debug",
    "zephyr/subsys/tracing", "zephyr/subsys/portability", "mambo/lib", "mambo/include",
    "modules/lib/picolibc/cmake",
    "modules/lib/cmsis-dsp/Source", "modules/lib/cmsis-dsp/Include",
    "modules/lib/cmsis-dsp/PrivateInclude",
    "modules/hal/cmsis_6/CMSIS/Core/Include",
    "modules/hal/cmsis/CMSIS/Core/Include", "modules/hal/stm32/stm32cube/stm32f4xx",
    *("zephyr/drivers/" + name for name in
      "clock_control console dma gpio interrupt_controller pinctrl pwm reset serial spi timer".split()),
]:
    root = ws / folder
    collect(root, folder, (f for f in root.rglob("*")
            if f.suffix in {".c", ".h", ".S", ".ld", ".inc", ".in"}
            and (not f.name.startswith("stm32f4") or f.name.startswith(("stm32f4xx", "stm32f407")))))
# Mambo 5125292: adapt callbacks to Zephyr's init_entry and usbd_class_api.
# Leave the compiler's function pointer diagnostics enabled for all projects.
plot = "/work/mambo/lib/ares/protocol/plotter/aresplot_protocol.c"
if "void aresplot_auto_init(void)" in files[plot]:
    before, callback = files[plot].split("void aresplot_auto_init(void)")
    body, after = callback.split("}\nSYS_INIT(aresplot_auto_init,")
    if body.count("return;") != 2 or "int ret = ares_bind_interface(" not in body:
        raise ValueError("Review Mambo's changed aresplot_auto_init callback")
    body = body.replace("return;", "return -ENODEV;", 1).replace("return;", "return ret;")
    files[plot] = (before + "static int aresplot_auto_init(void)" + body +
                   "\treturn 0;\n}\nSYS_INIT(aresplot_auto_init," + after)
usb = "/work/mambo/lib/ares/interface/usb/usb_bulk.c"
files[usb] = files[usb].replace("static void *ares_if_get_desc(",
                                "static const void *ares_if_get_desc(")
# Z_GENERIC_SECTION stringifies its argument. GCC's external assembler strips
# nested quotes, while Clang's integrated assembler keeps them in the ELF name.
for header in ("rtio.h", "sqe.h"):
    name = "/work/zephyr/include/zephyr/rtio/" + header
    for section in (".dtcm_bss", ".dtcm_data"):
        files[name] = files[name].replace(f'Z_GENERIC_SECTION("{section}")',
                                          f'Z_GENERIC_SECTION({section})')
# The syscall scanner visits headers outside the enabled driver source set.
for folder in ["drivers", "subsys/net"]:
    collect(zephyr, "zephyr", (zephyr / folder).rglob("*.h"))
resource = Path(os.environ["CLANG_RESOURCE_DIR"]).resolve()
if not (resource / "include/stddef.h").is_file():
    raise FileNotFoundError(resource / "include/stddef.h")
collect(resource, "clang-res", (resource / "include").rglob("*.h"))
picolibc = ws / "modules/lib/picolibc"
collect(picolibc, "modules/lib/picolibc", picolibc.glob("*.in"))
collect(picolibc, "modules/lib/picolibc", (picolibc / "newlib").rglob("*"))
pin = "dts/st/f4/stm32f407i(e-g)tx-pinctrl.dtsi"
files["/work/hal/" + pin] = (ws / "modules/hal/stm32" / pin).read_text()
files["/work/zephyr/cmake/toolchain/hajimi/generic.cmake"] = """set(COMPILER clang)
set(LINKER lld)
set(BINTOOLS llvm)
set(CMAKE_C_COMPILER /usr/bin/clang)
"""
# Cortex-M4, Thumb, hard-float runtime from the ARM Zephyr GCC 12.2.0 multilib.
runtime = Path(os.environ["ARM_LIBGCC"]).read_bytes()
if hashlib.sha256(runtime).hexdigest() != "02c95f1f665a40aed8e83dc2d8a2888388661794c2ac2a484f7437dd410b3bbb":
    raise ValueError("Expected the Board C arm-zephyr-eabi GCC 12.2.0 thumb/v7e-m+fp/hard runtime")
files["/work/gcc/libgcc.a"] = {"base64": base64.b64encode(runtime).decode()}
Path("www/zeph.json").write_text(json.dumps(files))
