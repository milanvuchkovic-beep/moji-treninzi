/* Protected Apps Script transport. GET is read-only; credentials NEVER enter URLs or exports. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TrackerRemote = api.create({ root, document: root.document, crypto: root.crypto,
    localStorage: () => root.localStorage, sessionStorage: () => root.sessionStorage });
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const CREDENTIAL_KEY = 'milan-tracker-owner-v1';
  function endpoint(value) {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'https:' || url.hostname !== 'script.google.com' || url.port || url.username || url.password || url.search || url.hash || !/^\/macros\/s\/[A-Za-z0-9_-]+\/exec\/?$/.test(url.pathname)) {
      throw new Error('Potrebna je puna Google Apps Script /exec adresa, bez dodatnih parametara.');
    }
    return url.href.replace(/\/$/, '');
  }
  function create(options) {
    const root = options.root, doc = options.document;
    const timer = options.setTimeout || setTimeout, cancelTimer = options.clearTimeout || clearTimeout;
    const pause = ms => new Promise(resolve => timer(resolve, ms));
    const capabilityCache = new Map();
    function nonce() {
      if (options.crypto && typeof options.crypto.randomUUID === 'function') return options.crypto.randomUUID();
      if (!options.crypto || typeof options.crypto.getRandomValues !== 'function') throw new Error('Pregledač ne podržava bezbedan identifikator zahteva. Koristi HTTPS i ažuriran pregledač.');
      return Array.from(options.crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
    }
    const storage = name => typeof options[name] === 'function' ? options[name]() : options[name];
    function readCredential(name, url) {
      try { const value = JSON.parse(storage(name).getItem(CREDENTIAL_KEY) || 'null'); return value && value.url === url && typeof value.key === 'string' ? value.key : ''; }
      catch (_) { return ''; }
    }
    function ownerKey(url) { return readCredential('sessionStorage', url) || readCredential('localStorage', url); }
    function setKey(url, key, remember) {
      url = endpoint(url); key = String(key || '').trim();
      if (key && (key.length < 32 || key.length > 256 || /[\s\x00-\x1f]/.test(key))) throw new Error('Nalepi ceo vlasnički ključ iz privatnog Apps Script execution log-a.');
      // Store first, remove older alternatives second. A storage failure never claims success.
      const target = remember ? 'localStorage' : 'sessionStorage';
      if (key) storage(target).setItem(CREDENTIAL_KEY, JSON.stringify({ url, key }));
      else storage(target).removeItem(CREDENTIAL_KEY);
      storage(remember ? 'sessionStorage' : 'localStorage').removeItem(CREDENTIAL_KEY);
      capabilityCache.delete(url);
      return { remembered: Boolean(remember), hasKey: Boolean(key) };
    }
    function forgetKey() {
      let failure;
      for (const name of ['sessionStorage', 'localStorage']) try { storage(name).removeItem(CREDENTIAL_KEY); } catch (error) { failure = error; }
      if (failure) throw failure;
    }
    function jsonp(url, fields) {
      return new Promise((resolve, reject) => {
        const callback = '__mt_' + nonce().replace(/-/g, '');
        const script = doc.createElement('script');
        const target = new URL(endpoint(url));
        Object.entries({ ...fields, callback, t: Date.now() }).forEach(([name, value]) => target.searchParams.set(name, String(value)));
        let done = false, timeout;
        function finish(error, value) {
          if (done) return; done = true;
          cancelTimer(timeout); script.remove();
          // A late network response must not trigger an undefined-callback exception.
          root[callback] = function () {};
          const cleanup = timer(() => { delete root[callback]; }, 30000);
          if (cleanup && cleanup.unref) cleanup.unref();
          if (error) reject(error); else resolve(value);
        }
        root[callback] = value => finish(null, value);
        script.onerror = () => finish(new Error('Apps Script ne vraća podržan odgovor. Proveri novu verziju deployment-a.'));
        timeout = timer(() => finish(new Error('Apps Script nije odgovorio. Proveri /exec adresu i novu verziju deployment-a.')), options.requestTimeout || 8000);
        script.src = target.href; script.referrerPolicy = 'no-referrer';
        (doc.head || doc.body).appendChild(script);
      });
    }
    function supported(caps) {
      return caps && caps.ok === true && caps.protocol === 2 && caps.writeAuthRequired === true &&
        ['revisions', 'trash', 'restore', 'receipts'].every(feature => Array.isArray(caps.features) && caps.features.includes(feature));
    }
    async function capabilities(value, force) {
      const url = endpoint(value), cached = capabilityCache.get(url);
      if (!force && cached && Date.now() - cached.at < 60000) return { ...cached.value };
      const caps = await jsonp(url, { action: 'capabilities' });
      if (!supported(caps)) throw new Error('Ovaj deployment nema zaštićeni protokol 2. Ažuriraj Code.gs i objavi New version. Ništa nije poslato.');
      capabilityCache.set(url, { at: Date.now(), value: caps });
      return { ...caps };
    }
    function postForm(url, payload) {
      const frame = doc.createElement('iframe');
      frame.name = 'mt_post_' + nonce().replace(/-/g, ''); frame.hidden = true; frame.setAttribute('aria-hidden', 'true');
      const form = doc.createElement('form'); form.method = 'POST'; form.action = url; form.target = frame.name;
      form.acceptCharset = 'UTF-8'; form.hidden = true;
      const input = doc.createElement('input'); input.type = 'hidden'; input.name = 'payload'; input.value = JSON.stringify(payload);
      form.appendChild(input); doc.body.appendChild(frame); doc.body.appendChild(form);
      try { form.submit(); } catch (error) { form.remove(); frame.remove(); throw error; }
      // Do not use iframe load or elapsed time as evidence of a successful write.
      timer(() => { input.value = ''; form.remove(); }, 100);
      const cleanup = timer(() => frame.remove(), 60000);
      if (cleanup && cleanup.unref) cleanup.unref();
    }
    async function send(value, envelope) {
      const url = endpoint(value), caps = await capabilities(url);
      if (caps.writeConfigured !== true) throw new Error('Pokreni setupTracker u Apps Script editoru i objavi novu verziju. Upis je blokiran dok zaštita nije podešena.');
      const key = ownerKey(url);
      if (!key) { const error = new Error('Unesi vlasnički ključ u Podešavanja upisa. Podaci su i dalje samo na ovom uređaju.'); error.code = 'OWNER_KEY_REQUIRED'; throw error; }
      const requestId = nonce();
      const payload = { ...envelope, protocol: 2, requestId, writeKey: key };
      postForm(url, payload);
      const deadline = Date.now() + (options.writeTimeout || 30000);
      while (Date.now() < deadline) {
        await pause(options.pollDelay === undefined ? 900 : options.pollDelay);
        let receipt;
        try { receipt = await jsonp(url, { action: 'result', requestId }); }
        catch (_) { continue; }
        if (!receipt || receipt.protocol !== 2 || receipt.requestId !== requestId || receipt.pending === true || receipt.ok == null) continue;
        if (receipt.ok !== true) {
          const error = new Error(typeof receipt.error === 'string' ? receipt.error : 'Server nije prihvatio zahtev.');
          error.code = receipt.code || 'WRITE_REJECTED'; error.receipt = receipt; throw error;
        }
        return { ...receipt, submitted: true, confirmed: true };
      }
      const error = new Error('Zahtev je poslat, ali potvrda nije stigla. Ishod još nije poznat; bezbedan ponovni pokušaj koristi isti ID izmene.');
      error.code = 'CONFIRMATION_TIMEOUT'; error.submitted = true; throw error;
    }
    return Object.freeze({ endpoint, nonce, capabilities, send, setKey, forgetKey,
      hasKey(value) { try { return Boolean(ownerKey(endpoint(value))); } catch (_) { return false; } },
      cachedCapabilities(value) { try { const c = capabilityCache.get(endpoint(value)); return c ? { ...c.value } : null; } catch (_) { return null; } }
    });
  }
  return { create, endpoint, CREDENTIAL_KEY };
});
