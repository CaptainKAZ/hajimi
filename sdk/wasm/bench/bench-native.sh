# SPDX-License-Identifier: Apache-2.0
# Run inside a configured west workspace with Zephyr, Mambo and modules.
set -euo pipefail
: "${ZEPHYR_BASE:?Set ZEPHYR_BASE}" "${CROSS_COMPILE:?Set CROSS_COMPILE to the GCC prefix}"
export CCACHE_DISABLE=1 CMAKE_BUILD_PARALLEL_LEVEL=8 ZEPHYR_TOOLCHAIN_VARIANT=cross-compile
ws=$(dirname "$ZEPHYR_BASE")
m=$ws/modules
mods="$m/hal/cmsis;$m/hal/cmsis_6;$m/lib/cmsis-dsp;$m/hal/st;$m/hal/stm32;$m/debug/segger;$m/lib/picolibc"
cpus=$(lscpu -p=CPU,CORE | awk -F, '!/^#/ && !seen[$2]++ && n++ < 8 {print $1}' | paste -sd,)
[[ $(awk -F, '{print NF}' <<<"$cpus") = 8 ]] || exit 1
dir=$(mktemp -d "$PWD/bench8.XXXXXX")
echo "CPU list $cpus, results in $dir"
for app in hello template; do
  src=$ZEPHYR_BASE/samples/hello_world
  if [ "$app" = template ]; then src=$ws/mambo/template; fi
  cp -r "$src" "$dir/src-$app"
  for i in 1 2 3; do
    b=$dir/$app$i
    start=$(date +%s%N)
    taskset -c "$cpus" west build -o=-j8 -b robomaster_board_c -d "$b" "$dir/src-$app" -- \
      -DZEPHYR_MODULES="$mods" -DEXTRA_ZEPHYR_MODULES="$ws/mambo" \
      -DCMAKE_EXPORT_COMPILE_COMMANDS=ON -DUSE_CCACHE=OFF >"$b.log" 2>&1 || {
        tail -30 "$b.log"
        exit 1
      }
    ms=$((($(date +%s%N)-start)/1000000))
    test -s "$b/zephyr/zephyr.bin"
    LC_ALL=C readelf -h "$b/zephyr/zephyr.elf" | grep -q 'Machine:.*ARM'
    echo "$app $ms"
  done
done | tee "$dir/times-ms"
for app in hello template; do
  median=$(awk -v a="$app" '$1==a {print $2}' "$dir/times-ms" | sort -n | sed -n 2p)
  echo "$app median ${median}ms, 3x $((3 * median))ms"
done
