/* Meeting invites: a full-screen card with a phone-style ring. Loaded by chat.js and video.html. */
(function () {
  'use strict';
  if (window.top !== window.self || window.name === 'nageoMini' || window.NageoRing) return;
  window.NageoRing = true;

  var URL_ = 'https://hpgwwegjsxyxovdattoc.supabase.co';
  var KEY = 'sb_publishable_D2PqYQoJjZ8koEM9NPvmeg_KB_Wa66H';
  var RING_MS = 45000;
  var sb, me = null, channel = null, audio = null, out = null, timer = null, showing = null, root = null, loop = null, stopAt = null, title = null, done = {};

  function cookie(k) { var out = '', i = 0, m; while ((m = document.cookie.match(new RegExp('(?:^|; )nageo_s_' + i + '=([^;]*)')))) { out += decodeURIComponent(m[1]); i++; } return i ? out : null; }
  var storage = {
    getItem: function (k) { var v = null; try { v = localStorage.getItem(k) || null; } catch (e) {} if (!v) v = cookie(k); if (!v) try { v = sessionStorage.getItem(k); } catch (e) {} return v; },
    setItem: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    removeItem: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  function pageClient() {
    try { if (typeof sbClient !== 'undefined' && sbClient && sbClient.auth) return sbClient; } catch (e) {}
    try { var g = (0, eval)('typeof sb !== "undefined" ? sb : null'); if (g && g.auth) return g; } catch (e) {}
    return window.NageoSb || null;   // the chat's client, so there is only one
  }

  // Browsers only allow sound after the person has clicked or typed on the page.
  function unlock() {
    try {
      var C = window.AudioContext || window.webkitAudioContext; if (!C) return;
      if (!audio) audio = new C();
      if (audio.state !== 'running') audio.resume();
    } catch (e) {}
  }
  document.addEventListener('pointerdown', unlock, true);
  document.addEventListener('keydown', unlock, true);
  document.addEventListener('touchend', unlock, true);   // iPhone only counts the lift of a finger
  document.addEventListener('click', unlock, true);

  // The ringtone is a short recorded chime, repeated. A trill stands in if the recording cannot be loaded.
  var clip = null, clipLoad = null;
  function loadClip() {
    unlock();
    if (!clipLoad && audio) clipLoad = fetch('/nageo-hub/ring-tone.mp3')
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(function (data) { return new Promise(function (ok, no) { audio.decodeAudioData(data, ok, no); }); })
      .then(function (buffer) { clip = buffer; })
      .catch(function (e) { clipLoad = null; console.warn('ringtone', e); });
    return clipLoad || Promise.resolve();
  }
  function trill(at) {
    for (var i = 0; i < 16; i++) {
      var o = audio.createOscillator(), g = audio.createGain(), t = at + i * 0.028;
      o.type = 'square'; o.frequency.value = i % 2 ? 480 : 620;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.8, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.027);
      o.connect(g); g.connect(out); o.start(t); o.stop(t + 0.03);
    }
  }
  // The whole ring is lined up on the audio clock at once, because browsers slow down the timers of a
  // minimized window. An installed app may play sound before anyone has clicked in it.
  function ringtone(ms) {
    unlock();
    if (!audio) return;
    var mine = audio.createGain(); mine.connect(audio.destination); out = mine;
    var asked = Date.now();
    loadClip().then(function () {
      if (out !== mine) return;   // answered or cancelled while loading
      var left = (ms - (Date.now() - asked)) / 1000, every = clip ? clip.duration + 0.6 : 3;
      for (var at = 0; at < left; at += every) {
        var t = audio.currentTime + at;
        if (!clip) { trill(t); trill(t + 0.6); continue; }
        var src = audio.createBufferSource(); src.buffer = clip; src.connect(out); src.start(t); src.stop(audio.currentTime + left);
      }
    });
  }
  function buzz() { if (navigator.vibrate) try { navigator.vibrate([400, 200, 400]); } catch (e) {} }

  function stop() {
    if (!showing) return;
    clearInterval(loop); clearTimeout(stopAt);
    if (out) { out.disconnect(); out = null; }   // silences the rest of the ring
    if (navigator.vibrate) try { navigator.vibrate(0); } catch (e) {}
    if (title !== null) { document.title = title; title = null; }
    if (root) { root.remove(); root = null; }
    showing = null;
  }

  function reply(ring, ok) {
    return sb.functions.invoke('video-rooms', { body: { action: 'ring_answer', ring: ring.id, ok: ok } });
  }

  function answer(ring) {
    done[ring.id] = 1; stop();
    if (window.nageoAnswer) return window.nageoAnswer(ring.room_id, ring.id);
    var url = '/nageo-hub/video.html?join=' + encodeURIComponent(ring.room_id) + '&ring=' + encodeURIComponent(ring.id);
    // A new tab keeps whatever they were working on. If the browser refuses, go there in this one.
    if (!window.open(url, '_blank')) location.href = url;
  }

  function show(ring) {
    if (showing || done[ring.id]) return;
    showing = ring;
    root = document.createElement('dialog');
    root.id = 'nageoRing';
    root.setAttribute('aria-label', ring.from_name + ' is inviting you');
    var css = document.createElement('style');
    css.textContent = '#nageoRing{margin:auto;padding:34px 28px;border:2px solid #4caf50;border-radius:24px;background:#0d1f38;color:#fff;width:min(420px,92vw);text-align:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 30px 80px rgba(0,0,0,.6)}' +
      '#nageoRing::backdrop{background:rgba(0,0,0,.75)}' +
      '#nageoRing .icon{width:96px;height:96px;margin:0 auto 18px;border-radius:50%;background:#2e7d32;font-size:46px;line-height:96px;animation:nageoPulse 1.2s infinite}' +
      '#nageoRing h2{font-size:26px;margin:0 0 6px}#nageoRing p{font-size:16px;opacity:.75;margin:0 0 26px}' +
      '#nageoRing button{font:700 18px inherit;font-family:inherit;border:0;border-radius:14px;padding:16px 30px;margin:0 8px;color:#fff;cursor:pointer}' +
      '@keyframes nageoPulse{0%{box-shadow:0 0 0 0 rgba(76,175,80,.7)}100%{box-shadow:0 0 0 28px rgba(76,175,80,0)}}';
    var icon = document.createElement('div'); icon.className = 'icon'; icon.textContent = '\u{1F4DE}';
    var who = document.createElement('h2'); who.textContent = ring.from_name;
    var what = document.createElement('p'); what.textContent = 'invited you to ' + ring.room_name;
    var make = function (text, colour, fn) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.style.background = colour; b.onclick = fn; return b;
    };
    root.append(css, icon, who, what,
      make('Decline', '#c62828', function () { done[ring.id] = 1; stop(); reply(ring, false); }),
      make('Join', '#2e7d32', function () { answer(ring); }));
    root.addEventListener('cancel', function (e) { e.preventDefault(); });   // Escape does not dismiss a call
    root.addEventListener('close', function () { done[ring.id] = 1; stop(); });   // if the browser closes it anyway, stop ringing
    document.body.appendChild(root);
    root.tabIndex = -1; root.showModal();
    root.focus();   // so a space or Enter already being typed cannot answer or decline
    title = document.title; document.title = '\u{1F4DE} ' + ring.from_name + ' invited you';
    var left = Math.min(RING_MS, Math.max(3000, RING_MS - (Date.now() - new Date(ring.created_at).getTime())));
    ringtone(left); buzz(); loop = setInterval(buzz, 3000);
    stopAt = setTimeout(function () { done[ring.id] = 1; stop(); }, left);
  }

  // Asks for the newest ring, so one answered or cancelled elsewhere stops here too.
  async function check() {
    if (!me) return;
    var since = new Date(Date.now() - RING_MS).toISOString();
    var r = await sb.from('video_rings').select('id,room_id,room_name,from_name,status,created_at')
      .eq('to_user', me).gte('created_at', since).order('created_at', { ascending: false }).limit(1);
    if (r.error) return;
    var ring = r.data[0];
    if (showing && (!ring || ring.id !== showing.id || ring.status !== 'ringing')) stop();
    if (ring && ring.status === 'ringing') show(ring);
  }

  function start(session) {
    if (me || !session) return;
    me = session.user.id;
    channel = sb.channel('nageo-ring').on('postgres_changes', { event: '*', schema: 'public', table: 'video_rings', filter: 'to_user=eq.' + me }, function () { check(); }).subscribe();
    timer = setInterval(check, 5000);   // in case the live connection drops
    check();
  }

  function boot() {
    sb = pageClient() || window.supabase.createClient(URL_, KEY, { auth: { storage: storage, storageKey: 'nageo-sess', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
    sb.auth.onAuthStateChange(function (event, session) {
      setTimeout(function () {
        if (event === 'SIGNED_OUT') { stop(); clearInterval(timer); me = null; if (channel) sb.removeChannel(channel); channel = null; }
        else if (session) start(session);
      }, 0);
    });
    loadClip();   // ready before the first invite
    document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', function (e) {
        if (!e.data || e.data.type !== 'nageo-call-answer') return;
        done[e.data.ring] = 1; stop();
        if (window.nageoAnswer) return window.nageoAnswer(e.data.room, e.data.ring);
        location.href = '/nageo-hub/video.html?join=' + encodeURIComponent(e.data.room) + '&ring=' + encodeURIComponent(e.data.ring);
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
