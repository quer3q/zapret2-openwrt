Signed OpenWrt apk feed for [zapret2](https://github.com/bol-van/zapret2). It has two packages:

- `zapret2` repacks upstream's prebuilt static `nfqws2`, `mdig` and `ip2net`, its OpenWrt init and ipset scripts, and the `files/fake` blobs. Nothing is compiled. `blockcheck2` is left out because it needs extra packages. The only dependency is `kmod-nft-queue`. procd restarts nfqws2 if it exits, and a package upgrade restarts the service.
- `luci-app-zapret2` adds a LuCI page under Services > Zapret2. It pulls in `zapret2`.

CI checks upstream every day and publishes a release when a new version comes out. The feed needs OpenWrt 25.12 or newer (apk).

## LuCI page

<p>
  <img src="docs/luci-dark.png" alt="zapret2 LuCI page, dark theme" width="49%"><img src="docs/luci-light.png" alt="zapret2 LuCI page, light theme" width="49%">
</p>

The page shows whether nfqws2 runs, its version, uptime and memory, with Stop, Start and Restart buttons. The packet table reads the counters of zapret2's queue rules. They count only the first packets of each connection and start from zero after a restart.

The editor below holds `/etc/zapret2/config`. Save runs `sh -n` and upstream's option check (`nfqws2 --dry-run`) on the new text and writes nothing if either fails. Then it restarts zapret2 and puts the old file back if nfqws2 does not stay up. Every button asks before it acts. The page follows LuCI's dark or light mode.

## Install

On the router:

```sh
mkdir -p /etc/apk/keys /etc/apk/repositories.d
wget -O /etc/apk/keys/zapret2.pem https://github.com/quer3q/zapret2-openwrt/releases/latest/download/zapret2.pem
sha256sum /etc/apk/keys/zapret2.pem
```

Compare the key's SHA-256 with the release notes before adding the feed:

```sh
echo "https://github.com/quer3q/zapret2-openwrt/releases/latest/download/packages-$(cat /etc/apk/arch).adb" >> /etc/apk/repositories.d/customfeeds.list
apk update && apk add zapret2
```

For the LuCI page, run `apk add luci-app-zapret2` instead. It installs zapret2 too.

Edit `/etc/zapret2/config`; custom scripts go in `/etc/zapret2/custom.d/`. Both survive sysupgrade, and the config is preserved on package upgrades (a new default lands as `config.apk-new`). The service is enabled automatically; the default config has `NFQWS2_ENABLE=0`. Set it to `1`, configure your strategy using the [upstream documentation](https://github.com/bol-van/zapret2), then run `/etc/init.d/zapret2 restart`. Use `apk upgrade` for updates.

OpenWrt's firewall flow offloading makes traffic bypass nfqws2, and the package doesn't run upstream's installer, which normally deals with it. If it's on, turn it off (`uci set firewall.@defaults[0].flow_offloading=0; uci set firewall.@defaults[0].flow_offloading_hw=0; uci commit firewall; fw4 reload`). If you still want offloading, set `FLOWOFFLOAD=software` (or `hardware`) in `/etc/zapret2/config` so zapret2 runs a compatible one.

## Architectures

`cat /etc/apk/arch` on the router shows its architecture. The feed covers the common ones:

- `aarch64_cortex-a53`: MediaTek Filogic (Xiaomi AX3000T, GL.iNet MT3000/MT6000, BPI-R3), Qualcomm IPQ807x/IPQ60xx, Raspberry Pi 3
- `aarch64_cortex-a72`, `aarch64_cortex-a76`: Raspberry Pi 4 and 5
- `aarch64_generic`: Rockchip (NanoPi R2S to R6S), ARM virtual machines
- `arm_cortex-a7_neon-vfpv4`: Qualcomm IPQ40xx
- `arm_cortex-a9_vfpv3-d16`: Marvell Armada (Linksys WRT, Turris Omnia)
- `arm_cortex-a15_neon-vfpv4`: Qualcomm IPQ806x (Netgear R7800)
- `mips_24kc`: Atheros/Qualcomm ath79 (many TP-Link routers)
- `mipsel_24kc`: MediaTek MT7621 and MT76x8
- `x86_64`: PCs and virtual machines

For another architecture, open an issue. Upstream's binaries also run on ARMv6 and newer arm, other mipsel and mips64 cores, i386, `powerpc_464fp` and `riscv64`. They don't run on ARMv5, e500 PowerPC or powerpc64.
