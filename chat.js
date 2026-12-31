/* NAGeo team chat. One script, loaded by the hub and every hub site except Video Calls. */
(function () {
  'use strict';
  // Inside the hub's viewer (or any frame) the outer page already shows the chat.
  if (window.top !== window.self || window.name === 'nageoMini' || window.NageoChat) return;

  var ROLES = { owner: 'Owners', hr: 'HR', install_manager: 'Install manager', service_manager: 'Service manager' };
  var URL_ = 'https://hpgwwegjsxyxovdattoc.supabase.co';
  var KEY = 'sb_publishable_D2PqYQoJjZ8koEM9NPvmeg_KB_Wa66H';
  var SW = '/nageo-hub/chat-sw.js';
  var ALL = 'all';

  var sb, me = null, rooms = [], form = null, iAmAdmin = false, people = [], names = {}, unread = {}, hits = {}, audience = [], current = null, msgs = [], lastId = 0, channel = null, timer = null;
  var seen = {}, pending = null, links = {}, files = { allowed: false, unlocked: false }, customers = null, lastPick = null, root, host, ui = {}, audio = null;

  /* ---------- sign-in: reuse the page's own client so there is only one ---------- */
  function cookie(k) { var out = '', i = 0, m; while ((m = document.cookie.match(new RegExp('(?:^|; )nageo_s_' + i + '=([^;]*)')))) { out += decodeURIComponent(m[1]); i++; } return i ? out : null; }
  var storage = {
    getItem: function (k) { var v = null; try { v = localStorage.getItem(k) || null; } catch (e) {} if (!v) v = cookie(k); if (!v) try { v = sessionStorage.getItem(k); } catch (e) {} return v; },
    setItem: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    removeItem: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  function pageClient() {
    try { if (typeof sbClient !== 'undefined' && sbClient && sbClient.auth) return sbClient; } catch (e) {}
    try { var g = (0, eval)('typeof sb !== "undefined" ? sb : null'); if (g && g.auth) return g; } catch (e) {}
    return null;
  }
  function makeClient() {
    return pageClient() || window.supabase.createClient(URL_, KEY, { auth: { storage: storage, storageKey: 'nageo-sess', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
  }

  /* ---------- sound ---------- */
  function unlockAudio() {
    try {
      var C = window.AudioContext || window.webkitAudioContext; if (!C) return;
      if (!audio) audio = new C();
      if (audio.state !== 'running') audio.resume();
    } catch (e) {}
  }
  document.addEventListener('pointerdown', unlockAudio, true);
  document.addEventListener('keydown', unlockAudio, true);
  function soundOn() { try { return localStorage.getItem('nageo-chat-sound') !== 'off'; } catch (e) { return true; } }
  function beep() {
    if (!audio || audio.state !== 'running') return;
    // A four-note rising chime, about a second and a half: [pitch, start, length, loudness].
    [[784, 0, 0.22, 0.3], [1047, 0.15, 0.22, 0.3], [1319, 0.30, 0.3, 0.3], [1568, 0.56, 0.95, 0.34]].forEach(function (n) {
      [[1, 1], [2, 0.25]].forEach(function (h) {          // the quiet octave above gives it a bell tone
        var o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + n[1];
        o.type = 'sine'; o.frequency.value = n[0] * h[0];
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(n[3] * h[1], t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + n[2]);
        o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + n[2] + 0.05);
      });
    });
  }
  // A burst of messages chimes once, then stays quiet for 15 seconds. Shared by every open NAGeo tab.
  var QUIET = 15000, chimed = 0;
  function chime() {
    var now = Date.now();
    try { chimed = Math.max(chimed, +localStorage.getItem('nageo-chat-chimed') || 0); } catch (e) {}
    if (now - chimed < QUIET) return;
    chimed = now;
    try { localStorage.setItem('nageo-chat-chimed', now); } catch (e) {}
    beep();
  }
  // With several NAGeo tabs open, only one of them pings for a given message.
  function pingOnce(id) {
    if (!soundOn() || !audio || audio.state !== 'running') return;
    if (!navigator.locks) return chime();
    navigator.locks.request('nageo-ping-' + id, { ifAvailable: true }, function (lock) {
      if (!lock) return;
      chime();
      return new Promise(function (r) { setTimeout(r, 4000); });
    });
  }

  /* ---------- screen ---------- */
  var CSS = [
    ':host{all:initial}',
    '*{box-sizing:border-box;margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}',
    '.fab{position:fixed;right:18px;bottom:calc(18px + env(safe-area-inset-bottom));width:56px;height:56px;border-radius:50%;border:0;background:#2e7d32;color:#fff;font-size:24px;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.35);z-index:8000}',
    '.badge{display:inline-block;min-width:20px;padding:2px 6px;border-radius:999px;background:#e53935;color:#fff;font-size:12px;font-weight:700;line-height:16px;text-align:center}',
    '.fab .badge{position:absolute;top:-4px;right:-4px}',
    '.panel{position:fixed;right:18px;bottom:calc(84px + env(safe-area-inset-bottom));width:360px;height:min(540px,calc(100vh - 110px));display:none;flex-direction:column;background:#0d1f38;color:#f4f7fc;border:1px solid rgba(255,255,255,.14);border-radius:16px;box-shadow:0 18px 50px rgba(0,0,0,.45);overflow:hidden;z-index:8001}',
    '.panel.open{display:flex}',
    '.hdr{display:flex;align-items:center;gap:8px;padding:12px 14px;background:#123055;font-weight:700;font-size:15px}',
    '.hdr span{flex:1}',
    '.ib{background:none;border:0;color:#f4f7fc;font-size:18px;cursor:pointer;padding:2px 8px;border-radius:8px}',
    '.ib:hover{background:rgba(255,255,255,.12)}',
    '.body{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:8px}',
    '.row{display:flex;align-items:center;gap:10px;width:100%;padding:12px 10px;background:none;border:0;border-bottom:1px solid rgba(255,255,255,.07);color:#f4f7fc;font-size:15px;text-align:left;cursor:pointer}',
    '.row:hover{background:rgba(255,255,255,.07)}',
    '.row span:first-child{flex:1}',
    '.note{margin:4px 2px 10px;padding:10px;border-radius:10px;background:rgba(255,193,7,.14);font-size:13px;line-height:1.4}',
    '.btn{margin-top:8px;padding:8px 12px;border:0;border-radius:8px;background:#2e7d32;color:#fff;font-size:13px;font-weight:600;cursor:pointer}',
    '.tools{display:flex;gap:8px;padding:8px 10px;border-top:1px solid rgba(255,255,255,.1)}',
    '.tools .btn{margin:0;background:rgba(255,255,255,.1)}',
    '.msg{max-width:82%;margin:6px 0;padding:8px 11px;border-radius:12px;background:rgba(255,255,255,.09);font-size:14px;line-height:1.4;white-space:pre-wrap;overflow-wrap:anywhere}',
    '.msg.mine{margin-left:auto;background:#2e7d32}',
    '.msg.tagged{border-left:4px solid #e53935}',
    '.badge.quiet{background:rgba(255,255,255,.18)}',
    '.tags{max-height:180px;overflow-y:auto;border-top:1px solid rgba(255,255,255,.12)}',
    '.meta{font-size:11px;opacity:.65;margin-bottom:2px}',
    '.send{display:flex;gap:8px;padding:10px;border-top:1px solid rgba(255,255,255,.1)}',
    'textarea{flex:1;resize:none;height:42px;padding:10px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#fff;font-size:16px}',
    '.send .btn{margin:0}',
    '.sec{display:flex;align-items:center;justify-content:space-between;padding:14px 10px 4px;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;opacity:.7}',
    '.sec .ib{font-size:12px;letter-spacing:0;text-transform:none;background:rgba(255,255,255,.1)}',
    '.field{width:100%;padding:10px;margin:4px 0 8px;border-radius:10px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#fff;font-size:16px}',
    '.pick{display:flex;align-items:center;gap:10px;padding:9px 6px;font-size:15px;cursor:pointer}',
    '.pick input{width:18px;height:18px}',
    '.btn.gray{background:rgba(255,255,255,.14)}',
    '.photo{display:block;max-width:100%;max-height:220px;border-radius:8px;margin-top:4px;cursor:zoom-in}',
    '.chip{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 10px 0;font-size:13px}',
    '.doc{display:block;margin-top:4px;padding:8px 10px;border-radius:8px;background:rgba(0,0,0,.25);color:#fff;text-decoration:none;word-break:break-all}',
    '.chip .doc,.tile .doc{margin:0;font-size:12px}',
    '.tile .doc{height:92px;overflow:hidden;padding-top:30px}',
    '.chip img{height:48px;border-radius:6px}',
    '.viewer{position:fixed;inset:0;z-index:8002;background:rgba(0,0,0,.92);display:flex;align-items:center;justify-content:center;cursor:zoom-out}',
    '.viewer img{max-width:96%;max-height:92%}',
    '.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;padding:4px}',
    '.tile{position:relative;cursor:pointer}',
    '.tile .photo{width:100%;height:92px;object-fit:cover;margin:0;cursor:pointer}',
    '.tile input{position:absolute;top:6px;left:6px;width:20px;height:20px}',
    'select.field option{color:#000;background:#fff}',
    '.btn:disabled{opacity:.45;cursor:default}',
    '.err{color:#ffab91;font-size:12px;padding:0 12px 8px}',
    '@media (max-width:520px){.panel{inset:0;width:auto;height:auto;border-radius:0;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}}',
    '@media print{.fab,.panel{display:none!important}}'
  ].join('');

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function button(cls, text, fn, label) { var b = el('button', cls, text); b.type = 'button'; b.onclick = fn; if (label) { b.title = label; b.setAttribute('aria-label', label); } return b; }
  function badge(n) { return el('span', 'badge', n > 99 ? '99+' : String(n)); }

  function build() {
    host = el('div'); host.id = 'nageo-chat'; document.body.appendChild(host);
    root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', null, CSS));
    ui.fab = button('fab', '💬', toggle, 'Team chat');
    ui.panel = el('div', 'panel');
    var hdr = el('div', 'hdr');
    ui.back = button('ib', '←', function () {
      if (form && form.type !== 'new') { form = null; return openThread(current); }
      form = null; current = null; render(); refresh();
    }, 'Back');
    ui.more = button('ib', '⋯', function () { form = { type: 'info' }; render(); }, 'Room options');
    ui.title = el('span', null, 'Team chat');
    hdr.append(ui.back, ui.title, ui.more, button('ib', '✕', toggle, 'Close chat'));
    ui.body = el('div', 'body');
    ui.err = el('div', 'err');
    ui.send = el('div', 'send');
    ui.input = el('textarea'); ui.input.placeholder = 'Message…'; ui.input.maxLength = 4000;
    ui.tags = el('div', 'tags'); ui.tags.style.display = 'none';
    ui.input.oninput = ui.input.onclick = suggest;
    ui.input.onkeydown = function (e) {
      if (ui.tags.style.display !== 'none') {
        if (e.key === 'Escape') { e.preventDefault(); ui.tags.style.display = 'none'; return; }
        if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) { e.preventDefault(); ui.tags.firstChild.click(); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    };
    ui.sendBtn = button('btn', 'Send', send);
    ui.input.onpaste = function (e) {
      var f = Array.prototype.filter.call((e.clipboardData || {}).files || [], function (x) { return true; });
      if (f.length) { e.preventDefault(); attach(f); }
    };
    ui.file = document.createElement('input'); ui.file.type = 'file'; ui.file.multiple = true; ui.file.style.display = 'none';
    ui.file.onchange = function () { attach(Array.prototype.slice.call(ui.file.files)); ui.file.value = ''; };
    ui.send.append(button('ib', '📎', function () { ui.file.click(); }, 'Add a photo or file'), ui.file, ui.input, ui.sendBtn);
    ui.chip = el('div', 'chip');
    ui.panel.addEventListener('dragover', function (e) { e.preventDefault(); });
    ui.panel.addEventListener('drop', function (e) {
      e.preventDefault();
      if (current && !form) attach(Array.prototype.slice.call(e.dataTransfer.files));
    });
    ui.tools = el('div', 'tools');
    ui.sound = button('btn', '', function () { try { localStorage.setItem('nageo-chat-sound', soundOn() ? 'off' : 'on'); } catch (e) {} render(); });
    ui.tools.append(ui.sound, button('btn', 'Test ping', function () { unlockAudio(); setTimeout(beep, 60); testPop(); }));
    ui.panel.append(hdr, ui.body, ui.err, ui.chip, ui.tags, ui.send, ui.tools);
    // Typing in the chat must not trigger the page's own keyboard shortcuts.
    ['keydown', 'keyup', 'keypress'].forEach(function (t) { root.addEventListener(t, function (e) { e.stopPropagation(); }); });
    root.append(ui.fab, ui.panel);
  }
  function destroy() {
    if (host) host.remove();
    dropPending(); links = {}; customers = null; lastPick = null; files = { allowed: false, unlocked: false }; host = null; me = null; rooms = []; form = null; current = null; msgs = []; lastId = 0; seen = {}; unread = {}; hits = {}; audience = [];
    if (channel) { sb.removeChannel(channel); channel = null; }
    clearInterval(timer);
  }

  function isOpen() { return !!host && ui.panel.classList.contains('open'); }
  function toggle() {
    ui.panel.classList.toggle('open');
    if (!isOpen()) return;
    if (form) return;
    if (current) markRead(current);
    render(); refresh();
  }
  // The red number on the bubble counts only direct messages and tags.
  function total() { return Object.keys(hits).reduce(function (a, k) { return a + hits[k]; }, 0); }
  function isHit(m) { return m.recipient === me.id || (m.mentions || []).indexOf(me.id) > -1; }

  function roomOf(t) { return t && t.indexOf('r:') === 0 ? rooms.filter(function (r) { return r.id === t.slice(2); })[0] : null; }
  function label(t) {
    if (t === ALL) return 'Everyone';
    if (t.indexOf('r:') === 0) { var r = roomOf(t); return r ? (r.kind === 'room' ? mark(r) : '') + r.name : 'Chat'; }
    return names[t] || 'Chat';
  }
  function mark(r) { return r.restricted ? '🔒 ' : '# '; }
  function canManage(r) { return r && (iAmAdmin || r.created_by === me.id); }
  function showBadge() { ui.fab.textContent = '💬'; if (total()) ui.fab.appendChild(badge(total())); }

  function render() {
    if (!host) return;
    showBadge();
    var r = roomOf(current), thread = current && !form;
    ui.back.style.display = current || form ? '' : 'none';
    ui.more.style.display = thread && r && (r.kind === 'group' || canManage(r)) ? '' : 'none';
    ui.title.textContent = form && /^save/.test(form.type) ? 'Save to Files' : form && form.type === 'new' ? (form.kind === 'room' ? 'New room' : 'New group chat') : !current ? 'Team chat' : label(current);
    ui.send.style.display = thread ? '' : 'none';
    if (!thread) ui.tags.style.display = 'none';
    showPending();
    ui.tools.style.display = current || form ? 'none' : '';
    ui.sound.textContent = soundOn() ? '🔔 Sound on' : '🔕 Sound off';
    ui.err.textContent = '';
    ui.body.textContent = '';
    if (form) return form.type === 'new' ? renderNew() : form.type === 'save' ? renderSave() : form.type === 'saved' ? renderSaved() : renderInfo();
    if (!current) return renderList();
    msgs.forEach(function (m) {
      var mine = m.sender === me.id, d = el('div', 'msg' + (mine ? ' mine' : '') + ((m.mentions || []).indexOf(me.id) > -1 ? ' tagged' : ''));
      var when = new Date(m.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      d.append(el('div', 'meta', (mine ? 'You' : names[m.sender] || 'Former teammate') + ' · ' + when));
      if (m.photo) {
        d.appendChild(m.file_name ? fileView(m) : photoView(m.photo));
        if (files.allowed) d.appendChild(button('btn gray', 'Save to Files', function () { openSave(m); }));
      }
      if (m.body) d.appendChild(bodyView(m));
      ui.body.appendChild(d);
    });
    if (!msgs.length) ui.body.appendChild(el('div', 'note', 'No messages yet.'));
    ui.body.scrollTop = ui.body.scrollHeight;
  }

  function row(t, text) {
    var b = button('row', null, function () { openThread(t); });
    b.appendChild(el('span', null, text));
    if (hits[t]) b.appendChild(badge(hits[t]));
    else if (unread[t]) { var g = badge(unread[t]); g.className = 'badge quiet'; b.appendChild(g); }
    ui.body.appendChild(b);
  }
  function section(title, kind) {
    var h = el('div', 'sec'); h.appendChild(el('span', null, title));
    if (kind) h.appendChild(button('ib', kind === 'room' ? '+ New room' : '+ New group', function () { form = { type: 'new', kind: kind }; render(); }));
    ui.body.appendChild(h);
  }
  function renderList() {
    notifyBanner();
    section('Rooms', 'room');
    row(ALL, '# Everyone');
    rooms.filter(function (r) { return r.kind === 'room'; }).forEach(function (r) { row('r:' + r.id, mark(r) + r.name); });
    section('Group chats', 'group');
    rooms.filter(function (r) { return r.kind === 'group'; }).forEach(function (r) { row('r:' + r.id, '👥 ' + r.name); });
    section('Direct messages');
    people.filter(function (p) { return p.user_id !== me.id; }).forEach(function (p) { row(p.user_id, p.full_name); });
  }

  function pickers(skip) {
    return people.filter(function (p) { return p.user_id !== me.id && !skip[p.user_id]; }).map(function (p) {
      var l = el('label', 'pick'), i = document.createElement('input'); i.type = 'checkbox'; i.value = p.user_id;
      l.append(i, el('span', null, p.full_name)); ui.body.appendChild(l); return i;
    });
  }
  // A switch for "only certain people", with the roles and people under it.
  function accessPicker(on, inside, roles) {
    var l = el('label', 'pick'), sw = document.createElement('input'); sw.type = 'checkbox'; sw.checked = on;
    l.append(sw, el('span', null, 'Only certain people can see this room'));
    ui.body.appendChild(l);
    var start = ui.body.childNodes.length;
    ui.body.appendChild(el('div', 'sec', 'By role'));
    var roleBoxes = Object.keys(ROLES).map(function (k) {
      var row = el('label', 'pick'), i = document.createElement('input'); i.type = 'checkbox'; i.value = k; i.checked = roles.indexOf(k) > -1;
      row.append(i, el('span', null, ROLES[k])); ui.body.appendChild(row); return i;
    });
    ui.body.appendChild(el('div', 'sec', 'By person'));
    var boxes = pickers({});
    boxes.forEach(function (b) { b.checked = !!inside[b.value]; });
    var list = Array.prototype.slice.call(ui.body.childNodes, start);
    var show = function () { list.forEach(function (n) { n.style.display = sw.checked ? '' : 'none'; }); };
    sw.onchange = show; show();
    return {
      on: function () { return sw.checked; },
      members: function () { return sw.checked ? picked(boxes) : []; },
      roles: function () { return sw.checked ? picked(roleBoxes) : []; }
    };
  }
  function picked(boxes) { return boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.value; }); }
  async function act(btn, name, args) {
    btn.disabled = true; ui.err.textContent = '';
    var r = await sb.rpc(name, args);
    btn.disabled = false;
    if (r.error) { ui.err.textContent = /duplicate|unique/i.test(r.error.message) ? 'A room with that name already exists.' : 'That did not work. Check your internet and try again.'; return null; }
    await loadRooms();
    return r;
  }
  function renderNew() {
    var kind = form.kind;
    var name = el('input', 'field'); name.maxLength = 40; name.placeholder = kind === 'room' ? 'Room name, such as installs' : 'Group name';
    ui.body.append(el('div', 'note', kind === 'room' ? 'The whole team can see a room unless you limit it. Admins see every room.' : 'Only the people you pick can see a group chat.'), name);
    var access = kind === 'room' ? accessPicker(false, {}, []) : null;
    var boxes = kind === 'group' ? pickers({}) : [];
    var go = button('btn', 'Create', async function () {
      if (!name.value.trim()) { ui.err.textContent = 'Give it a name.'; return; }
      var members = access ? access.members() : picked(boxes);
      if (kind === 'group' && !members.length) { ui.err.textContent = 'Pick at least one person.'; return; }
      var r = await act(go, 'chat_create', { p_name: name.value.trim(), p_kind: kind, p_members: members, p_restricted: !!access && access.on(), p_roles: access ? access.roles() : [] });
      if (r) { form = null; openThread('r:' + r.data); }
    });
    ui.body.appendChild(go); name.focus();
  }
  async function renderInfo() {
    var r = roomOf(current), mine = form;
    if (!r) { form = null; current = null; return render(); }
    var got = await sb.from('chat_room_members').select('user_id').eq('room_id', r.id);
    if (form !== mine) return;
    if (got.error) { ui.err.textContent = 'Could not load the group.'; return; }
    ui.body.textContent = '';
    var inside = {}; got.data.forEach(function (m) { inside[m.user_id] = true; });
    if (r.kind === 'room') {
      ui.body.appendChild(el('div', 'note', 'Choose who can see ' + r.name + '. Admins see every room.'));
      var who = accessPicker(r.restricted, inside, r.roles || []);
      var keep = button('btn', 'Save', async function () {
        if (await act(keep, 'chat_set_access', { p_room: r.id, p_restricted: who.on(), p_members: who.members(), p_roles: who.roles() })) openThread('r:' + r.id);
      });
      var close = button('btn gray', 'Close this room', async function () {
        if (!confirm('Close ' + r.name + ' for everyone?')) return;
        if (await act(close, 'chat_close_room', { p_room: r.id })) { form = null; current = null; render(); }
      });
      ui.body.append(keep, el('div', null, ' '), close);
      return;
    }
    ui.body.appendChild(el('div', 'note', 'In this group: ' + got.data.map(function (m) { return names[m.user_id] || 'Former teammate'; }).join(', ')));
    if (canManage(r)) {
      // The maker or an admin ticks exactly who is in.
      var all = pickers({});
      all.forEach(function (b) { b.checked = !!inside[b.value]; });
      var set = button('btn', 'Save', async function () {
        if (await act(set, 'chat_set_access', { p_room: r.id, p_restricted: true, p_members: picked(all), p_roles: [] })) openThread('r:' + r.id);
      });
      ui.body.append(set, el('div', 'meta', 'People you add can read earlier messages.'));
    } else {
      var boxes = pickers(inside);
      if (boxes.length) {
        var add = button('btn', 'Add people', async function () {
          var members = picked(boxes);
          if (members.length && await act(add, 'chat_add_members', { p_room: r.id, p_members: members })) render();
        });
        ui.body.append(add, el('div', 'meta', 'People you add can read earlier messages.'));
      }
    }
    var leave = button('btn gray', 'Leave group', async function () {
      if (!confirm('Leave ' + r.name + '?')) return;
      if (await act(leave, 'chat_leave', { p_room: r.id })) { form = null; current = null; render(); }
    });
    ui.body.appendChild(leave);
  }

  /* ---------- photos and files ---------- */
  function sizeText(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
  // Things a browser can show open in a tab; everything else downloads under its own name.
  function fileView(m) {
    var a = el('a', 'doc', '📄 ' + m.file_name + (m.file_size != null ? ' · ' + sizeText(m.file_size) : ''));
    a.target = '_blank'; a.rel = 'noopener';
    var path = m.photo, have = links[path];
    if (have && have.until > Date.now()) a.href = have.url;
    else sb.storage.from('chat-photos').createSignedUrl(path, 3600, /\.(pdf|png|jpe?g|gif|webp|heic|mp4|mov|webm|mp3|m4a|wav)$/i.test(m.file_name) ? undefined : { download: m.file_name }).then(function (r) {
      if (r.error) { a.textContent = m.file_name + ' could not be loaded'; return; }
      links[path] = { url: r.data.signedUrl, until: Date.now() + 3000000 };
      a.href = r.data.signedUrl;
    });
    return a;
  }
  function photoView(path) {
    var img = el('img', 'photo'); img.alt = 'Photo';
    img.onload = function () { if (ui.body.scrollHeight - ui.body.scrollTop - ui.body.clientHeight < 300) ui.body.scrollTop = ui.body.scrollHeight; };
    img.onclick = function () {
      var v = el('div', 'viewer'), big = el('img'); big.src = img.src; v.appendChild(big);
      v.onclick = function () { v.remove(); }; root.appendChild(v);
    };
    // The bucket is private, so each photo needs a short-lived link.
    var have = links[path];
    if (have && have.until > Date.now()) img.src = have.url;
    else sb.storage.from('chat-photos').createSignedUrl(path, 3600).then(function (r) {
      if (r.error) { img.alt = 'Photo could not be loaded'; return; }
      links[path] = { url: r.data.signedUrl, until: Date.now() + 3000000 };
      img.src = r.data.signedUrl;
    });
    return img;
  }
  // Shrinks a phone photo before sending, which also drops its hidden location data.
  function shrink(file) {
    return new Promise(function (done, fail) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(function (b) { if (b) done(b); else fail(new Error('no image')); }, 'image/jpeg', 0.82);
      };
      img.onerror = function () { URL.revokeObjectURL(url); fail(new Error('not an image')); };
      img.src = url;
    });
  }
  async function attach(list) {
    var to = current; ui.err.textContent = '';
    for (var i = 0; i < list.length; i++) {
      var f = list[i], shot = null;
      // Ordinary photos are shrunk; anything else (or a picture this device can't read) goes as it is.
      if (/^image\/(jpe?g|png|webp|heic|heif)$/i.test(f.type)) {
        try { var blob = await shrink(f); shot = { blob: blob, url: URL.createObjectURL(blob) }; } catch (e) {}
      }
      if (current !== to) return;
      if (!shot) {
        if (f.size > 52428800) { ui.err.textContent = f.name + ' is over 50 MB, so it can\'t be sent.'; continue; }
        shot = { blob: f, name: (f.name || 'file').slice(-200) };
      }
      if (pending && pending.thread !== to) dropPending();
      if (!pending) pending = { thread: to, shots: [] };
      if (pending.shots.length >= 10) { ui.err.textContent = 'Send 10 at a time at most.'; break; }
      pending.shots.push(shot);
    }
    showPending(); ui.input.focus();
  }
  function dropPending() { if (pending) pending.shots.forEach(function (x) { if (x.url) URL.revokeObjectURL(x.url); }); pending = null; }
  // Attachments wait under the chat they were picked in, so they can't go to another one by mistake.
  function showPending() {
    ui.chip.textContent = '';
    var on = pending && pending.shots.length && !form && pending.thread === current;
    ui.chip.style.display = on ? '' : 'none';
    if (!on) return;
    pending.shots.forEach(function (x) {
      if (x.name) return ui.chip.appendChild(el('span', 'doc', '📄 ' + x.name));
      var img = el('img'); img.src = x.url; img.alt = 'Photo to send'; ui.chip.appendChild(img);
    });
    ui.chip.append(el('span', null, pending.shots.length + ' ready'), button('ib', '✕', function () { dropPending(); showPending(); }, 'Remove attachments'));
  }

  /* ---------- @tags ---------- */
  async function loadAudience(t) {
    var ids = null;
    if (t === ALL) ids = people.map(function (p) { return p.user_id; });
    else if (t.indexOf('r:') === 0) {
      var r = await sb.rpc('chat_room_people', { p_room: t.slice(2) });
      if (!r.error) ids = r.data.map(function (x) { return x.user_id; });
    }
    if (current === t) audience = (ids || []).filter(function (u) { return u !== me.id && names[u]; });
  }
  // Typing @ lists the people in this chat; picking one writes their name.
  function suggest() {
    var at = ui.input.selectionStart, m = /(^|\s)@([^@\n]{0,30})$/.exec(ui.input.value.slice(0, at));
    ui.tags.textContent = '';
    var q = m ? m[2].toLowerCase() : null;
    var hit = q === null ? [] : audience.filter(function (u) {
      var n = names[u].toLowerCase();
      return n.indexOf(q) === 0 || n.split(' ').some(function (w) { return q && w.indexOf(q) === 0; });
    }).slice(0, 6);
    hit.forEach(function (u) {
      var b = button('row', '@' + names[u], function () {
        var start = at - m[2].length - 1, word = '@' + names[u] + ' ';
        ui.input.value = ui.input.value.slice(0, start) + word + ui.input.value.slice(at);
        ui.tags.style.display = 'none'; ui.input.focus();
        ui.input.setSelectionRange(start + word.length, start + word.length);
      });
      ui.tags.appendChild(b);
    });
    ui.tags.style.display = hit.length ? '' : 'none';
  }
  // Message text with tagged names in bold.
  function bodyView(m) {
    var d = el('div'), tags = [];
    (m.mentions || []).forEach(function (u) { if (names[u]) tags.push('@' + names[u], '@' + names[u].split(' ')[0]); });
    if (!tags.length) { d.textContent = m.body; return d; }
    var re = new RegExp('(' + tags.sort(function (a, b) { return b.length - a.length; }).map(function (t) { return t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|') + ')', 'gi');
    m.body.split(re).forEach(function (part, i) { if (part) d.appendChild(i % 2 ? el('b', null, part) : document.createTextNode(part)); });
    return d;
  }

  /* ---------- save to NAGeo Files ---------- */
  function deviceUnlocked() { try { return !!localStorage.getItem('nageo_files_reg'); } catch (e) { return false; } }
  async function loadFilesStatus() {
    var r = await sb.rpc('files_status');
    if (!r.error && r.data) files = r.data;
  }
  function loadCustomers() {
    if (!customers) customers = fetch(URL_ + '/functions/v1/nageo-files-hcp-customers', { headers: { Authorization: 'Bearer ' + KEY, apikey: KEY } })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (d.error) throw new Error(d.error); return d.customers.sort(function (a, b) { return a.name.localeCompare(b.name); }); })
      .catch(function (e) { customers = null; throw e; });
    return customers;
  }
  function openSave(first) {
    var chosen = {}; chosen[first.id] = true;
    form = { type: 'save', chosen: chosen, customer: lastPick, folder: '', newName: '' };
    render();
  }
  function renderSave() {
    var f = form;
    if (!deviceUnlocked() && !files.unlocked) return renderCode(f);
    var shots = msgs.filter(function (m) { return m.photo; });
    var go = button('btn', '', function () { saveToFiles(f, go); });
    var count = function () {
      var n = shots.filter(function (m) { return f.chosen[m.id]; }).length;
      go.textContent = 'Save ' + n + (n === 1 ? ' item' : ' items'); go.disabled = !n || !f.customer;
    };
    var head = el('div', 'sec'); head.appendChild(el('span', null, 'Photos and files'));
    var grid = el('div', 'grid');
    head.appendChild(button('ib', 'Select all', function () {
      shots.forEach(function (m) { f.chosen[m.id] = true; });
      Array.prototype.forEach.call(grid.querySelectorAll('input'), function (i) { i.checked = true; });
      count();
    }));
    shots.forEach(function (m) {
      var l = el('label', 'tile'), i = document.createElement('input'); i.type = 'checkbox'; i.checked = !!f.chosen[m.id];
      i.onchange = function () { f.chosen[m.id] = i.checked; count(); };
      var img;
      if (m.file_name) img = el('div', 'doc', m.file_name);
      else { img = photoView(m.photo); img.onclick = null; }
      l.append(img, i); grid.appendChild(l);
    });
    var who = el('div'), where = el('div');
    ui.body.append(head, grid, el('div', 'sec', 'Customer'), who, where, go);
    function pickCustomer() {
      who.textContent = ''; where.textContent = '';
      if (f.customer) {
        var b = button('row', null, function () { f.customer = null; f.folder = ''; pickCustomer(); count(); });
        b.append(el('span', null, f.customer.name + '  #' + f.customer.customer_id), el('span', 'meta', 'Change'));
        who.appendChild(b); return pickFolder();
      }
      var q = el('input', 'field'); q.placeholder = 'Search name, number or address';
      var list = el('div'); who.append(q, list);
      list.textContent = 'Loading customers…';
      loadCustomers().then(function (all) {
        if (form !== f || f.customer) return;
        var find = function () {
          var t = q.value.trim().toLowerCase(); list.textContent = '';
          if (!t) return;
          all.filter(function (c) { return (c.name + ' ' + c.customer_id + ' ' + c.address).toLowerCase().indexOf(t) > -1; }).slice(0, 8).forEach(function (c) {
            var b = button('row', null, function () { f.customer = c; f.folder = ''; pickCustomer(); count(); });
            b.append(el('span', null, c.name + '  #' + c.customer_id)); list.appendChild(b);
          });
          if (!list.childNodes.length) list.textContent = 'No match.';
        };
        list.textContent = ''; q.oninput = find; find(); q.focus();
      }).catch(function () { list.textContent = 'Could not load customers. Go back and try again.'; });
    }
    async function pickFolder() {
      var c = f.customer;
      where.textContent = 'Loading folders…';
      var r = await sb.from('nageo_files_folders').select('id,parent_id,name,is_system').eq('customer_id', c.id);
      if (form !== f || f.customer !== c) return;
      where.textContent = '';
      if (r.error) { where.textContent = 'Could not load folders.'; return; }
      var byId = {}; r.data.forEach(function (x) { byId[x.id] = x; });
      // The automatic Emails folder, and anything inside it, can't take files.
      var path = function (x) { var out = [], seenIt = {}; while (x && !seenIt[x.id]) { if (x.is_system) return null; seenIt[x.id] = 1; out.unshift(x.name); x = byId[x.parent_id]; } return out.join(' / '); };
      var sel = el('select', 'field');
      var opt = function (v, t) { var o = el('option', null, t); o.value = v; sel.appendChild(o); };
      opt('', 'Main folder');
      r.data.map(function (x) { return [x.id, path(x)]; }).filter(function (x) { return x[1]; })
        .sort(function (a, b) { return a[1].localeCompare(b[1]); }).forEach(function (x) { opt(x[0], x[1]); });
      sel.value = f.folder; sel.onchange = function () { f.folder = sel.value; };
      var name = el('input', 'field'); name.maxLength = 80; name.value = f.newName; name.placeholder = 'New folder inside it (optional)';
      name.oninput = function () { f.newName = name.value; };
      where.append(el('div', 'sec', 'Folder'), sel, name);
    }
    pickCustomer(); count();
  }
  function renderSaved() {
    ui.body.append(el('div', 'note', form.text), button('btn', 'Back to chat', function () { openThread(current); }));
  }
  function renderCode(f) {
    var code = el('input', 'field'); code.placeholder = 'Files registration code';
    var go = button('btn', 'Unlock', async function () {
      go.disabled = true; ui.err.textContent = '';
      var r = await sb.from('nageo_files_settings').select('registration_code').eq('id', 1).single();
      go.disabled = false;
      if (r.error) { ui.err.textContent = 'Could not check the code. Try again.'; return; }
      if (r.data.registration_code !== code.value.trim().toUpperCase()) { ui.err.textContent = 'That code is not right.'; return; }
      try { localStorage.setItem('nageo_files_reg', 'true'); } catch (e) {}
      files.unlocked = true; await sb.rpc('files_remember_unlock');
      if (form === f) render();
    });
    ui.body.append(el('div', 'note', 'Enter the NAGeo Files code once to save things there.'), code, go);
    code.focus();
  }
  async function saveToFiles(f, go) {
    var shots = msgs.filter(function (m) { return m.photo && f.chosen[m.id]; }), c = f.customer;
    if (!shots.length || !c) return;
    go.disabled = true; ui.err.textContent = '';
    var done = 0;
    try {
      var folder = f.folder || null, newName = f.newName.trim();
      if (newName) {
        var had = await sb.from('nageo_files_folders').select('id,parent_id,name,is_system').eq('customer_id', c.id);
        if (had.error) throw had.error;
        var same = had.data.filter(function (x) { return (x.parent_id || null) === folder && !x.is_system && x.name.toLowerCase() === newName.toLowerCase(); })[0];
        if (same) folder = same.id;
        else {
          var made = await sb.from('nageo_files_folders').insert({ customer_id: c.id, parent_id: folder, name: newName }).select('id').single();
          if (made.error) throw made.error;
          folder = made.data.id;
        }
        f.folder = folder; f.newName = '';   // a retry goes into the folder just made
      }
      for (var i = 0; i < shots.length; i++) {
        var m = shots[i];
        go.textContent = 'Saving ' + (i + 1) + ' of ' + shots.length + '…';
        var got = await sb.storage.from('chat-photos').download(m.photo);
        if (got.error) throw got.error;
        var type = m.file_name ? got.data.type || 'application/octet-stream' : 'image/jpeg';
        var target = c.id + '/' + crypto.randomUUID() + (m.file_name ? extension(m.file_name) : '.jpg');
        var up = await sb.storage.from('nageo-files-documents').upload(target, got.data, { contentType: type });
        if (up.error) throw up.error;
        var d = new Date(m.created_at), two = function (n) { return (n < 10 ? '0' : '') + n; };
        var file = m.file_name || 'Chat photo ' + d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + two(d.getMinutes()) + ' ' + (names[m.sender] || 'team') + ' ' + m.id + '.jpg';
        var row = await sb.from('nageo_files_files').insert({ customer_id: c.id, folder_id: folder, name: file, size: got.data.size, mime_type: type, storage_path: target });
        if (row.error) { await sb.storage.from('nageo-files-documents').remove([target]); throw row.error; }
        f.chosen[m.id] = false; done++;       // a retry skips the ones already saved
      }
    } catch (e) {
      console.warn('save to files', e);
      if (form === f) { render(); ui.err.textContent = 'Saved ' + done + ' of ' + shots.length + '. Tap Save to try the rest again.'; }
      return;
    }
    lastPick = c;
    if (form !== f) return;
    form = { type: 'saved', text: 'Saved ' + done + (done === 1 ? ' item' : ' items') + ' to ' + c.name + '.' };
    render();
  }

  /* ---------- notifications ---------- */
  var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var installed = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  var canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  var alertsFailed = false; // allowed, but this device could not be signed up
  function notifyBanner() {
    var text = null, ask = false;
    if (isIOS && !installed) text = 'For alerts on this iPhone or iPad: open the Hub in Safari, tap Share, then Add to Home Screen. Open it from that icon and turn alerts on.';
    else if (!canPush) text = 'This browser cannot show pop-up alerts.';
    else if (Notification.permission === 'denied') text = 'Pop-up alerts are blocked. Allow notifications for this site in the browser settings.';
    else if (Notification.permission !== 'granted') { text = 'Get a pop-up when a message arrives, even when the app is closed.'; ask = true; }
    else if (alertsFailed) { text = 'Alerts are not set up on this device yet.'; ask = true; }
    if (!text) return;
    var n = el('div', 'note', text);
    if (ask) n.appendChild(button('btn', 'Turn on alerts', function () {
      Notification.requestPermission().then(function (p) { return p === 'granted' ? subscribe() : null; })
        .then(render).catch(function (e) { alertsFailed = true; render(); ui.err.textContent = 'Could not turn alerts on. Please tap Turn on alerts again.'; console.warn('chat alerts', e); });
    }));
    ui.body.appendChild(n);
  }
  function keyBytes(s) { var b = atob(s.replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, function (c) { return c.charCodeAt(0); }); }
  async function registration() {
    var reg = await navigator.serviceWorker.register(SW);
    if (!reg.active) await new Promise(function (done) {
      var w = reg.installing || reg.waiting; if (!w) return done();
      w.addEventListener('statechange', function () { if (w.state === 'activated') done(); });
    });
    return reg;
  }
  async function subscribe() {
    if (!canPush || Notification.permission !== 'granted') return;
    var reg = await registration();
    var sub = await reg.pushManager.getSubscription();
    if (!sub) {
      var k = await sb.functions.invoke('chat-push', { body: { key: true } });
      if (k.error || !k.data || !k.data.key) throw k.error || new Error('No notification key');
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(k.data.key) });
    }
    var j = sub.toJSON();
    var r = await sb.rpc('chat_save_sub', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
    if (r.error) throw new Error(r.error.message);
    alertsFailed = false;
  }
  // Signing out stops alerts on this device, so the next person does not get them.
  async function unsubscribe() {
    if (!canPush) return;
    try {
      var reg = await navigator.serviceWorker.getRegistration(SW);
      var sub = reg && await reg.pushManager.getSubscription();
      if (!sub) return;
      await sb.rpc('chat_drop_sub', { p_endpoint: sub.endpoint });
      await sub.unsubscribe();
    } catch (e) { console.warn('chat unsubscribe', e); }
  }
  async function testPop() {
    if (!canPush || Notification.permission !== 'granted') return;
    var reg = await registration();
    reg.showNotification('NAGeo chat', { body: 'Alerts are working on this device.', tag: 'nageo-test' });
  }

  /* ---------- messages ---------- */
  function threadOf(m) { return m.room_id ? 'r:' + m.room_id : m.recipient === null ? ALL : (m.sender === me.id ? m.recipient : m.sender); }
  var COLS = 'id,sender,recipient,room_id,body,photo,file_name,file_size,created_at,mentions';
  function extension(name) { var x = /\.[a-z0-9]{1,8}$/i.exec(name); return x ? x[0].toLowerCase() : ''; }

  async function loadRooms() {
    var r = await sb.from('chat_rooms').select('id,name,kind,created_by,restricted,roles').order('name');
    if (!r.error) rooms = r.data;
  }
  // Picks up rooms and groups other people made, or removed.
  async function refresh() {
    if (!me) return;
    var before = JSON.stringify([rooms, unread, hits]);
    await loadRooms(); await loadUnread();
    if (!me) return;
    if (current && current.indexOf('r:') === 0 && !roomOf(current)) { current = null; form = null; return render(); }
    if (isOpen() && current && !form) { delete unread[current]; delete hits[current]; }
    showBadge();
    if (!current && !form && before !== JSON.stringify([rooms, unread, hits])) render();
  }

  async function loadUnread() {
    var r = await sb.rpc('chat_unread');
    if (r.error) return;
    unread = {}; hits = {};
    r.data.forEach(function (x) { unread[x.thread] = Number(x.n); if (Number(x.hits)) hits[x.thread] = Number(x.hits); });
  }
  async function loadThread(t) {
    var q = sb.from('chat_messages').select(COLS).order('id', { ascending: false }).limit(100);
    q = t.indexOf('r:') === 0 ? q.eq('room_id', t.slice(2))
      : t === ALL ? q.is('recipient', null).is('room_id', null)
      : q.or('and(sender.eq.' + me.id + ',recipient.eq.' + t + '),and(sender.eq.' + t + ',recipient.eq.' + me.id + ')');
    var r = await q;
    if (r.error) throw new Error(r.error.message);
    return r.data.reverse();
  }
  async function openThread(t) {
    form = null; current = t; msgs = []; audience = []; ui.tags.style.display = 'none'; render();
    loadAudience(t);
    try {
      var got = await loadThread(t);
      if (current !== t) return;
      msgs = got; got.forEach(function (m) { seen[m.id] = 1; });
      if (form) return;
      render(); markRead(t); ui.input.focus();
    } catch (e) { ui.err.textContent = 'Could not load messages. Check your internet.'; }
  }
  function markRead(t) {
    var top = msgs.length ? msgs[msgs.length - 1].id : 0;
    delete unread[t]; delete hits[t];
    if (top) sb.rpc('chat_mark_read', { p_thread: t, p_id: top }).then(function () {});
    showBadge();
  }
  function receive(m) {
    if (!me || seen[m.id]) return;
    seen[m.id] = 1; if (m.id > lastId) lastId = m.id;
    var t = threadOf(m), mine = m.sender === me.id;
    var watching = isOpen() && current === t && !form && !document.hidden;
    if (current === t) { msgs.push(m); msgs.sort(function (a, b) { return a.id - b.id; }); }
    if (!mine) {
      pingOnce(m.id);
      if (watching) markRead(t);
      else { unread[t] = (unread[t] || 0) + 1; if (isHit(m)) hits[t] = (hits[t] || 0) + 1; }
    }
    // A half-filled form is left alone; only the count changes.
    var show = function () { if (form) showBadge(); else render(); };
    if (!names[m.sender]) loadPeople().then(show);
    if (m.room_id && !roomOf(t)) loadRooms().then(show);
    show();
  }
  // Catches anything the live connection missed (sleep, lost wifi).
  async function catchUp() {
    if (!me) return;
    refresh();
    var r = await sb.from('chat_messages').select(COLS).gt('id', lastId).order('id').limit(50);
    if (!r.error) r.data.forEach(receive);
  }
  async function send() {
    var body = ui.input.value.trim(), to = current;
    var batch = pending && pending.thread === to ? pending : null;
    if ((!body && !batch) || !to || ui.sendBtn.disabled) return;
    ui.sendBtn.disabled = true; ui.err.textContent = ''; ui.tags.style.display = 'none';
    var shots = batch ? batch.shots : [null];
    while (shots.length) {
      var shot = shots[0];
      var msg = to.indexOf('r:') === 0 ? { room_id: to.slice(2), body: body } : { recipient: to === ALL ? null : to, body: body };
      if (shot) {
        msg.photo = me.id + '/' + crypto.randomUUID() + (shot.name ? extension(shot.name) : '.jpg');
        if (shot.name) { msg.file_name = shot.name; msg.file_size = shot.blob.size; }
        var up = await sb.storage.from('chat-photos').upload(msg.photo, shot.blob, { contentType: shot.name ? shot.blob.type || 'application/octet-stream' : 'image/jpeg' });
        if (up.error) { ui.err.textContent = 'Not sent. Check your internet and try again.'; break; }
      }
      var r = await sb.from('chat_messages').insert(msg).select(COLS).single();
      if (r.error) { ui.err.textContent = 'Not sent. Check your internet and try again.'; break; }
      // The caption goes with the first photo. Anything that failed stays ready to send again.
      body = ''; ui.input.value = '';
      shots.shift();
      if (shot && shot.url) URL.revokeObjectURL(shot.url);
      var failed = ui.err.textContent;
      receive(r.data);
      ui.err.textContent = failed;
      sb.functions.invoke('chat-push', { body: { id: r.data.id } }).then(function (x) { if (x.error) console.warn('chat push', x.error); });
    }
    if (batch && !batch.shots.length && pending === batch) pending = null;
    ui.sendBtn.disabled = false;
    showPending();
  }

  async function loadPeople() {
    var r = await sb.rpc('chat_people');
    if (r.error) throw new Error(r.error.message);
    people = r.data; names = {};
    people.forEach(function (p) { names[p.user_id] = p.full_name; if (p.user_id === me.id) iAmAdmin = !!p.is_admin; });
  }

  async function start(session) {
    if (me || !session) return;
    me = session.user;
    try {
      await loadPeople();
      if (!names[me.id]) { me = null; return; }   // account is off: no chat
      var top = await sb.from('chat_messages').select('id').order('id', { ascending: false }).limit(1);
      if (top.error) throw new Error(top.error.message);
      lastId = top.data.length ? top.data[0].id : 0;
      await loadRooms();
      await loadUnread();
      await loadFilesStatus();
    } catch (e) { console.warn('chat start', e); me = null; return; }
    build(); render();
    channel = sb.channel('nageo-chat').on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, function (p) { receive(p.new); }).subscribe();
    timer = setInterval(catchUp, 20000);
    subscribe().catch(function (e) { alertsFailed = true; console.warn('chat alerts', e); });
    var want = new URLSearchParams(location.search).get('chat');
    if (want && (want === ALL || names[want] || roomOf(want))) { toggle(); openThread(want); }
  }

  function boot() {
    sb = makeClient();
    // Incoming video calls ring on every page that has the chat, sharing this sign-in.
    window.NageoSb = sb;
    var ringer = document.createElement('script'); ringer.src = '/nageo-hub/ring.js'; document.head.appendChild(ringer);
    window.NageoChat = { signOut: unsubscribe };
    sb.auth.onAuthStateChange(function (event, session) {
      // Run outside the auth callback: calling Supabase inside it can lock up.
      setTimeout(function () {
        if (event === 'SIGNED_OUT') { unsubscribe(); destroy(); } else if (session) start(session);
      }, 0);
    });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { catchUp(); if (isOpen() && current) markRead(current); } });
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', function (e) {
        if (!me || !e.data || e.data.type !== 'nageo-chat-open') return;
        if (!isOpen()) toggle();
        var t = e.data.thread;
        loadRooms().then(function () { openThread(t); });
      });
      navigator.serviceWorker.startMessages();
    }
  }

  function ready() {
    if (window.supabase) return boot();
    var s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2'; s.onload = boot; document.head.appendChild(s);
  }
  if (document.readyState === 'complete') ready(); else window.addEventListener('load', ready);
})();
