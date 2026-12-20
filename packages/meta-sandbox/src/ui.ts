// Pages and scripts the sandbox serves to browsers. A development tool, not product UI: plain
// HTML and vanilla JS, so it needs no build step. Every page says "Sandbox" so nobody mistakes
// it for Meta.

import type { SandboxPage } from './state';

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `
  :root { color-scheme: light; --ink: #1d1d1f; --muted: #6b6b70; --line: #e6e4df; --paper: #fbfaf7;
    --card: #ffffff; --accent: #1f6f4a; --accent-soft: #e3f2ea; --warn: #9a3b1b; --warn-soft: #fbe9e2;
    --bubble-in: #ffffff; --bubble-out: #e3f2ea; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--ink); background: var(--paper); }
  h1 { font-size: 18px; margin: 0; } h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin: 0 0 8px; }
  button, select, input, textarea { font: inherit; }
  button { border: 1px solid var(--line); background: var(--card); border-radius: 8px; padding: 6px 12px; cursor: pointer; }
  button:hover { border-color: var(--ink); }
  button.primary { background: var(--ink); color: #fff; border-color: var(--ink); }
  button:disabled { opacity: .5; cursor: default; }
  input, select, textarea { border: 1px solid var(--line); border-radius: 8px; padding: 6px 10px; background: var(--card); }
  .badge { display: inline-block; font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: var(--warn-soft); color: var(--warn); }
`;

/** The fake Facebook JS SDK: `FB.init` and `FB.login`, opening the sandbox's popups. */
export function sdkScript(sandboxUrl: string, facebookConfigId = ''): string {
  return `/* Setubandh AI Meta sandbox: fake Facebook JS SDK (development only). */
(function () {
  var SANDBOX = ${JSON.stringify(sandboxUrl)};
  var FACEBOOK_CONFIG = ${JSON.stringify(facebookConfigId)};
  var appId = '';
  window.FB = {
    init: function (params) { appId = (params && params.appId) || ''; },
    login: function (callback, options) {
      var configId = (options && options.config_id) || '';
      // The Pages configuration opens Facebook Login (M1-24); any other, Embedded Signup.
      var dialog = FACEBOOK_CONFIG && configId === FACEBOOK_CONFIG ? 'facebook-login' : 'embedded-signup';
      var url = SANDBOX + '/dialog/' + dialog + '?app_id=' + encodeURIComponent(appId) +
        '&config_id=' + encodeURIComponent((options && options.config_id) || '') +
        '&origin=' + encodeURIComponent(window.location.origin);
      var popup = window.open(url, 'sandbox_embedded_signup', 'width=520,height=680');
      var done = false;
      var timer;
      function finish(response) {
        if (done) return;
        done = true;
        window.removeEventListener('message', onMessage);
        clearInterval(timer);
        callback(response);
      }
      function onMessage(event) {
        if (event.origin !== SANDBOX) return;
        var data = event.data;
        if (!data || data.type !== 'SANDBOX_FB_LOGIN') return;
        finish(data.code ? { status: 'connected', authResponse: { code: data.code } }
                         : { status: 'unknown', authResponse: null });
      }
      window.addEventListener('message', onMessage);
      timer = setInterval(function () {
        if (!popup || popup.closed) {
          clearInterval(timer);
          setTimeout(function () { finish({ status: 'unknown', authResponse: null }); }, 500);
        }
      }, 400);
    }
  };
  if (typeof window.fbAsyncInit === 'function') setTimeout(window.fbAsyncInit, 0);
})();
`;
}

/** The Facebook Login popup (M1-24): the person allows access to their Pages, or cancels. */
export function facebookLoginPage(pages: SandboxPage[]): string {
  const rows = pages
    .map(
      (p) =>
        `<li><strong>${escapeHtml(p.name)}</strong> · ${
          p.instagram
            ? `Instagram @${escapeHtml(p.instagram.username)}`
            : 'no Instagram professional account'
        }</li>`,
    )
    .join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sandbox: Facebook Login</title>
<style>${STYLE}
  main { max-width: 440px; margin: 32px auto; background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 24px; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 24px; }
  p, li { color: var(--muted); }
</style></head>
<body><main>
  <span class="badge">Sandbox, not Meta</span>
  <h1 style="margin-top:12px">Continue with Facebook</h1>
  <p>This stands in for Facebook Login for Business. No Meta account is used. The app will be able to read and reply to messages on these sandbox Pages:</p>
  <ul>${rows}</ul>
  <div class="actions">
    <button class="primary" type="button" id="allow">Allow access</button>
    <button type="button" id="cancel">Cancel</button>
  </div>
  <p id="status" role="status"></p>
</main>
<script>
  var params = new URLSearchParams(location.search);
  var target = params.get('origin') || '*';
  function end(code) {
    if (window.opener) window.opener.postMessage({ type: 'SANDBOX_FB_LOGIN', code: code || null }, target);
    setTimeout(function () { window.close(); }, 50);
  }
  document.getElementById('allow').addEventListener('click', function () {
    document.getElementById('allow').disabled = true;
    document.getElementById('status').textContent = 'Signing in...';
    fetch('/dialog/facebook-login', { method: 'POST' })
      .then(function (r) { return r.json(); })
      .then(function (a) { end(a.code); });
  });
  document.getElementById('cancel').addEventListener('click', function () { end(null); });
</script>
</body></html>`;
}

/** The Embedded Signup popup: pick a business name and number, then finish or cancel. */
export function embeddedSignupPage(): string {
  const number = `+91 9${String(Math.floor(Math.random() * 1e9))
    .padStart(9, '0')
    .replace(/(\d{4})(\d{5})/, '$1 $2')}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sandbox: Connect WhatsApp</title>
<style>${STYLE}
  main { max-width: 440px; margin: 32px auto; background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 24px; }
  label { display: block; margin: 16px 0 4px; font-weight: 600; }
  input { width: 100%; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 24px; }
  p { color: var(--muted); }
</style></head>
<body><main>
  <span class="badge">Sandbox, not Meta</span>
  <h1 style="margin-top:12px">Connect a WhatsApp number</h1>
  <p>This stands in for Meta's Embedded Signup. No Meta account is used. The number you pick here exists only in the sandbox.</p>
  <form id="form">
    <label for="businessName">Business display name</label>
    <input id="businessName" name="businessName" value="Sandbox Boutique" required>
    <label for="displayNumber">WhatsApp number</label>
    <input id="displayNumber" name="displayNumber" value="${number}" required>
    <div class="actions">
      <button class="primary" type="submit" id="finish">Connect number</button>
      <button type="button" id="onlyWaba">Finish without a number</button>
      <button type="button" id="cancel">Cancel</button>
    </div>
  </form>
  <p id="status" role="status"></p>
</main>
<script>
  var params = new URLSearchParams(location.search);
  var target = params.get('origin') || '*';
  function post(message) { if (window.opener) window.opener.postMessage(message, target); }
  function end(sessionInfo, code) {
    post(JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', version: '3', event: sessionInfo.event, data: sessionInfo.data || {} }));
    post({ type: 'SANDBOX_FB_LOGIN', code: code || null });
    setTimeout(function () { window.close(); }, 50);
  }
  document.getElementById('form').addEventListener('submit', function (event) {
    event.preventDefault();
    document.getElementById('finish').disabled = true;
    document.getElementById('status').textContent = 'Connecting...';
    fetch('/dialog/embedded-signup', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ businessName: businessName.value, displayNumber: displayNumber.value })
    }).then(function (r) { return r.json(); }).then(function (a) {
      end({ event: 'FINISH', data: { phone_number_id: a.phoneNumberId, waba_id: a.wabaId } }, a.code);
    });
  });
  document.getElementById('onlyWaba').addEventListener('click', function () {
    end({ event: 'FINISH_ONLY_WABA', data: { waba_id: '100000000000001' } }, 'SANDBOXCODE-no-number');
  });
  document.getElementById('cancel').addEventListener('click', function () {
    end({ event: 'CANCEL', data: { current_step: 'BUSINESS_SETUP' } }, null);
  });
</script>
</body></html>`;
}

/** The phone simulator: be the customer, send messages, watch the business reply. */
export function simulatorPage(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sandbox: WhatsApp simulator</title>
<style>${STYLE}
  header { display: flex; align-items: center; gap: 12px; padding: 14px 20px; border-bottom: 1px solid var(--line); background: var(--card); }
  header p { margin: 0; color: var(--muted); }
  .layout { display: grid; grid-template-columns: 300px 1fr 300px; gap: 16px; padding: 16px; height: calc(100vh - 62px); }
  .panel { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 14px; overflow: auto; }
  .list { list-style: none; margin: 0 0 16px; padding: 0; }
  .list li button { width: 100%; text-align: left; margin-bottom: 6px; display: block; }
  .list li button[aria-pressed="true"] { border-color: var(--ink); background: var(--accent-soft); }
  .small { font-size: 12px; color: var(--muted); }
  .chat { display: flex; flex-direction: column; }
  .thread { flex: 1; overflow: auto; background: #f3f1ec; border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
  .bubble { max-width: 70%; padding: 8px 12px; border-radius: 12px; background: var(--bubble-in); border: 1px solid var(--line); white-space: pre-wrap; word-break: break-word; }
  .bubble.out { align-self: flex-end; background: var(--bubble-out); }
  .bubble.in { align-self: flex-start; }
  .bubble img { max-width: 220px; display: block; border-radius: 8px; }
  .meta { font-size: 11px; color: var(--muted); margin-top: 4px; }
  .composer { display: grid; grid-template-columns: 130px 1fr auto; gap: 8px; margin-top: 12px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
  .empty { color: var(--muted); padding: 24px; text-align: center; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; } td { padding: 4px 2px; border-bottom: 1px solid var(--line); vertical-align: top; }
  .ok { color: var(--accent); } .bad { color: var(--warn); }
  @media (max-width: 1000px) { .layout { grid-template-columns: 1fr; height: auto; } }
</style></head>
<body>
<header><span class="badge">Sandbox, not Meta</span><h1>WhatsApp simulator</h1><p>Be the customer. Messages go to the app as signed Meta webhooks.</p></header>
<div class="layout">
  <section class="panel" aria-labelledby="numbers-h">
    <h2 id="numbers-h">Business numbers</h2>
    <ul class="list" id="phones"></ul>
    <h2>Customers</h2>
    <ul class="list" id="customers"></ul>
    <form id="newCustomer" class="row">
      <input id="ncName" placeholder="Name" aria-label="New customer name" style="flex:1;min-width:0">
      <input id="ncNumber" placeholder="919900112233" aria-label="New customer number" style="flex:1;min-width:0">
      <button type="submit">Add</button>
    </form>
  </section>
  <section class="panel chat" aria-labelledby="chat-h">
    <h2 id="chat-h">Conversation</h2>
    <div class="thread" id="thread" aria-live="polite"><div class="empty">Connect a number in the app (Settings, Channels), then pick it here.</div></div>
    <form class="composer" id="composer">
      <select id="kind" aria-label="Message type">
        <option value="text">Text</option><option value="image">Image</option><option value="voice">Voice note</option>
        <option value="document">Document</option><option value="location">Location</option>
        <option value="reaction">Reaction 👍</option><option value="unsupported">Unsupported</option>
      </select>
      <input id="text" placeholder="Type a message as the customer" aria-label="Message text">
      <button class="primary" type="submit" id="send">Send</button>
    </form>
    <div class="row">
      <button type="button" id="read">Customer reads replies</button>
      <button type="button" id="duplicate">Redeliver last message</button>
    </div>
  </section>
  <section class="panel" aria-labelledby="tools-h">
    <h2 id="tools-h">Simulate</h2>
    <label class="small" for="fail">Next business send fails with</label>
    <div class="row">
      <select id="fail" style="flex:1">
        <option value="">No failure</option>
        <option value="131047">131047 window closed</option>
        <option value="131026">131026 undeliverable</option>
        <option value="131048">131048 spam rate limit</option>
        <option value="131056">131056 pair rate limit</option>
        <option value="190">190 token expired</option>
      </select>
    </div>
    <div class="row">
      <button type="button" data-quality="YELLOW">Quality: yellow</button>
      <button type="button" data-quality="RED">Quality: red</button>
      <button type="button" data-quality="GREEN">Quality: green</button>
    </div>
    <h2 style="margin-top:16px">Webhooks sent</h2>
    <table><tbody id="deliveries"></tbody></table>
    <div class="row" style="margin-top:16px"><button type="button" id="reset">Reset sandbox</button></div>
  </section>
</div>
<script>
  var data = null, phoneId = localStorage.getItem('sb.phone'), customerId = localStorage.getItem('sb.customer');
  var lastInbound = null;
  function $(id) { return document.getElementById(id); }
  function api(path, body) {
    return fetch('/api/' + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); });
  }
  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function time(at) { return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
  function render() {
    if (!data) return;
    if (!phoneId && data.phones[0]) phoneId = data.phones[0].phoneNumberId;
    if (!customerId && data.customers[0]) customerId = data.customers[0].waId;
    var phones = $('phones'); phones.replaceChildren();
    if (!data.phones.length) phones.append(el('li', { class: 'small' }, 'No numbers yet. Connect WhatsApp in the app.'));
    data.phones.forEach(function (p) {
      var b = el('button', { type: 'button', 'aria-pressed': String(p.phoneNumberId === phoneId) });
      b.append(el('div', {}, p.verifiedName + ' · ' + p.displayNumber));
      b.append(el('div', { class: 'small' }, (p.registered ? 'registered' : 'not registered') + ' · ' + (p.subscribed ? 'subscribed' : 'not subscribed') + ' · ' + p.quality));
      b.onclick = function () { phoneId = p.phoneNumberId; localStorage.setItem('sb.phone', phoneId); render(); };
      var li = el('li'); li.append(b); phones.append(li);
    });
    var customers = $('customers'); customers.replaceChildren();
    data.customers.forEach(function (c) {
      var b = el('button', { type: 'button', 'aria-pressed': String(c.waId === customerId) }, c.name + ' · +' + c.waId);
      b.onclick = function () { customerId = c.waId; localStorage.setItem('sb.customer', customerId); render(); };
      var li = el('li'); li.append(b); customers.append(li);
    });
    var thread = $('thread'); var atBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 40;
    thread.replaceChildren();
    var messages = data.messages.filter(function (m) { return m.phoneNumberId === phoneId && m.customer === customerId; });
    lastInbound = null;
    if (!phoneId) thread.append(el('div', { class: 'empty' }, 'Connect a number in the app (Settings, Channels), then pick it here.'));
    else if (!messages.length) thread.append(el('div', { class: 'empty' }, 'No messages yet. Send one as the customer.'));
    messages.forEach(function (m) {
      if (m.direction === 'in') lastInbound = m;
      var b = el('div', { class: 'bubble ' + m.direction, 'data-testid': 'bubble-' + m.direction });
      if (m.type === 'image' && m.mediaId) b.append(el('img', { src: '/media/' + m.mediaId, alt: 'Image' }));
      if (m.type === 'audio' && m.mediaId) b.append(el('audio', { src: '/media/' + m.mediaId, controls: '' }));
      if (m.type === 'document' && m.mediaId) { var a = el('a', { href: '/media/' + m.mediaId, target: '_blank' }, 'Document'); b.append(a); }
      var label = m.text || (m.type === 'reaction' ? 'Reaction removed' : (m.type === 'text' ? '' : '[' + m.type + ']'));
      if (label) b.append(el('div', {}, label));
      b.append(el('div', { class: 'meta' }, time(m.at) + (m.direction === 'out' ? ' · ' + (m.status || 'accepted') : '')));
      thread.append(b);
    });
    if (atBottom) thread.scrollTop = thread.scrollHeight;
    $('fail').value = data.failNextSendCode ? String(data.failNextSendCode) : '';
    var rows = $('deliveries'); rows.replaceChildren();
    data.deliveries.slice(0, 15).forEach(function (d) {
      var tr = el('tr');
      tr.append(el('td', {}, time(d.at)));
      tr.append(el('td', {}, d.summary));
      tr.append(el('td', { class: d.status && d.status < 300 ? 'ok' : 'bad' }, d.status ? String(d.status) : 'unreachable'));
      rows.append(tr);
    });
    $('send').disabled = !phoneId || !customerId;
  }
  function refresh() { return api('state').then(function (s) { data = s; render(); }); }
  $('composer').addEventListener('submit', function (e) {
    e.preventDefault();
    var customer = data.customers.find(function (c) { return c.waId === customerId; });
    var kind = $('kind').value, body = { phoneNumberId: phoneId, customer: customer, kind: kind, text: $('text').value };
    if (kind === 'reaction') {
      // React to the business's last reply, or else to the last message in the chat.
      var chat = data.messages.filter(function (m) { return m.phoneNumberId === phoneId && m.customer === customerId && m.type !== 'reaction'; });
      var target = chat.filter(function (m) { return m.direction === 'out'; }).pop() || chat.pop();
      if (!target) { alert('Send a message first: a reaction needs a message to react to.'); return; }
      body.targetId = target.id; body.emoji = '👍';
    }
    api('inbound', body).then(function () { $('text').value = ''; refresh(); });
  });
  $('read').onclick = function () { api('read', { phoneNumberId: phoneId, customer: customerId }).then(refresh); };
  $('duplicate').onclick = function () {
    if (!lastInbound) return;
    var customer = data.customers.find(function (c) { return c.waId === customerId; });
    api('inbound', { phoneNumberId: phoneId, customer: customer, kind: lastInbound.type === 'audio' ? 'voice' : lastInbound.type, text: lastInbound.text || '', id: lastInbound.id }).then(refresh);
  };
  $('fail').onchange = function () { api('fail-next', { code: $('fail').value ? Number($('fail').value) : null }).then(refresh); };
  document.querySelectorAll('[data-quality]').forEach(function (b) {
    b.onclick = function () { api('quality', { phoneNumberId: phoneId, quality: b.getAttribute('data-quality') }).then(refresh); };
  });
  $('newCustomer').addEventListener('submit', function (e) {
    e.preventDefault();
    var number = $('ncNumber').value.replace(/\\D/g, '');
    if (!number) return;
    api('customers', { waId: number, name: $('ncName').value }).then(function (c) {
      if (!c.waId) { alert(c.error || 'Could not add the customer.'); return; }
      customerId = c.waId; localStorage.setItem('sb.customer', c.waId); $('ncName').value = ''; $('ncNumber').value = ''; refresh();
    });
  });
  $('reset').onclick = function () { if (confirm('Forget every number, message and webhook?')) api('reset', {}).then(function () { phoneId = null; customerId = null; localStorage.clear(); refresh(); }); };
  refresh(); setInterval(refresh, 1500);
</script>
</body></html>`;
}
