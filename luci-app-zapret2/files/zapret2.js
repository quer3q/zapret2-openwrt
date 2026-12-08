'use strict';
'require view';
'require rpc';
'require poll';
'require ui';
'require dom';

var CONF = '/etc/zapret2/config';

var callStatus = rpc.declare({ object: 'zapret2', method: 'status' });
var callConfig = rpc.declare({ object: 'zapret2', method: 'config' });
var callService = rpc.declare({ object: 'zapret2', method: 'service', params: [ 'action' ] });
var callSave = rpc.declare({ object: 'zapret2', method: 'save', params: [ 'content', 'base' ] });

function css() {
	if (!document.querySelector('link[data-zapret2]'))
		// ?v= changes with each package, so an upgrade skips the cached copy
		document.head.appendChild(E('link', { rel: 'stylesheet', href: L.resource('zapret2/zapret2.css') + '?v=@VERSION@', 'data-zapret2': '1' }));
}

function uptime(s) {
	if (s == null) return '?';
	var d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
	return d ? d + ' d ' + h + ' h' : h ? h + ' h ' + m + ' min' : m + ' min';
}

function muted(t) { return E('span', { 'class': 'muted' }, [ t ]); }
function num(n) { return n.toLocaleString('en'); }

function bytes(b) {
	if (b < 1024) return b + ' B';
	if (b < 1048576) return Math.round(b / 1024) + ' KB';
	if (b < 1073741824) return (b / 1048576).toFixed(1) + ' MB';
	return (b / 1073741824).toFixed(1) + ' GB';
}

// one table cell: packets with bytes under them; muted none when the rule has no counter
function cell(c) {
	return E('td', c ? [ num(c.packets), E('small', [ bytes(c.bytes) ]) ] : [ muted(_('none')) ]);
}

// Every action asks first; Cancel has focus, so Enter or Esc never runs it by accident.
function confirm(title, text, label, danger, fn) {
	var no = E('button', { 'class': 'btn cbi-button', 'click': ui.hideModal }, [ _('Cancel') ]);
	ui.showModal(title, [
		E('p', [ text ]),
		E('div', { 'class': 'right' }, [ no, ' ',
			E('button', { 'class': 'btn cbi-button ' + (danger ? 'cbi-button-negative' : 'cbi-button-action'),
				'click': ui.createHandlerFn(this, function() { ui.hideModal(); return fn(); }) }, [ label ]) ])
	]);
	no.focus();
}

// Shell highlighter over the whole text, since NFQWS2_OPT is one string across lines.
function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
// shortcut: no backslash escapes inside quotes; fine for zapret2's config
function scan(s) {
	var t = [], i = 0, j, m, bol = true;
	function add(c, x) { t.push([c, x]); }
	while (i < s.length) {
		var c = s[i];
		if (c == '#' && (i == 0 || /\s/.test(s[i - 1]))) {
			j = s.indexOf('\n', i); j = j < 0 ? s.length : j; add('com', s.slice(i, j)); i = j; continue;
		}
		if (c == '"' || c == "'") {
			j = s.indexOf(c, i + 1);
			// remember where an unclosed quote opens: sh -n reports the end of the file instead
			if (j < 0) { t.open = s.slice(0, i).split('\n').length; j = s.length; } else j++;
			// options inside the string stand out from their values
			s.slice(i, j).split(/(--[A-Za-z0-9-]+)/).forEach(function(p, k) { if (p) add(k % 2 ? 'sec' : 'str', p); });
			i = j; bol = false; continue;
		}
		if (bol && (m = s.slice(i).match(/^[A-Za-z_]\w*(?==)/))) { add('key', m[0]); i += m[0].length; bol = false; continue; }
		if ((m = s.slice(i).match(/^(0x[0-9A-Fa-f]+|\d+)\b/)) && !/\w/.test(s[i - 1] || '')) { add('num', m[0]); i += m[0].length; bol = false; continue; }
		if (c == '\n') bol = true; else if (!/[ \t]/.test(c)) bol = false;
		add('', c); i++;
	}
	return t;
}
// HTML split per line, so the error underline and the gutter match the text's lines
function lines(s) {
	return scan(s).map(function(x) {
		return x[0] ? x[1].split('\n').map(function(p) { return '<span class="t-' + x[0] + '">' + esc(p) + '</span>'; }).join('\n') : esc(x[1]);
	}).join('').split('\n');
}

return view.extend({
	load: function() {
		css();
		// config needs write access
		return Promise.all([ callStatus().catch(function() { return null; }), callConfig().catch(function(e) { return { error: e.message }; }) ]);
	},

	render: function(data) {
		var st = data[0], cfg = data[1] || {}, saved = cfg.content || '', errLine = 0;

		var pill = E('span', { 'class': 'pill wait' }, [ _('Checking') ]);
		var vVer = E('dd'), vUp = E('dd'), vMem = E('dd'), vPk = E('dd');
		var bStop = E('button', { 'type': 'button', 'class': 'danger' }, [ _('Stop') ]);
		var bStart = E('button', { 'type': 'button', 'class': 'primary', 'hidden': '' }, [ _('Start') ]);
		var bRestart = E('button', { 'type': 'button' }, [ _('Restart') ]);
		var offNote = E('p', { 'class': 'note', 'hidden': '' }, [ E('code', [ 'NFQWS2_ENABLE=0' ]),
			' ' + _('in the config below, so zapret2 does not start. Set it to 1 and save.') ]);
		var pkBody = E('tbody'), pkTable = E('table', [
			E('thead', [ E('tr', [ E('th', { 'scope': 'col' }, [ E('span', { 'class': 'visually-hidden' }, [ _('Protocol') ]) ]),
				E('th', { 'scope': 'col' }, [ _('Sent') ]), E('th', { 'scope': 'col' }, [ _('Replies') ]) ]) ]), pkBody ]);
		var pkCap = E('p');

		function pkRow(name, r) {
			var p = r.ports || [];
			return E('tr', [
				E('th', { 'scope': 'row' }, [ name, p.length ? E('small', [ (p.length == 1 ? _('port') : _('ports')) + ' ' + p.join(', ') ]) : '' ]),
				cell(r.sent), cell(r.replies) ]);
		}

		function show(s) {
			var run = s && s.running, pk = (s && s.packets) || {}, rows = [];
			pill.className = 'pill' + (!s ? ' wait' : run ? '' : ' off');
			pill.textContent = !s ? _('No answer') : run ? _('Running') : _('Stopped');
			dom.content(vVer, (s && s.version) || '?');
			dom.content(vUp, run ? uptime(s.uptime_s) : muted(_('none')));
			dom.content(vMem, run && s.rss_kb != null ? (s.rss_kb / 1024).toFixed(1) + ' MB' : muted(_('none')));
			dom.content(vPk, run && pk.total != null ? num(pk.total) : muted(_('none')));
			bStop.hidden = !run;
			bStart.hidden = run || !s;
			bStart.disabled = !!s && s.enabled === false;
			bRestart.disabled = !run;
			offNote.hidden = !s || s.enabled !== false;

			if (pk.tcp) rows.push(pkRow('TCP', pk.tcp));
			if (pk.udp) rows.push(pkRow('UDP', pk.udp));
			pkTable.hidden = !(run && pk.table);
			dom.content(pkBody, rows);
			pkCap.textContent = !run ? _('No counters while zapret2 is stopped.')
				: !pk.table ? _('The zapret2 firewall table is missing.')
				: pk.total != null ? ''
				: _('The queue rules have no counters.');
		}
		function refresh() { return callStatus().then(show, function() { show(null); }); }

		function act(btn, action) {
			btn.setAttribute('aria-busy', 'true');
			btn.disabled = true;
			return callService(action).then(function(r) {
				if (!r || !r.ok) ui.addNotification(null, E('p', [ _('zapret2 %s failed: %s').format(action, (r && r.error) || '?') ]), 'danger');
				// the init script runs detached; give it a moment before reading status
				return new Promise(function(ok) { setTimeout(ok, 1500); });
			}).finally(function() { btn.removeAttribute('aria-busy'); btn.disabled = false; }).then(refresh);
		}

		bStop.addEventListener('click', function() {
			confirm(_('Stop zapret2?'), _('nfqws2 stops and its firewall rules are removed. Traffic goes out without DPI bypass until you start it again.'),
				_('Stop zapret2'), true, function() { return act(bStop, 'stop'); });
		});
		bStart.addEventListener('click', function() {
			confirm(_('Start zapret2?'), _('nfqws2 starts with %s and the firewall rules are added.').format(CONF),
				_('Start zapret2'), false, function() { return act(bStart, 'start'); });
		});
		bRestart.addEventListener('click', function() {
			confirm(_('Restart zapret2?'), _('nfqws2 restarts and the firewall rules are rebuilt. Connections opening right now may fail once. Packet counters start from zero.'),
				_('Restart zapret2'), false, function() { return act(bRestart, 'restart'); });
		});

		// editor
		var src = E('textarea', { 'spellcheck': 'false', 'autocomplete': 'off', 'autocapitalize': 'off', 'wrap': 'off', 'aria-label': 'zapret2 config' });
		var hl = E('pre', { 'aria-hidden': 'true' }), gut = E('pre', { 'class': 'gutter', 'aria-hidden': 'true' });
		var msg = E('p', { 'class': 'msg', 'role': 'status' }), why = E('pre', { 'class': 'why', 'hidden': '' });
		var bRevert = E('button', { 'type': 'button', 'disabled': '' }, [ _('Discard') ]);
		var bSave = E('button', { 'type': 'button', 'class': 'primary', 'disabled': '' }, [ _('Save') ]);
		src.value = saved;

		function paint() {
			var ls = lines(src.value);
			hl.innerHTML = ls.map(function(l, i) { return i + 1 == errLine ? '<span class="t-err">' + l + '</span>' : l; }).join('\n') + '\n';
			gut.textContent = ls.map(function(_, i) { return i + 1; }).join('\n');
		}
		function note(cls, text, detail) {
			msg.className = 'msg' + (cls ? ' ' + cls : '');
			msg.textContent = text;
			why.textContent = detail || '';
			why.hidden = !detail;
		}
		function dirty() {
			var d = src.value != saved;
			bSave.disabled = bRevert.disabled = !d;
			if (!errLine) note(d ? 'dirty' : '', d ? _('Unsaved changes.') : _('No changes.'));
		}

		src.addEventListener('input', function() { errLine = 0; paint(); dirty(); });
		src.addEventListener('keydown', function(e) {
			if (e.key == 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); document.execCommand('insertText', false, '\t'); }
			if ((e.metaKey || e.ctrlKey) && e.key == 's') { e.preventDefault(); if (!bSave.disabled) bSave.click(); }
		});
		bRevert.addEventListener('click', function() {
			confirm(_('Discard changes?'), _('The editor goes back to the file as it is on the router. Your edits are lost.'),
				_('Discard'), true, function() {
					// re-read: after a refused stale save, the router's file is newer than the page's copy
					return callConfig().catch(function() { return null; }).then(function(c) {
						if (c && c.content != null) saved = c.content;
						src.value = saved; errLine = 0; paint(); dirty();
					});
				});
		});
		bSave.addEventListener('click', function() {
			confirm(_('Save and restart zapret2?'), _('The file is checked, written to %s, and zapret2 restarts. Connections opening right now may fail once. If nfqws2 does not stay up, the old file is put back.').format(CONF),
				_('Save and restart'), false, doSave);
		});

		function doSave() {
			var text = src.value;
			bSave.setAttribute('aria-busy', 'true');
			bSave.disabled = bRevert.disabled = true;
			note('', _('Saving and restarting zapret2...'));
			return callSave(text, saved).then(function(r) {
				if (r && r.ok) {
					saved = text;
					errLine = 0;
					paint();
					dirty();
					note('good', !r.restarted ? _('Saved. zapret2 is stopped; it uses the new config when it starts.')
						: r.running ? _('Saved. zapret2 restarted with the new config.') : _('Saved. zapret2 is off in this config and stopped.'));
				} else {
					var err = (r && r.error) || '?';
					errLine = (r && r.line) ? (/unterminated/.test(err) && scan(text).open) || +r.line : 0;
					paint();
					bSave.disabled = bRevert.disabled = false;
					note('bad', errLine ? _('Not saved: the file did not pass the check. zapret2 still runs the old config.')
						: !r || r.restored == null ? _('Not saved: ') + err
						: r.restored ? _('Not saved: nfqws2 did not stay up with this config. The old file is back and zapret2 runs it.')
						: _('Not saved: nfqws2 did not stay up with this config, and the old file did not start either. Check the router.'),
						errLine || r.restored != null ? err : null);
				}
			}, function(e) {
				bSave.disabled = bRevert.disabled = false;
				note('bad', _('Save failed: %s').format(e.message));
			}).finally(function() { bSave.removeAttribute('aria-busy'); refresh(); });
		}

		paint();
		if (cfg.content == null) {
			src.disabled = true;
			note('bad', (cfg.error || _('Cannot read %s.').format(CONF)));
		}
		else dirty();
		show(st);
		poll.add(refresh, 5);

		return E('div', { 'class': 'zapret2-ui' }, [
			E('section', { 'class': 'group', 'aria-labelledby': 'zapret2-st' }, [
				E('h3', { 'id': 'zapret2-st' }, [ _('Status') ]),
				E('div', { 'class': 'status' }, [
					E('dl', { 'class': 'stats' }, [
						E('div', [ E('dt', { 'class': 'visually-hidden' }, [ _('State') ]), E('dd', [ pill ]) ]),
						E('div', [ E('dt', [ _('Version') ]), vVer ]),
						E('div', [ E('dt', [ _('Uptime') ]), vUp ]),
						E('div', [ E('dt', [ _('Memory') ]), vMem ]),
						E('div', [ E('dt', [ _('Packets') ]), vPk ])
					]),
					E('div', { 'class': 'btns' }, [ bStop, bStart, bRestart ])
				]),
				offNote
			]),
			E('section', { 'class': 'group', 'aria-labelledby': 'zapret2-pk' }, [
				E('h3', { 'id': 'zapret2-pk' }, [ _('Packets') ]),
				E('div', { 'class': 'pk' }, [ pkTable, pkCap ])
			]),
			E('section', { 'class': 'group', 'aria-labelledby': 'zapret2-cf' }, [
				E('h3', { 'id': 'zapret2-cf' }, [ _('Config') ]),
				E('div', { 'class': 'ed-head' }, [
					E('p', [ E('code', [ CONF ]), '. ', _('Save checks the file, writes it and restarts zapret2.') ]),
					E('a', { 'href': 'https://github.com/bol-van/zapret2/blob/master/config.default', 'target': '_blank', 'rel': 'noreferrer' }, [ _('All options') ])
				]),
				E('div', { 'class': 'editor' }, [ gut, E('div', { 'class': 'code' }, [ hl, src ]) ]),
				E('div', { 'class': 'ed-foot' }, [ E('div', { 'class': 'msgs' }, [ msg, why ]), E('div', { 'class': 'btns' }, [ bRevert, bSave ]) ])
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
