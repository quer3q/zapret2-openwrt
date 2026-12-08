# AGENTS.md

Signed OpenWrt apk feed for upstream zapret2 and its LuCI page. README.md has install and maintainer docs.

## Layout

- `build.sh`: the whole zapret2 package. It downloads the pinned upstream `openwrt-embedded` tarball, checks `PKG_HASH`, stages `/opt/zapret2`, the init + hotplug scripts as real files in `/etc` (an absolute symlink breaks ImageBuilder service enabling), patches procd `respawn` into the init, writes OpenWrt's `lib/apk/packages/zapret2.{list,conffiles,conffiles_static}` and lifecycle scripts (as the SDK's `include/package-pack.mk` does), then runs `apk mkpkg`.
- `luci-app-zapret2/`: the noarch LuCI page. `build.sh` packs `files/` as they are (rpcd ucode object `zapret2`, the view, css, ACL and menu) and takes its version from the top `build.sh`, so one release carries both packages.
- `.github/workflows/release.yml`: `check` (daily upstream check, bumps `PKG_VERSION`/`PKG_HASH` in build.sh, pushes main + tag; a manual run with no upstream update tags main's current version; an existing tag means do nothing, never overwrite) → `build` (build.sh per arch and the LuCI package in Alpine, signs `packages-<arch>.adb`, installs both on stock `openwrt/rootfs` for `TEST_ARCHES`) → `publish` (GitHub release, Latest).

## Rules

- **Never build from source or use the OpenWrt SDK.** Repack upstream's prebuilt static binaries only.
- Keep zapret2's deps at `kmod-nft-queue` only. The package carries nfqws2, mdig, ip2net, `files/fake` blobs and the init/ipset scripts. Don't add UCI layers or blockcheck2 (it needs curl and other extra packages). LuCI lives only in `luci-app-zapret2`.
- `PKG_VERSION=`, `PKG_RELEASE=` and `PKG_HASH=` lines in build.sh are rewritten by CI with sed. Keep that exact format.
- Release assets are flat, so everything is per arch: `zapret2-<ver>-<arch>.apk`, `packages-<arch>.adb`, plus one `luci-app-zapret2-<ver>-noarch.apk` listed in every index. The published index uses an absolute `--pkgname-spec` pointing at `releases/download/v<ver>/`, so routers with a cached index survive a new Latest.
- Arches: the 10 common router/PC arches in `ARCHES`. New arch = `ARCHES` in the workflow + a `case` row in build.sh; check the binary first (`qemu-<arch> -cpu <cpu> nfqws2 --version`, or `readelf -A` after `upx -d`). build.sh's case comment lists which other arches the binaries run on.
- Signing key: secrets `APK_SIGNING_KEY` / `APK_PUBLIC_KEY` (ECDSA P-256 PEM; usign keys don't work with apk v3). Secrets go only to the check and sign steps. Never write them to the host or commit them.
- Don't commit or push unless the user asks.

## Test locally (Docker)

```sh
docker run --rm -v "$PWD:/w" -w /w alpine:3.24 sh build.sh aarch64_generic dist
docker run --rm -v "$PWD:/w" -w /w alpine:3.24 sh luci-app-zapret2/build.sh dist
```

Then install it on `openwrt/rootfs:aarch64_generic-v25.12.5` (runs natively on Apple Silicon) with `apk add --allow-untrusted /dist/*.apk`, or extract the workflow's `run:` blocks and run them with a throwaway key. Inside the container nftables/ubus errors are expected; `apk add` must still succeed, `nfqws2 --version` must run, and `/etc/rc.d/S*zapret2` must exist.
