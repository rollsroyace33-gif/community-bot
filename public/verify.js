// Vexo holder verification page (build holders-v3). No libraries, no trackers, talks only to this site.
// What the page asks the wallet for: CONNECT (to read the public address) and SIGN A MESSAGE. Nothing else:
// it never asks for a transaction, a fee, a seed phrase or a private key.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var panel = $('panel');
  var state = { token: '', session: null, wallet: null, address: '', message: '', busy: false };

  // ---------------------------------------------------------------- token: from the link, then out of the address bar
  (function readToken() {
    var t = '';
    try {
      var params = new URLSearchParams(location.search);
      t = params.get('t') || '';
      if (t) {
        sessionStorage.setItem('vexo_hv_t', t);
        history.replaceState(null, '', location.pathname); // the link is not left in the address bar / history
      } else {
        t = sessionStorage.getItem('vexo_hv_t') || '';
      }
    } catch (e) { /* private mode: keep it in memory only */ }
    state.token = /^[A-Za-z0-9_-]{43}$/.test(t) ? t : '';
  })();
  $('domain').textContent = location.host;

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
        if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.');
        return j;
      });
    });
  }
  function toBase64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  var isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

  // ---------------------------------------------------------------- wallets: Wallet Standard (+ older injected providers)
  var found = [];
  function addWallet(w) {
    if (!w || found.some(function (x) { return x.name === w.name; })) return;
    found.push(w);
    if (!state.address && state.session && !state.busy) renderConnect();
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
            if (!a) throw new Error('No Solana account was shared by the wallet.');
            return { address: a.address, account: a };
          });
        },
        sign: function (conn, bytes) {
          // Phantom: same connection, but its own signMessage so the text is shown with the "utf8" display option.
          // Only when Phantom's provider is connected to EXACTLY this address; otherwise the Wallet Standard call.
          var ph = phantomFor(w, conn);
          if (ph) return ph.signMessage(bytes, 'utf8').then(function (r) { return (r && r.signature) || r; });
          return f['solana:signMessage'].signMessage({ account: conn.account, message: bytes }).then(function (out) {
            var o = Array.isArray(out) ? out[0] : out;
            return o.signature;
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
  function legacy(name, provider, icon) {
    if (!provider || typeof provider.connect !== 'function' || typeof provider.signMessage !== 'function') return;
    addWallet({
      name: name,
      icon: icon || '',
      connect: function () {
        return provider.connect().then(function (r) {
          var pk = (r && r.publicKey) || provider.publicKey;
          if (!pk) throw new Error('The wallet did not share an address.');
          return { address: pk.toString() };
        });
      },
      sign: function (conn, bytes) {
        return provider.signMessage(bytes, 'utf8').then(function (r) { return (r && r.signature) || r; });
      },
    });
  }
  function scanLegacy() {
    legacy('Phantom', window.phantom && window.phantom.solana);
    legacy('Solflare', window.solflare);
    legacy('Backpack', window.backpack);
  }

  // ---------------------------------------------------------------- screens
  function backToConnect() { state.address = ''; state.message = ''; state.busy = false; renderConnect(); }
  // retry: what "Try again" does (null = no button)
  function renderError(text, retry, isPhantom) {
    step(state.address ? 'sign' : 'connect');
    show([
      errorBox(text),
      retry ? el('button', { class: 'btn primary', type: 'button', text: 'Try again', onclick: retry }) : null,
      retry && retry !== backToConnect ? el('button', { class: 'btn mt', type: 'button', text: 'Use another wallet', onclick: backToConnect }) : null,
      isPhantom ? el('div', { class: 'alert info', text: 'Phantom tip: on a phone, open this link inside the Phantom app (Browser tab), not in Discord or another browser. Make sure Phantom is updated to the latest version.' }) : null,
      el('p', { class: 'small', text: 'If this keeps happening, go back to Discord and press Verify Holder again for a new link.' }),
    ]);
  }

  function renderConnect() {
    step('connect');
    var nodes = [el('h2', { text: 'Connect your wallet' }), el('p', { class: 'muted', text: 'Choose the wallet that holds your NFTs. You can link more wallets later: they are added together.' })];
    if (found.length) {
      var list = el('div', { class: 'wallets' });
      found.forEach(function (w) {
        var img = /^data:image\/(png|svg\+xml|webp|jpeg|gif);/.test(w.icon) ? el('img', { src: w.icon, alt: '' }) : null;
        list.appendChild(el('button', { class: 'btn wallet', type: 'button', onclick: function () { connect(w); } }, [img, w.name, el('span', { class: 'tag', text: 'Connect' })]));
      });
      nodes.push(list);
    } else if (isMobile) {
      var here = location.origin + '/verify?t=' + encodeURIComponent(state.token);
      var ref = encodeURIComponent(location.origin);
      nodes.push(el('div', { class: 'alert info', text: 'On a phone, open this page inside your wallet app:' }));
      nodes.push(el('div', { class: 'wallets' }, [
        el('a', { class: 'btn primary', href: 'https://phantom.com/ul/browse/' + encodeURIComponent(here) + '?ref=' + ref, rel: 'noopener noreferrer', text: 'Open in Phantom' }),
        el('a', { class: 'btn', href: 'https://solflare.com/ul/v1/browse/' + encodeURIComponent(here) + '?ref=' + ref, rel: 'noopener noreferrer', text: 'Open in Solflare' }),
      ]));
      nodes.push(el('p', { class: 'small', text: 'Backpack or another wallet: open the wallet app, go to its built-in browser and paste the link you got in Discord (it works once, for 10 minutes).' }));
    } else {
      nodes.push(el('div', { class: 'alert info', text: 'No Solana wallet found in this browser. Install or unlock Phantom, Solflare or Backpack, then reload this page.' }));
      nodes.push(el('div', { class: 'wallets' }, [
        el('a', { class: 'btn', href: 'https://phantom.com/download', target: '_blank', rel: 'noopener noreferrer', text: 'Get Phantom' }),
        el('a', { class: 'btn', href: 'https://solflare.com/download', target: '_blank', rel: 'noopener noreferrer', text: 'Get Solflare' }),
        el('a', { class: 'btn', href: 'https://backpack.app/download', target: '_blank', rel: 'noopener noreferrer', text: 'Get Backpack' }),
      ]));
      nodes.push(el('button', { class: 'btn', type: 'button', text: 'Reload', onclick: function () { location.reload(); } }));
    }
    nodes.push(el('p', { class: 'small', text: 'Connecting only shares your public address. Nothing can be moved.' }));
    show(nodes);
  }

  function connect(w) {
    if (state.busy) return;
    state.busy = true;
    show([el('p', { class: 'center' }, [el('span', { class: 'spinner inline' }), 'Waiting for ' + w.name + '…'])]);
    w.connect()
      .then(function (conn) {
        state.wallet = w;
        state.conn = conn;
        state.address = String(conn.address);
        return api('challenge', { t: state.token, wallet: state.address });
      })
      .then(function (r) {
        state.message = r.message;
        state.busy = false;
        renderSign();
      })
      .catch(function (e) {
        state.busy = false;
        renderError(userText(e), backToConnect, /phantom/i.test(w.name));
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
      el('button', { class: 'btn mt', type: 'button', text: 'Use another wallet', onclick: function () { state.address = ''; renderConnect(); } }),
    ]);
  }

  function sign() {
    if (state.busy) return;
    state.busy = true;
    var btn = $('signbtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Check your wallet…'; }
    var bytes = new TextEncoder().encode(state.message);
    state.wallet.sign(state.conn, bytes)
      .then(function (sig) {
        if (!sig || sig.length !== 64) throw new Error('The wallet did not return a valid signature.');
        show([el('p', { class: 'center' }, [el('span', { class: 'spinner inline' }), 'Verifying and giving your roles…'])]);
        return api('verify', { t: state.token, wallet: state.address, message: state.message, signature: toBase64(new Uint8Array(sig)) });
      })
      .then(function (r) {
        state.busy = false;
        try { sessionStorage.removeItem('vexo_hv_t'); } catch (e) { /* ignore */ }
        renderDone(r);
      })
      .catch(function (e) {
        state.busy = false;
        // the message is still valid: "Try again" signs again with the same wallet; a server answer that the
        // message no longer matches needs a fresh challenge -> connect again
        var stale = /does not match|connect your wallet/i.test(String((e && e.message) || ''));
        renderError(userText(e), stale ? backToConnect : renderSign, /phantom/i.test(state.wallet && state.wallet.name));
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
        : el('p', { class: 'center muted', text: 'Your wallet is linked, but it does not reach a holder tier in ' + (r.guildName || 'this server') + ' right now. Listed NFTs do not count.' }),
      r.complete === false ? el('div', { class: 'alert info', text: 'Some data could not be read just now. Press Refresh Roles in Discord in a few minutes.' }) : null,
      el('div', { class: 'alert ok', text: 'Done! Return to Discord. In other servers with Vexo, just press Refresh Roles: no need to verify again.' }),
      el('a', { class: 'btn primary', href: 'https://discord.com/app', rel: 'noopener noreferrer', text: 'Return to Discord' }),
    ]);
  }

  function userText(e) {
    var m = String((e && e.message) || e || '');
    if (/reject|denied|declin|cancel/i.test(m)) return 'You cancelled in the wallet. Nothing happened. You can try again.';
    if (/format|invalid input|-32000|not supported|unsupported/i.test(m)) return 'Your wallet could not show the message to sign (' + m.slice(0, 120) + '). Update the wallet app and try again, or use another wallet.';
    if (/locked|unlock/i.test(m)) return 'Your wallet is locked. Unlock it and try again.';
    if (/fetch|network/i.test(m)) return 'Network problem. Please check your connection and try again.';
    return m.slice(0, 300) || 'Something went wrong. Please try again.';
  }

  // ---------------------------------------------------------------- start
  function start() {
    if (!state.token) {
      step('connect');
      return show([errorBox('This link is invalid or has expired. Go back to Discord and press Verify Holder again.')]);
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
        // some wallets inject a moment after the page loads
        setTimeout(function () { scanLegacy(); if (!state.address && !state.busy) renderConnect(); }, 900);
      })
      .catch(function (e) {
        step('connect');
        show([errorBox(userText(e))]);
      });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
