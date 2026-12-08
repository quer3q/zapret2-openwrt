'use strict';

// rpcd object "zapret2" for the LuCI page: status, start/stop/restart, read and save the config.
import { popen, open, readfile, rename, stat, readlink, unlink } from 'fs';

const CONF = '/etc/zapret2/config', BASE = '/opt/zapret2', BIN = '/opt/zapret2/nfq2/nfqws2', INIT = '/etc/init.d/zapret2';
const MAX = 65536;

let ver = {};

function run(cmd) {
	let p = popen(cmd + ' 2>&1');
	let out = p ? p.read('all') : '';
	return { ok: p ? p.close() == 0 : false, out: trim(out ?? '') };
}

// Only the nfqws2 binary counts (not a script with the same name); a zombie is not running.
function pids() {
	let r = [];
	for (let p in split(run('pidof nfqws2').out, ' '))
		if (+p > 0 && replace(readlink(`/proc/${p}/exe`) ?? '', / \(deleted\)$/, '') == BIN &&
		    !match(readfile(`/proc/${p}/status`) ?? '', /\nState:[ \t]+Z/)) push(r, +p);
	return r;
}

function procinfo(ps) {
	let rss = 0, up = null, u = +split(readfile('/proc/uptime') ?? '', ' ')[0];
	for (let p in ps) {
		rss += +(match(readfile(`/proc/${p}/status`) ?? '', /VmRSS:[ \t]+(\d+)/)?.[1] ?? 0);
		// shortcut: assumes 100 clock ticks per second, fix if a target differs.
		let st = split(replace(readfile(`/proc/${p}/stat`) ?? '', /^.*\) /, ''), ' ')[19];
		if (st && (up == null || u - +st / 100 > up)) up = u - +st / 100;
	}
	return { rss_kb: length(ps) ? rss : null, uptime_s: up == null ? null : int(up) };
}

function version() {
	let s = stat(BIN), key = `${s?.mtime}:${s?.size}`;
	// `nfqws2 --version` only runs again when the binary changed
	if (ver.key != key) ver = { key: key, v: match(run(BIN + ' --version').out, /version v([0-9][^ \t]*)/)?.[1] };
	return ver.v;
}

// shortcut: does not evaluate shell, only the last plain NFQWS2_ENABLE= line (quotes allowed).
function enabled(text) {
	let v = null;
	for (let l in split(text ?? '', '\n')) {
		let m = match(l, /^NFQWS2_ENABLE=(.*)$/);
		if (!m) continue;
		// a quoted value ends at its closing quote; an unquoted one at a trailing shell comment
		let x = trim(m[1]), q = substr(x, 0, 1);
		if (q == '"' || q == "'") { let e = index(substr(x, 1), q); v = e < 0 ? substr(x, 1) : substr(x, 1, e); }
		else v = trim(replace(x, /[ 	]+#.*$/, ''));
	}
	return v;
}

// the config sources config.default first, so a file without the line gets its value
function isenabled(text) {
	return (enabled(text) ?? enabled(readfile(BASE + '/config.default'))) == '1';
}

// ports from a match right side: number, {set:[n|{range}]} or {range:[a,b]}
function ports(r) {
	let o = [], one = (x) => type(x) == 'int' ? x : (type(x?.range) == 'array' ? `${x.range[0]}-${x.range[1]}` : null);
	for (let x in (type(r?.set) == 'array' ? r.set : [ r ])) {
		let n = one(x);
		if (n != null) push(o, n);
	}
	return o;
}

function add(a, c) {
	return c ? { packets: (a?.packets ?? 0) + c.packets, bytes: (a?.bytes ?? 0) + c.bytes } : a;
}

// nft -j list table -> packet counters of the queue rules.
function parse(j) {
	let rows = { tcp: null, udp: null }, total = null;
	for (let it in j?.nftables ?? []) {
		let r = it.rule, q = false, cnt = null, proto = null, dir = null, pp = [];
		for (let e in r?.expr ?? []) {
			if (e.queue) q = true;
			if (e.counter) cnt = e.counter;
			let pl = e.match?.left?.payload;
			if (pl && (pl.protocol == 'tcp' || pl.protocol == 'udp') && (pl.field == 'dport' || pl.field == 'sport')) {
				proto = pl.protocol; dir = pl.field == 'dport' ? 'sent' : 'replies'; pp = ports(e.match.right);
			}
		}
		if (!q) continue;
		if (cnt) total = (total ?? 0) + cnt.packets;
		if (!proto) continue;
		let row = rows[proto] ?? (rows[proto] = { ports: [], sent: null, replies: null });
		for (let n in pp) if (index(row.ports, n) < 0) push(row.ports, n);
		row[dir] = add(row[dir], cnt);
	}
	return { table: true, total: total, tcp: rows.tcp, udp: rows.udp };
}

function packets() {
	// -t leaves out set elements: ipset modes hold large sets, and this runs every 5 s
	let r = run('nft -t -j list table inet zapret2'), j = null;
	try { j = r.ok ? json(r.out) : null; } catch (e) {}
	return j ? parse(j) : { table: false, total: null, tcp: null, udp: null };
}

// Up means a new nfqws2 (not one from before the restart) is still there 3 s later: a bad config exits at once.
function healthy(old) {
	let fresh = () => filter(pids(), (p) => index(old, p) < 0);
	system('sleep 1');
	let p = fresh()[0];
	if (!p) return false;
	system('sleep 2');
	return index(fresh(), p) >= 0;
}

function wr(f, s, mode, keep) {
	if (!keep) unlink(f);
	let h = open(f, 'w', mode), ok = h != null;
	if (ok) { ok = h.write(s) == length(s); ok = h.close() && ok; }
	return ok;
}

function put(s) {
	let f = CONF + '.new', ok = wr(f, s, 0644) && rename(f, CONF);
	if (!ok) unlink(f);
	return ok;
}

// Upstream's own option check (what its installer runs) on a candidate file.
const CHECK = 'ZAPRET_BASE=/opt/zapret2 ZAPRET_RW=/etc/zapret2 ZAPRET_CONFIG=$1\n. "$1"\n' +
	'. /opt/zapret2/common/base.sh; . /opt/zapret2/common/list.sh\n[ "$NFQWS2_ENABLE" = 1 ] || exit 0\n' +
	'opt="$NFQWS2_OPT"; filter_apply_hostlist_target opt\n' +
	'exec /opt/zapret2/nfq2/nfqws2 --dry-run --user=daemon --qnum=${QNUM:-300} $opt';

// null when fine, else { error, line? }
function check(s) {
	let fail = (out, re) => {
		let r = { error: out };
		let m = re ? match(out, re) : null;
		if (m) r.line = +m[1];
		return r;
	};
	// mktemp creates the file exclusively, so nobody can plant a symlink at the path first
	let tmp = run('mktemp /tmp/zapret2-check.XXXXXX');
	if (!tmp.ok || !wr(tmp.out, s, 0600, true)) { if (tmp.ok) unlink(tmp.out); return { error: 'cannot write a temporary file' }; }
	let TMP = tmp.out, r = run(`sh -n ${TMP}`), res = null;
	if (!r.ok) res = fail(replace(r.out, TMP, 'config'), /line (\d+)/);
	else {
		r = run(`timeout 10 sh -c '${CHECK}' sh ${TMP}`);
		if (!r.ok) {
			let ls = filter(split(r.out, '\n'), (l) => trim(l) != '' && !match(l, /github version/));
			let err = join('\n', slice(ls, -4)), name = match(err, /(--|option: ?)([A-Za-z0-9][A-Za-z0-9_-]*)/)?.[2];
			res = { error: err || 'option check failed' };
			if (name) {
				let n = 0;
				for (let l in split(s, '\n')) { n++; if (index(l, '--' + name) >= 0) { res.line = n; break; } }
			}
		}
	}
	unlink(TMP);
	return res;
}

const methods = {
	status: {
		call: function() {
			let ps = pids(), pi = procinfo(ps);
			return { running: length(ps) > 0, enabled: isenabled(readfile(CONF)), version: version(), uptime_s: pi.uptime_s, rss_kb: pi.rss_kb, packets: packets() };
		}
	},

	config: {
		call: function() {
			let s = readfile(CONF);
			return s == null ? { error: 'cannot read ' + CONF } : { content: s };
		}
	},

	service: {
		args: { action: 'start' },
		call: function(req) {
			let a = req.args?.action;
			if (a != 'start' && a != 'stop' && a != 'restart') return { ok: false, error: 'bad action' };
			// detached: the init script must not block rpcd; the page re-reads status
			system(`( ${INIT} ${a} </dev/null >/dev/null 2>&1 & )`);
			return { ok: true };
		}
	},

	// Checks and writes the file, restarts zapret2; if nfqws2 does not stay up, the old file goes back.
	// rpcd runs ucode calls one at a time, so a second save or a service call waits for this one.
	save: {
		args: { content: '', base: '' },
		call: function(req) {
			let s = req.args?.content, base = req.args?.base;
			if (type(s) != 'string' || length(s) > MAX || index(s, '\0') >= 0) return { ok: false, error: 'bad content' };
			let old = readfile(CONF);
			if (old == null) return { ok: false, error: 'cannot read ' + CONF };
			// base is the file as the editor loaded it: another save in between must not be lost
			if (type(base) == 'string' && base != old) return { ok: false, error: 'the file changed on the router since this page loaded. Copy your edits, then reload the page.' };
			if (s == old) return { ok: true, restarted: false };
			let bad = check(s);
			if (bad) return { ok: false, ...bad };
			if (!put(s)) return { ok: false, error: 'cannot write ' + CONF };
			// a stopped service stays stopped; the file is used on its next start
			let before = pids();
			if (!length(before)) return { ok: true, restarted: false };
			run(INIT + ' restart');
			if (!isenabled(s)) return { ok: true, restarted: true, running: length(pids()) > 0 };
			if (healthy(before)) return { ok: true, restarted: true, running: true };
			// the failed nfqws2 may still be respawning; any stable one counts after the restore
			let back = put(old);
			run(INIT + ' restart');
			return { ok: false, error: 'nfqws2 did not stay up with this config', restored: back && healthy([]) };
		}
	}
};

return { zapret2: methods };
