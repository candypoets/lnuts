export function createDebugPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>lnuts diagnostics</title>
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23f6c453'/%3E%3Cpath d='M35 7 16 36h14l-2 21 20-31H34z' fill='%2317130a'/%3E%3C/svg%3E">
  <style>
    :root {
      color-scheme: dark;
      --bg: #0c0d0f;
      --panel: #15171b;
      --panel-2: #1b1e23;
      --line: #2b2f36;
      --text: #f5f3ee;
      --muted: #9ca3ad;
      --accent: #f6c453;
      --accent-2: #dca82f;
      --good: #75d89b;
      --bad: #ff8585;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background:
        radial-gradient(circle at 20% 0%, rgba(246, 196, 83, .09), transparent 30rem),
        var(--bg);
      color: var(--text);
      font: 15px/1.5 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    main { width: min(1040px, calc(100% - 32px)); margin: 0 auto; padding: 48px 0 80px; }
    header { display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; margin-bottom: 32px; }
    h1, h2, p { margin-top: 0; }
    h1 { margin-bottom: 5px; font: 700 clamp(28px, 5vw, 42px)/1.05 system-ui, sans-serif; letter-spacing: -.04em; }
    h2 { margin-bottom: 18px; font: 650 18px/1.2 system-ui, sans-serif; letter-spacing: -.01em; }
    .muted { color: var(--muted); }
    .status { display: flex; align-items: center; gap: 8px; padding-top: 8px; white-space: nowrap; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--muted); box-shadow: 0 0 0 4px rgba(156,163,173,.1); }
    .dot.good { background: var(--good); box-shadow: 0 0 0 4px rgba(117,216,155,.1); }
    .dot.bad { background: var(--bad); box-shadow: 0 0 0 4px rgba(255,133,133,.1); }
    .grid { display: grid; grid-template-columns: 1.15fr .85fr; gap: 18px; }
    .stack { display: grid; gap: 18px; }
    .panel { background: rgba(21, 23, 27, .94); border: 1px solid var(--line); border-radius: 14px; padding: 22px; box-shadow: 0 16px 60px rgba(0,0,0,.18); }
    label { display: block; margin-bottom: 7px; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .08em; }
    .row { display: flex; gap: 9px; }
    input {
      width: 100%;
      min-width: 0;
      border: 1px solid var(--line);
      border-radius: 9px;
      padding: 11px 12px;
      background: #0e1013;
      color: var(--text);
      font: inherit;
      outline: none;
    }
    input:focus { border-color: var(--accent-2); box-shadow: 0 0 0 3px rgba(246,196,83,.1); }
    button {
      border: 0;
      border-radius: 9px;
      padding: 11px 14px;
      background: var(--accent);
      color: #17130a;
      font: 700 13px/1 ui-monospace, monospace;
      cursor: pointer;
      white-space: nowrap;
    }
    button:hover { background: #ffd36f; }
    button.secondary { border: 1px solid var(--line); background: var(--panel-2); color: var(--text); }
    button.small { padding: 7px 9px; font-size: 11px; }
    .button-row { display: flex; flex-wrap: wrap; gap: 9px; margin-top: 10px; }
    .message { min-height: 23px; margin: 10px 0 0; font-size: 13px; }
    .message.error { color: var(--bad); }
    .message.success { color: var(--good); }
    dl { display: grid; gap: 14px; margin: 0; }
    dt { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .06em; }
    dd { margin: 3px 0 0; overflow-wrap: anywhere; }
    code { color: #f8d987; }
    .claims { display: grid; gap: 12px; margin-top: 16px; }
    .claim { border: 1px solid var(--line); border-radius: 11px; padding: 15px; background: #111317; }
    .claim-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 13px; }
    .address { font: 700 17px/1.3 system-ui, sans-serif; overflow-wrap: anywhere; }
    .field { margin-top: 10px; }
    .value-row { display: flex; align-items: flex-start; gap: 8px; }
    .value { flex: 1; min-width: 0; color: #d8dbe0; font-size: 12px; overflow-wrap: anywhere; }
    .empty { padding: 20px; border: 1px dashed var(--line); border-radius: 10px; color: var(--muted); text-align: center; }
    pre { margin: 12px 0 0; max-height: 280px; overflow: auto; border: 1px solid var(--line); border-radius: 9px; padding: 12px; background: #0e1013; color: #cfd4dc; font: 12px/1.55 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
    .hidden { display: none; }
    @media (max-width: 780px) {
      main { width: min(100% - 22px, 620px); padding-top: 28px; }
      header { display: block; }
      .status { margin-top: 14px; }
      .grid { grid-template-columns: 1fr; }
      .row { flex-direction: column; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <div>
        <h1>lnuts diagnostics</h1>
        <p class="muted">Inspect names, Lightning addresses, and LNURL-pay responses.</p>
      </div>
      <div class="status"><span id="status-dot" class="dot"></span><span id="status-text">Connecting…</span></div>
    </header>

    <div class="grid">
      <div class="stack">
        <section class="panel">
          <h2>Your claimed name</h2>
          <label for="pubkey">Nostr public key (npub or 64-character hex)</label>
          <div class="row">
            <input id="pubkey" autocomplete="off" spellcheck="false" placeholder="npub1… or hex pubkey">
            <button id="load" type="button">Load name</button>
          </div>
          <div class="button-row">
            <button id="connect" class="secondary" type="button">Use Nostr extension</button>
          </div>
          <p id="identity-message" class="message"></p>
          <div id="claims" class="claims"><div class="empty">Connect your signer or enter a public key.</div></div>
        </section>

        <section class="panel">
          <h2>Probe an address</h2>
          <label for="alias">Alias</label>
          <div class="row">
            <input id="alias" autocomplete="off" spellcheck="false" placeholder="alice">
            <button id="probe" type="button">Fetch LNURL-pay</button>
          </div>
          <p id="probe-message" class="message"></p>
          <pre id="probe-output" class="hidden"></pre>
        </section>
      </div>

      <aside class="panel">
        <h2>Server configuration</h2>
        <dl>
          <div><dt>Lightning domain</dt><dd id="domain">—</dd></div>
          <div><dt>Public base URL</dt><dd id="base-url">—</dd></div>
          <div><dt>Cashu mint</dt><dd>Selected by each recipient</dd></div>
          <div><dt>NIP-57 zap signer</dt><dd id="zap-pubkey">disabled</dd></div>
          <div><dt>Nostr relays</dt><dd id="relays">—</dd></div>
          <div><dt>Claims / payments</dt><dd id="counts">—</dd></div>
        </dl>
      </aside>
    </div>
  </main>

  <script>
    const state = { config: null };
    const el = (id) => document.getElementById(id);

    function setMessage(id, text, type = '') {
      const node = el(id);
      node.textContent = text;
      node.className = 'message' + (type ? ' ' + type : '');
    }

    function copyButton(value) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary small';
      button.textContent = 'copy';
      button.addEventListener('click', async () => {
        await navigator.clipboard.writeText(value);
        button.textContent = 'copied';
        setTimeout(() => { button.textContent = 'copy'; }, 1200);
      });
      return button;
    }

    function valueField(label, value) {
      const field = document.createElement('div');
      field.className = 'field';
      const name = document.createElement('label');
      name.textContent = label;
      const row = document.createElement('div');
      row.className = 'value-row';
      const text = document.createElement('div');
      text.className = 'value';
      text.textContent = value;
      row.append(text, copyButton(value));
      field.append(name, row);
      return field;
    }

    function renderClaims(claims) {
      const root = el('claims');
      root.replaceChildren();
      if (!claims.length) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = 'No claimed name found for this public key.';
        root.append(empty);
        return;
      }

      for (const claim of claims) {
        const card = document.createElement('article');
        card.className = 'claim';
        const head = document.createElement('div');
        head.className = 'claim-head';
        const title = document.createElement('div');
        title.className = 'address';
        title.textContent = claim.lightningAddress;
        head.append(title, copyButton(claim.lightningAddress));
        card.append(
          head,
          valueField('LNURL-pay endpoint', claim.lnurlpUrl),
          valueField('Encoded LNURL', claim.lnurl),
          valueField('Mint', claim.mint_url),
        );
        if (claim.relay_url) card.append(valueField('Preferred relay', claim.relay_url));
        root.append(card);
      }
    }

    async function loadClaims() {
      const pubkey = el('pubkey').value.trim();
      if (!pubkey) return setMessage('identity-message', 'Enter a public key first.', 'error');
      setMessage('identity-message', 'Loading…');
      try {
        const response = await fetch('/api/aliases?pubkey=' + encodeURIComponent(pubkey));
        const body = await response.json();
        if (!response.ok || body.status !== 'success') throw new Error(body.reason || 'Request failed');
        renderClaims(body.data || []);
        setMessage('identity-message', (body.data || []).length ? 'Claimed name found.' : 'No claimed name found.', 'success');
      } catch (error) {
        renderClaims([]);
        setMessage('identity-message', error.message, 'error');
      }
    }

    async function connectSigner() {
      if (!window.nostr?.getPublicKey) {
        return setMessage('identity-message', 'No NIP-07 Nostr browser extension was found.', 'error');
      }
      try {
        const pubkey = await window.nostr.getPublicKey();
        el('pubkey').value = pubkey;
        await loadClaims();
      } catch (error) {
        setMessage('identity-message', error.message || 'The signer request was rejected.', 'error');
      }
    }

    async function probeAlias() {
      const alias = el('alias').value.trim();
      if (!alias) return setMessage('probe-message', 'Enter an alias first.', 'error');
      setMessage('probe-message', 'Fetching…');
      el('probe-output').classList.add('hidden');
      try {
        const response = await fetch('/.well-known/lnurlp/' + encodeURIComponent(alias));
        const body = await response.json();
        el('probe-output').textContent = JSON.stringify(body, null, 2);
        el('probe-output').classList.remove('hidden');
        if (!response.ok || body.status === 'ERROR') throw new Error(body.reason || 'Request failed');
        setMessage('probe-message', 'Valid LNURL-pay response received.', 'success');
      } catch (error) {
        setMessage('probe-message', error.message, 'error');
      }
    }

    async function loadConfig() {
      try {
        const response = await fetch('/api/lnuts/status');
        const body = await response.json();
        if (!response.ok || body.status !== 'success') throw new Error(body.reason || 'Unavailable');
        state.config = body.data;
        el('domain').textContent = body.data.domain;
        el('base-url').textContent = body.data.baseUrl;
        el('zap-pubkey').textContent = body.data.zapPubkey || 'disabled';
        el('relays').textContent = body.data.nostrRelays.join(', ') || 'none';
        el('counts').textContent = body.data.counts.claims + ' / ' + body.data.counts.payments;
        el('status-dot').className = 'dot good';
        el('status-text').textContent = 'Server reachable';
      } catch (error) {
        el('status-dot').className = 'dot bad';
        el('status-text').textContent = 'Server error';
        setMessage('identity-message', error.message, 'error');
      }
    }

    el('load').addEventListener('click', loadClaims);
    el('connect').addEventListener('click', connectSigner);
    el('probe').addEventListener('click', probeAlias);
    el('pubkey').addEventListener('keydown', (event) => { if (event.key === 'Enter') loadClaims(); });
    el('alias').addEventListener('keydown', (event) => { if (event.key === 'Enter') probeAlias(); });
    loadConfig();
  </script>
</body>
</html>`;
}
