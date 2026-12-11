// Vexo holder verification page (build holders-v4). No libraries, no trackers, talks only to this site.
// What the page asks the wallet for: CONNECT (to read the public address) and SIGN A MESSAGE. Nothing else:
// it never asks for a transaction, a fee, a seed phrase or a private key.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var panel = $('panel');
  var state = { token: '', session: null, wallet: null, conn: null, address: '', message: '', busy: false, finished: false };
  var CONNECT_TIMEOUT_MS = 90000;
  var SIGN_TIMEOUT_MS = 120000;

  // ---------------------------------------------------------------- token
  // The link stays in the address bar on purpose: in-app browsers (Discord, X, Telegram...) offer "Open in browser" /
  // "Copy link", which use the CURRENT address. Without the token there, the member landed on a dead page.
  (function readToken() {
    var t = '';
    try {
      t = new URLSearchParams(location.search).get('t') || '';
      if (t) sessionStorage.setItem('vexo_hv_t', t);
      else t = sessionStorage.getItem('vexo_hv_t') || '';
    } catch (e) { /* private mode: memory only */ }
    state.token = /^[A-Za-z0-9_-]{43}$/.test(t) ? t : '';
  })();
  $('domain').textContent = location.host;

  // ---------------------------------------------------------------- where are we?
  var ua = navigator.userAgent || '';
  var isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  function inAppKind() {
    if (/Discord/i.test(ua)) return 'discord';
    if (/Phantom|Solflare|Backpack/i.test(ua)) return 'wallet';
    if (/FBAN|FBAV|Instagram|Line\/|Twitter|TikTok|Telegram|Snapchat|; wv\)|WebView/i.test(ua)) return 'other';
    return 'no';
  }
  var inApp = inAppKind();

  // ---------------------------------------------------------------- small helpers
  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k === 'class') n.className = attrs[k];
      else if (k === 'onclick') n.addEventListener('click', attrs[k]);
      else n.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function show(nodes) {
    panel.textContent = '';
    nodes.forEach(function (n) { if (n) panel.appendChild(n); });
  }
  function step(name) {
    var order = ['connect', 'sign', 'done'];
    var i = order.indexOf(name);
    Array.prototype.forEach.call(document.querySelectorAll('#steps li'), function (li) {
      var j = order.indexOf(li.getAttribute('data-step'));
      li.className = j < i || name === 'done' ? 'done' : j === i ? 'active' : '';
    });
  }
  function errorBox(text) { return el('div', { class: 'alert error', role: 'alert', text: text }); }
  function fail(code, message) { var e = new Error(message || code); e.code = code; return e; }
  function api(path, body) {
    return fetch('/api/holders/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw fail(j.code || (r.status >= 500 ? 'server_error' : r.status === 429 ? 'rate_limited' : 'server_error'), j.error || 'Something went wrong. Please try again.');
        return j;
      });
    }, function () {
      throw fail('network_error', 'Network problem: the page could not reach the server. Check your connection (or switch Wi-Fi / mobile data) and try again.');
    });
  }
  // a promise that gives up after ms (a wallet that never answers)
  function withTimeout(p, ms, code) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(fail(code)); }, ms);
      Promise.resolve(p).then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
    });
  }
  function toBase64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  var B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function fromB58(s) {
    var bytes = [0];
    for (var i = 0; i < s.length; i++) {
      var v = B58.indexOf(s[i]);
      if (v < 0) return null;
      for (var j = 0; j < bytes.length; j++) { v += bytes[j] * 58; bytes[j] = v & 255; v >>= 8; }
      while (v) { bytes.push(v & 255); v >>= 8; }
    }
    for (var k = 0; k < s.length && s[k] === '1'; k++) bytes.push(0);
    return new Uint8Array(bytes.reverse());
  }
  // wallets return the signature in different shapes: Uint8Array, Array, {data:[...]}, ArrayBuffer, base58 / base64 text
  function sigBytes(sig) {
    if (!sig) return null;
    if (sig.signature) sig = sig.signature;
    var out = null;
    if (sig instanceof Uint8Array) out = sig;
    else if (sig instanceof ArrayBuffer) out = new Uint8Array(sig);
    else if (Array.isArray(sig)) out = new Uint8Array(sig);
    else if (sig && Array.isArray(sig.data)) out = new Uint8Array(sig.data);
    else if (typeof sig === 'string') {
      out = fromB58(sig);
      if (!out || out.length !== 64) {
        try { var b = atob(sig.replace(/-/g, '+').replace(/_/g, '/')); out = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) out[i] = b.charCodeAt(i); } catch (e) { out = null; }
      }
    } else if (sig && typeof sig.length === 'number') out = new Uint8Array(Array.prototype.slice.call(sig));
    return out && out.length === 64 ? out : null;
  }

  // ---------------------------------------------------------------- anonymous failure report (code only: no link, no address)
  var reported = {};
  function walletKind() {
    var n = String((state.wallet && state.wallet.name) || '');
    if (!n) return found.length ? 'other' : 'none';
    if (/phantom/i.test(n)) return 'phantom';
    if (/solflare/i.test(n)) return 'solflare';
    if (/backpack/i.test(n)) return 'backpack';
    return 'other';
  }
  function report(code, stage) {
    var key = code + ':' + stage;
    if (!code || reported[key]) return;
    reported[key] = true;
    try {
      fetch('/api/holders/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code, stage: stage, wallet: walletKind(), mobile: isMobile, inapp: inApp }),
        credentials: 'same-origin',
        cache: 'no-store',
        keepalive: true,
        referrerPolicy: 'no-referrer',
      }).catch(function () { /* nothing to do */ });
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------- wallets: Wallet Standard (+ older injected providers)
  var found = [];
  function addWallet(w) {
    if (!w || found.some(function (x) { return x.name === w.name; })) return;
    found.push(w);
    if (!state.address && state.session && !state.busy && !state.finished) renderConnect();
  }
  // Wallet Standard: wallets announce themselves; we only keep ones that can connect AND sign a message on Solana
  function fromStandard(w) {
    try {
      var f = w.features || {};
      if (!f['standard:connect'] || !f['solana:signMessage']) return;
      if (w.chains && w.chains.length && !w.chains.some(function (c) { return String(c).indexOf('solana:') === 0; })) return;
      addWallet({
        name: String(w.name || 'Wallet'),
        icon: String(w.icon || ''),
        connect: function () {
          return f['standard:connect'].connect().then(function (r) {
            var accts = (r && r.accounts && r.accounts.length ? r.accounts : w.accounts) || [];
            var a = accts.find(function (x) { return (x.chains || []).some(function (c) { return String(c).indexOf('solana:') === 0; }); }) || accts[0];
            if (!a) throw fail('connect_failed', 'No Solana account was shared by the wallet.');
            return { address: a.address, account: a };
          });
        },
        sign: function (conn, bytes) {
          // Phantom: same connection, but its own signMessage so the text is shown with the "utf8" display option.
          // Only when Phantom's provider is connected to EXACTLY this address; otherwise the Wallet Standard call.
          var ph = phantomFor(w, conn);
          if (ph) return ph.signMessage(bytes, 'utf8');
          return f['solana:signMessage'].signMessage({ account: conn.account, message: bytes }).then(function (out) {
            var o = Array.isArray(out) ? out[0] : out;
            return o && o.signature;
          });
        },
      });
    } catch (e) { /* a broken wallet is skipped */ }
  }
  function phantomFor(w, conn) {
    try {
      if (!/phantom/i.test(String(w.name || ''))) return null;
      var p = window.phantom && window.phantom.solana;
      if (!p || !p.isPhantom || typeof p.signMessage !== 'function' || !p.publicKey) return null;
      return String(p.publicKey.toString()) === String(conn.address) ? p : null;
    } catch (e) { return null; }
  }
  var registerApi = { register: function () { Array.prototype.forEach.call(arguments, fromStandard); return function () {}; } };
  window.addEventListener('wallet-standard:register-wallet', function (ev) {
    try { ev.detail(registerApi); } catch (e) { /* ignore */ }
  });
  try { window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: registerApi })); } catch (e) { /* ignore */ }

  // older injected providers (only if the same wallet did not register through Wallet Standard)
  function legacy(name, provider) {
    if (!provider || typeof provider.connect !== 'function' || typeof provider.signMessage !== 'function') return;
    addWallet({
      name: name,
      icon: '',
      connect: function () {
        return Promise.resolve(provider.connect()).then(function (r) {
          var pk = (r && r.publicKey) || provider.publicKey;
          if (!pk) throw fail('connect_failed', 'The wallet did not share an address.');
          return { address: pk.toString() };
        });
      },
      sign: function (conn, bytes) {
        return Promise.resolve(provider.signMessage(bytes, 'utf8'));
      },
    });
  }
  function scanLegacy() {
    legacy('Phantom', window.phantom && window.phantom.solana);
    legacy('Solflare', window.solflare);
    legacy('Backpack', window.backpack);
  }

  // ---------------------------------------------------------------- deep links: open THIS link inside a wallet app
  function pageLink() { return location.origin + '/verify?t=' + encodeURIComponent(state.token); }
  function walletLinks() {
    var here = encodeURIComponent(pageLink());
    var ref = encodeURIComponent(location.origin);
    return el('div', { class: 'wallets' }, [
      el('a', { class: 'btn primary', href: 'https://phantom.app/ul/browse/' + here + '?ref=' + ref, rel: 'noopener noreferrer', text: 'Open in Phantom' }),
      el('a', { class: 'btn', href: 'https://solflare.com/ul/v1/browse/' + here + '?ref=' + ref, rel: 'noopener noreferrer', text: 'Open in Solflare' }),
      el('a', { class: 'btn', href: 'https://backpack.app/ul/v1/browse/' + here + '?ref=' + ref, rel: 'noopener noreferrer', text: 'Open in Backpack' }),
    ]);
  }
  function copyButton() {
    var b = el('button', { class: 'btn mt', type: 'button', text: 'Copy this link' });
    b.addEventListener('click', function () {
      var link = pageLink();
      var done = function () { b.textContent = 'Copied! Paste it in your wallet app\'s browser'; };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(link).then(done, function () { manual(link); });
      } catch (e) { /* fall through */ }
      manual(link);
    });
    return b;
    function manual(link) {
      var box = el('pre', { class: 'msg', text: link });
      b.parentNode && b.parentNode.insertBefore(box, b.nextSibling);
      b.textContent = 'Copy the link below';
    }
  }

  // ---------------------------------------------------------------- screens
  function backToConnect() { state.address = ''; state.message = ''; state.busy = false; renderConnect(); }
  function backToDiscord() { return el('a', { class: 'btn primary', href: 'https://discord.com/app', rel: 'noopener noreferrer', text: 'Back to Discord' }); }
  // retry: what "Try again" does (null = no button)
  function renderError(text, retry, opts) {
    opts = opts || {};
    step(state.address ? 'sign' : 'connect');
    show([
      errorBox(text),
      retry ? el('button', { class: 'btn primary', type: 'button', text: 'Try again', onclick: retry }) : null,
      retry && retry !== backToConnect ? el('button', { class: 'btn mt', type: 'button', text: 'Use another wallet', onclick: backToConnect }) : null,
      opts.dead ? backToDiscord() : null,
      opts.phantom ? el('div', { class: 'alert info', text: 'Phantom tip: on a phone, open this link inside the Phantom app (Open in Phantom, or its Browser tab), not inside Discord. Update Phantom to the latest version.' }) : null,
      opts.dead ? null : el('p', { class: 'small', text: 'This same link keeps working until it expires (10 minutes). If it keeps failing, press Verify Holder in Discord for a new link.' }),
    ]);
  }

  function renderConnect() {
    if (state.finished) return;
    step('connect');
    var nodes = [el('h2', { text: 'Connect your wallet' }), el('p', { class: 'muted', text: 'Choose the wallet that holds your NFTs. You can link more wallets later: they are added together.' })];
    if (found.length) {
      var list = el('div', { class: 'wallets' });
      found.forEach(function (w) {
        var img = /^data:image\/(png|svg\+xml|webp|jpeg|gif);/.test(w.icon) ? el('img', { src: w.icon, alt: '' }) : null;
        list.appendChild(el('button', { class: 'btn wallet', type: 'button', onclick: function () { connect(w); } }, [img, w.name, el('span', { class: 'tag', text: 'Connect' })]));
      });
      nodes.push(list);
    } else if (isMobile || inApp !== 'no') {
      nodes.push(el('div', { class: 'alert info', text: inApp === 'discord'
        ? 'You are in Discord\'s built-in browser, which has no wallet. Tap your wallet below: this page opens inside the wallet app.'
        : 'No wallet in this browser. Tap your wallet below: this page opens inside the wallet app.' }));
      nodes.push(walletLinks());
      nodes.push(copyButton());
      nodes.push(el('p', { class: 'small', text: 'If the button does nothing: open your wallet app, go to its browser (Phantom: Browser tab / magnifier; Solflare: Explore; Backpack: Browser), and paste the copied link. The link works once, for 10 minutes.' }));
    } else {
      nodes.push(el('div', { class: 'alert info', text: 'No Solana wallet found in this browser. Install or unlock Phantom, Solflare or Backpack (browser extension), then press Reload. On a phone: open the link inside your wallet app.' }));
      nodes.push(el('div', { class: 'wallets' }, [
        el('a', { class: 'btn', href: 'https://phantom.app/download', target: '_blank', rel: 'noopener noreferrer', text: 'Get Phantom' }),
        el('a', { class: 'btn', href: 'https://solflare.com/download', target: '_blank', rel: 'noopener noreferrer', text: 'Get Solflare' }),
        el('a', { class: 'btn', href: 'https://backpack.app/download', target: '_blank', rel: 'noopener noreferrer', text: 'Get Backpack' }),
      ]));
      nodes.push(el('button', { class: 'btn', type: 'button', text: 'Reload', onclick: function () { location.reload(); } }));
      nodes.push(copyButton());
    }
    nodes.push(el('p', { class: 'small', text: 'Connecting only shares your public address. Nothing can be moved.' }));
    show(nodes);
  }

  function connect(w) {
    if (state.busy) return;
    state.busy = true;
    state.wallet = w;
    show([el('p', { class: 'center' }, [el('span', { class: 'spinner inline' }), 'Waiting for ' + w.name + '… (approve the connection in your wallet)'])]);
    var stage = 'connect';
    withTimeout(Promise.resolve().then(function () { return w.connect(); }), CONNECT_TIMEOUT_MS, 'connect_timeout')
      .then(function (conn) {
        state.conn = conn;
        state.address = String(conn.address);
        stage = 'challenge';
        return api('challenge', { t: state.token, wallet: state.address });
      })
      .then(function (r) {
        state.message = r.message;
        state.busy = false;
        renderSign();
      })
      .catch(function (e) {
        state.busy = false;
        var x = explain(e, stage === 'connect' ? 'connect_failed' : 'server_error');
        report(x.code, stage);
        if (x.dead) return renderError(x.text, null, { dead: true });
        state.address = '';
        renderError(x.text, backToConnect, { phantom: /phantom/i.test(w.name) });
      });
  }

  function renderSign() {
    step('sign');
    show([
      el('h2', { text: 'Sign the message' }),
      el('p', { class: 'muted' }, ['Wallet: ', el('span', { class: 'addr', text: state.address })]),
      el('p', { text: 'Your wallet will show this exact text. Signing it is free: it is not a transaction, there is no fee and it gives no access to your funds.' }),
      el('pre', { class: 'msg', text: state.message }),
      el('button', { class: 'btn primary', type: 'button', id: 'signbtn', text: 'Sign message (free)', onclick: sign }),
      el('button', { class: 'btn mt', type: 'button', text: 'Use another wallet', onclick: backToConnect }),
    ]);
  }

  function sign() {
    if (state.busy) return;
    state.busy = true;
    var btn = $('signbtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Check your wallet…'; }
    var bytes = new TextEncoder().encode(state.message);
    var stage = 'sign';
    withTimeout(Promise.resolve().then(function () { return state.wallet.sign(state.conn, bytes); }), SIGN_TIMEOUT_MS, 'sign_timeout')
      .then(function (raw) {
        var sig = sigBytes(raw);
        if (!sig) throw fail('bad_signature_format', 'The wallet did not return a valid signature.');
        stage = 'verify';
        show([el('p', { class: 'center' }, [el('span', { class: 'spinner inline' }), 'Verifying and giving your roles…'])]);
        return api('verify', { t: state.token, wallet: state.address, message: state.message, signature: toBase64(sig) });
      })
      .then(function (r) {
        state.busy = false;
        state.finished = true;
        try { sessionStorage.removeItem('vexo_hv_t'); } catch (e) { /* ignore */ }
        renderDone(r);
      })
      .catch(function (e) {
        state.busy = false;
        var x = explain(e, stage === 'sign' ? 'sign_failed' : 'server_error');
        report(x.code, stage);
        if (x.dead) return renderError(x.text, null, { dead: true });
        // a fresh challenge is needed after these; otherwise "Try again" signs the same (still valid) message again
        var again = /wallet_mismatch|message_mismatch|wallet_taken|wallet_limit/.test(x.code) ? backToConnect : renderSign;
        renderError(x.text, again, { phantom: /phantom/i.test(state.wallet && state.wallet.name) });
      });
  }

  function renderDone(r) {
    step('done');
    var roles = (r.roles || []).map(function (n) { return el('li', { text: n }); });
    show([
      el('div', { class: 'big-ok', 'aria-hidden': 'true', text: '✓' }),
      el('h2', { class: 'center', text: r.already ? 'Wallet already linked: roles updated' : 'Wallet verified' }),
      roles.length
        ? el('div', {}, [el('p', { class: 'center muted', text: 'Your holder roles in ' + (r.guildName || 'the server') + ':' }), el('ul', { class: 'roles' }, roles)])
        : el('p', { class: 'center muted', text: 'Your wallet is linked, but it does not reach a holder tier in ' + (r.guildName || 'this server') + ' right now. NFTs listed for sale do not count. Press Refresh Roles in Discord to see the details.' }),
      r.complete === false ? el('div', { class: 'alert info', text: 'Some data could not be read just now. Press Refresh Roles in Discord in a few minutes.' }) : null,
      el('div', { class: 'alert ok', text: 'Done! Return to Discord. In other servers with Vexo, just press Refresh Roles: no need to verify again.' }),
      el('a', { class: 'btn primary', href: 'https://discord.com/app', rel: 'noopener noreferrer', text: 'Return to Discord' }),
    ]);
  }

  // an error -> { code, text, dead (the link cannot be used any more) }
  function explain(e, fallback) {
    var m = String((e && e.message) || e || '');
    var c = String((e && e.code) || '');
    var dead = /^link_(expired|used|invalid)$/.test(c) || c === 'too_many_tries';
    if (c && /^[a-z_]+$/.test(c) && c !== 'server_error' && m && m !== c) return { code: c, text: m, dead: dead };
    if (c === '4001' || c === 4001 || /reject|denied|declin|cancel|closed/i.test(m)) return { code: 'user_rejected', text: 'You cancelled in the wallet. Nothing happened. Press Try again when you are ready.' };
    if (c === 'connect_timeout') return { code: c, text: 'The wallet did not answer. Open or unlock your wallet, then press Try again.' };
    if (c === 'sign_timeout') return { code: c, text: 'The wallet did not answer in time. Open your wallet (it may be waiting for you), then press Try again.' };
    if (c === 'bad_signature_format') return { code: c, text: 'Your wallet gave an answer this page cannot read. Update the wallet app, or use another wallet.' };
    if (/locked|unlock/i.test(m)) return { code: fallback, text: 'Your wallet is locked. Unlock it and press Try again.' };
    if (/format|invalid input|-32000|-32603|not supported|unsupported/i.test(m)) return { code: 'unsupported_wallet', text: 'Your wallet could not show the message to sign (' + m.slice(0, 100) + '). Update the wallet app and try again, or use another wallet.' };
    if (c === 'network_error' || /failed to fetch|network|load failed/i.test(m)) return { code: 'network_error', text: 'Network problem. Check your connection (or switch Wi-Fi / mobile data) and press Try again.' };
    return { code: c && /^[a-z_]+$/.test(c) ? c : fallback, text: m.slice(0, 300) || 'Something went wrong. Please press Try again.', dead: dead };
  }

  // ---------------------------------------------------------------- start
  function start() {
    if (!state.token) {
      step('connect');
      report('link_invalid', 'load');
      return show([errorBox('This link is not complete. Go back to Discord and tap the "Open verification page" button again (or press Verify Holder for a new link).'), backToDiscord()]);
    }
    api('session', { t: state.token })
      .then(function (s) {
        state.session = s;
        $('uname').textContent = s.username || 'you';
        $('gname').textContent = s.guildName || 'the server';
        if (s.guildIcon && /^https:\/\/cdn\.discordapp\.com\//.test(s.guildIcon)) {
          var img = $('gicon');
          img.src = s.guildIcon;
          img.hidden = false;
        }
        $('who').hidden = false;
        scanLegacy();
        renderConnect();
        // some wallets inject a moment (or several seconds, on slow phones) after the page loads
        [300, 1000, 2500, 5000].forEach(function (ms) {
          setTimeout(function () { scanLegacy(); if (!state.address && !state.busy && !state.finished) renderConnect(); }, ms);
        });
        setTimeout(function () { if (!found.length) report('no_wallet_found', 'load'); }, 6000);
      })
      .catch(function (e) {
        step('connect');
        var x = explain(e, 'server_error');
        report(x.code, 'load');
        show([errorBox(x.text), x.dead ? backToDiscord() : el('button', { class: 'btn primary', type: 'button', text: 'Try again', onclick: start })]);
      });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
