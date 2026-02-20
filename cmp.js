(function () {
  'use strict';

  var memoryStore = {};

  function safe(fn, fallback) {
    try {
      return fn();
    } catch (e) {
      return fallback;
    }
  }

  function isObj(value) {
    return Object.prototype.toString.call(value) === '[object Object]';
  }

  function deepMerge(base, extra) {
    var out = {};
    var key;
    for (key in base) {
      if (Object.prototype.hasOwnProperty.call(base, key)) {
        out[key] = base[key];
      }
    }
    if (!isObj(extra)) return out;
    for (key in extra) {
      if (Object.prototype.hasOwnProperty.call(extra, key)) {
        if (isObj(out[key]) && isObj(extra[key])) {
          out[key] = deepMerge(out[key], extra[key]);
        } else {
          out[key] = extra[key];
        }
      }
    }
    return out;
  }

  var defaults = {
    cookieName: 'cmp_consent',
    localStorageKey: 'cmp_consent',
    policyVersion: '1.0.0',
    ui: {
      title: 'We value your privacy',
      description: 'We use cookies to improve your experience. You can accept all cookies, reject non-essential cookies, or customize your preferences.',
      settingsTitle: 'Cookie settings',
      acceptAll: 'Accept all',
      rejectAll: 'Reject non-essential',
      customize: 'Customize',
      save: 'Save preferences',
      close: 'Close',
      openSettings: 'Cookie settings'
    },
    debug: {
      enabled: false
    }
  };

  var userCfg = safe(function () {
    return window.CMP_CONFIG;
  }, null);
  var config = deepMerge(defaults, isObj(userCfg) ? userCfg : {});

  function log() {
    if (!config.debug || config.debug.enabled !== true) return;
    var args = Array.prototype.slice.call(arguments);
    args.unshift('[CMP]');
    safe(function () {
      console.log.apply(console, args);
    });
  }

  var storage = {
    get: function (key) {
      var raw = null;

      raw = safe(function () {
        return window.localStorage.getItem(key);
      }, null);
      if (raw) return raw;

      raw = safe(function () {
        var name = encodeURIComponent(key) + '=';
        var decoded = document.cookie || '';
        var parts = decoded.split(';');
        for (var i = 0; i < parts.length; i++) {
          var part = parts[i].trim();
          if (part.indexOf(name) === 0) {
            return decodeURIComponent(part.substring(name.length));
          }
        }
        return null;
      }, null);
      if (raw) return raw;

      if (Object.prototype.hasOwnProperty.call(memoryStore, key)) {
        return memoryStore[key];
      }
      return null;
    },
    set: function (key, value) {
      var ok = false;
      ok = safe(function () {
        window.localStorage.setItem(key, value);
        return true;
      }, false);
      if (ok) return true;

      ok = safe(function () {
        var maxAge = 60 * 60 * 24 * 365;
        document.cookie = encodeURIComponent(key) + '=' + encodeURIComponent(value) + '; path=/; max-age=' + maxAge + '; SameSite=Lax';
        return true;
      }, false);
      if (ok) return true;

      memoryStore[key] = value;
      return true;
    },
    remove: function (key) {
      safe(function () {
        window.localStorage.removeItem(key);
      });
      safe(function () {
        document.cookie = encodeURIComponent(key) + '=; path=/; max-age=0; SameSite=Lax';
      });
      delete memoryStore[key];
    }
  };

  var CONSENT_KEYS = ['necessary', 'analytics', 'marketing', 'preferences'];

  function nowIso() {
    return safe(function () {
      return new Date().toISOString();
    }, '');
  }

  function defaultConsent() {
    return {
      necessary: true,
      analytics: false,
      marketing: false,
      preferences: false
    };
  }

  function sanitizeConsent(input) {
    var d = defaultConsent();
    var src = isObj(input) ? input : {};
    return {
      necessary: true,
      analytics: !!src.analytics,
      marketing: !!src.marketing,
      preferences: !!src.preferences
    };
  }

  function consentModeFromState(state) {
    var analytics = state.analytics === true ? 'granted' : 'denied';
    var ads = state.marketing === true ? 'granted' : 'denied';
    var prefs = state.preferences === true ? 'granted' : 'denied';
    return {
      ad_storage: ads,
      ad_user_data: ads,
      ad_personalization: ads,
      analytics_storage: analytics,
      functionality_storage: prefs,
      personalization_storage: prefs,
      security_storage: 'granted'
    };
  }

  function fullStatePayload(consent, source) {
    return {
      policyVersion: config.policyVersion,
      consent: {
        necessary: !!consent.necessary,
        analytics: !!consent.analytics,
        marketing: !!consent.marketing,
        preferences: !!consent.preferences
      },
      consentMode: consentModeFromState(consent),
      source: source || 'system',
      timestamp: nowIso(),
      hasUserChoice: source === 'user'
    };
  }

  function pushDataLayer(eventName, payload) {
    safe(function () {
      if (!Array.isArray(window.dataLayer)) {
        window.dataLayer = [];
      }
      var evt = {
        event: eventName,
        cmp: payload,
        cmp_policy_version: payload.policyVersion,
        cmp_consent: payload.consent,
        cmp_consent_mode: payload.consentMode,
        cmp_source: payload.source,
        cmp_timestamp: payload.timestamp,
        cmp_has_user_choice: payload.hasUserChoice
      };
      window.dataLayer.push(evt);
    });
  }

  function applyConsentMode(consent, phase) {
    var mode = consentModeFromState(consent);

    safe(function () {
      if (typeof window.gtag === 'function') {
        if (phase === 'default') {
          window.gtag('consent', 'default', deepMerge(mode, { wait_for_update: 500 }));
        } else {
          window.gtag('consent', 'update', mode);
        }
      }
    });

    return mode;
  }

  function serializeRecord(record) {
    return safe(function () {
      return JSON.stringify(record);
    }, '');
  }

  function parseRecord(raw) {
    if (!raw) return null;
    return safe(function () {
      var parsed = JSON.parse(raw);
      if (!isObj(parsed)) return null;
      return parsed;
    }, null);
  }

  function loadRecord() {
    var raw = storage.get(config.localStorageKey);
    if (!raw) raw = storage.get(config.cookieName);
    var parsed = parseRecord(raw);
    if (!parsed) return null;

    var version = parsed.policyVersion;
    if (version !== config.policyVersion) {
      log('Policy version changed; forcing re-consent.', version, '->', config.policyVersion);
      return null;
    }

    return {
      policyVersion: version,
      consent: sanitizeConsent(parsed.consent),
      updatedAt: parsed.updatedAt || ''
    };
  }

  function saveRecord(consent) {
    var record = {
      policyVersion: config.policyVersion,
      consent: sanitizeConsent(consent),
      updatedAt: nowIso()
    };
    var serialized = serializeRecord(record);
    if (!serialized) return;
    storage.set(config.localStorageKey, serialized);
    storage.set(config.cookieName, serialized);
  }

  function removeRecord() {
    storage.remove(config.localStorageKey);
    storage.remove(config.cookieName);
  }

  if (config.debug && config.debug.enabled === true) {
    safe(function () {
      window.CMP_DEBUG = window.CMP_DEBUG || {};
      window.CMP_DEBUG.reset = function () {
        removeRecord();
        log('Consent storage reset. Reloading page.');
        safe(function () {
          window.location.reload();
        });
      };
      window.CMP_DEBUG.getConfig = function () {
        return config;
      };
    });
  }

  var host = document.createElement('div');
  host.id = 'cmp-host';
  safe(function () {
    document.body.appendChild(host);
  });
  var shadowRoot = safe(function () {
    return host.attachShadow({ mode: 'open' });
  }, null);
  if (!shadowRoot) {
    log('Shadow root could not be created; aborting safely.');
    return;
  }

  var style = document.createElement('style');
  style.textContent = '' +
    ':host, * { box-sizing: border-box; }' +
    '.cmp-root { font-family: Arial, sans-serif; color: #000; }' +
    '.cmp-hidden { display: none !important; }' +
    '.cmp-banner {' +
      'position: fixed; left: 0; right: 0; bottom: 0; z-index: 999998;' +
      'background: #fff; color: #000; border-top: 1px solid #000;' +
      'padding: 12px;' +
      'display: flex; flex-direction: column; gap: 12px;' +
      'max-height: 100vh; overflow: auto;' +
    '}' +
    '.cmp-banner-text { font-size: 14px; line-height: 1.4; }' +
    '.cmp-actions { display: flex; flex-direction: column; gap: 8px; }' +
    '.cmp-btn {' +
      'border: 1px solid #000; background: #fff; color: #000;' +
      'padding: 10px 12px; font-size: 14px; cursor: pointer; width: 100%;' +
    '}' +
    '.cmp-btn-primary { background: #000; color: #fff; }' +
    '.cmp-btn:focus { outline: 2px solid #000; outline-offset: 2px; }' +
    '.cmp-settings-link {' +
      'position: fixed; bottom: 8px; left: 8px; z-index: 999999;' +
      'background: #fff; color: #000; border: 1px solid #000;' +
      'padding: 8px 10px; font-size: 12px; text-decoration: none; cursor: pointer;' +
    '}' +
    '.cmp-overlay {' +
      'position: fixed; inset: 0; z-index: 999999; background: rgba(0,0,0,0.65);' +
      'display: flex; align-items: flex-end; justify-content: center; padding: 12px;' +
    '}' +
    '.cmp-modal {' +
      'width: 100%; max-width: 640px; max-height: calc(100vh - 24px); overflow: auto;' +
      'background: #fff; color: #000; border: 1px solid #000; display: flex; flex-direction: column;' +
    '}' +
    '.cmp-modal-header { display: flex; justify-content: space-between; align-items: center; padding: 12px; border-bottom: 1px solid #000; }' +
    '.cmp-modal-title { margin: 0; font-size: 18px; }' +
    '.cmp-close { border: 1px solid #000; background: #fff; color: #000; cursor: pointer; padding: 4px 8px; }' +
    '.cmp-modal-body { padding: 12px; display: flex; flex-direction: column; gap: 10px; }' +
    '.cmp-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; border: 1px solid #000; padding: 10px; }' +
    '.cmp-row label { font-size: 14px; font-weight: 700; }' +
    '.cmp-row small { display: block; font-size: 12px; font-weight: 400; margin-top: 2px; }' +
    '.cmp-modal-footer { padding: 12px; border-top: 1px solid #000; display: flex; flex-direction: column; gap: 8px; }' +
    '@media (min-width: 700px) {' +
      '.cmp-banner { padding: 16px 20px; flex-direction: row; align-items: center; justify-content: space-between; }' +
      '.cmp-banner-text { max-width: 70%; }' +
      '.cmp-actions { flex-direction: row; width: auto; }' +
      '.cmp-btn { width: auto; min-width: 120px; }' +
      '.cmp-overlay { align-items: center; }' +
      '.cmp-modal-footer { flex-direction: row; justify-content: flex-end; }' +
    '}';

  var root = document.createElement('div');
  root.className = 'cmp-root';
  root.innerHTML = '' +
    '<div class="cmp-banner cmp-hidden" id="cmp-banner">' +
      '<div class="cmp-banner-text">' +
        '<strong></strong>' +
        '<div class="cmp-description"></div>' +
      '</div>' +
      '<div class="cmp-actions">' +
        '<button type="button" class="cmp-btn cmp-btn-primary" id="cmp-accept"></button>' +
        '<button type="button" class="cmp-btn" id="cmp-reject"></button>' +
        '<button type="button" class="cmp-btn" id="cmp-customize"></button>' +
      '</div>' +
    '</div>' +
    '<button type="button" class="cmp-settings-link" id="cmp-settings-link"></button>' +
    '<div class="cmp-overlay cmp-hidden" id="cmp-overlay">' +
      '<div class="cmp-modal" id="cmp-modal" role="dialog" aria-modal="true" aria-label="Cookie settings" tabindex="-1">' +
        '<div class="cmp-modal-header">' +
          '<h2 class="cmp-modal-title" id="cmp-modal-title"></h2>' +
          '<button type="button" class="cmp-close" id="cmp-close"></button>' +
        '</div>' +
        '<div class="cmp-modal-body">' +
          '<div class="cmp-row">' +
            '<div><label for="cmp-necessary">Strictly necessary</label><small>Required for basic website functionality.</small></div>' +
            '<input id="cmp-necessary" type="checkbox" checked disabled />' +
          '</div>' +
          '<div class="cmp-row">' +
            '<div><label for="cmp-analytics">Analytics</label><small>Helps us measure and improve performance.</small></div>' +
            '<input id="cmp-analytics" type="checkbox" />' +
          '</div>' +
          '<div class="cmp-row">' +
            '<div><label for="cmp-marketing">Marketing</label><small>Used for ads and campaign measurement.</small></div>' +
            '<input id="cmp-marketing" type="checkbox" />' +
          '</div>' +
          '<div class="cmp-row">' +
            '<div><label for="cmp-preferences">Preferences</label><small>Stores your display and feature preferences.</small></div>' +
            '<input id="cmp-preferences" type="checkbox" />' +
          '</div>' +
        '</div>' +
        '<div class="cmp-modal-footer">' +
          '<button type="button" class="cmp-btn cmp-btn-primary" id="cmp-save"></button>' +
          '<button type="button" class="cmp-btn" id="cmp-modal-reject"></button>' +
          '<button type="button" class="cmp-btn" id="cmp-modal-accept"></button>' +
        '</div>' +
      '</div>' +
    '</div>';

  shadowRoot.appendChild(style);
  shadowRoot.appendChild(root);

  var els = {
    banner: shadowRoot.getElementById('cmp-banner'),
    overlay: shadowRoot.getElementById('cmp-overlay'),
    modal: shadowRoot.getElementById('cmp-modal'),
    modalTitle: shadowRoot.getElementById('cmp-modal-title'),
    modalClose: shadowRoot.getElementById('cmp-close'),
    bannerTitle: shadowRoot.querySelector('.cmp-banner-text strong'),
    bannerDescription: shadowRoot.querySelector('.cmp-description'),
    accept: shadowRoot.getElementById('cmp-accept'),
    reject: shadowRoot.getElementById('cmp-reject'),
    customize: shadowRoot.getElementById('cmp-customize'),
    settingsLink: shadowRoot.getElementById('cmp-settings-link'),
    save: shadowRoot.getElementById('cmp-save'),
    modalAccept: shadowRoot.getElementById('cmp-modal-accept'),
    modalReject: shadowRoot.getElementById('cmp-modal-reject'),
    analytics: shadowRoot.getElementById('cmp-analytics'),
    marketing: shadowRoot.getElementById('cmp-marketing'),
    preferences: shadowRoot.getElementById('cmp-preferences')
  };

  els.bannerTitle.textContent = config.ui.title;
  els.bannerDescription.textContent = config.ui.description;
  els.accept.textContent = config.ui.acceptAll;
  els.reject.textContent = config.ui.rejectAll;
  els.customize.textContent = config.ui.customize;
  els.modalTitle.textContent = config.ui.settingsTitle;
  els.modalClose.textContent = config.ui.close;
  els.settingsLink.textContent = config.ui.openSettings;
  els.save.textContent = config.ui.save;
  els.modalAccept.textContent = config.ui.acceptAll;
  els.modalReject.textContent = config.ui.rejectAll;

  var focusablesSelector = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
  var previousFocused = null;

  function getModalConsentFromInputs() {
    return sanitizeConsent({
      necessary: true,
      analytics: els.analytics.checked,
      marketing: els.marketing.checked,
      preferences: els.preferences.checked
    });
  }

  function setModalInputs(consent) {
    var c = sanitizeConsent(consent);
    els.analytics.checked = c.analytics;
    els.marketing.checked = c.marketing;
    els.preferences.checked = c.preferences;
  }

  function showBanner(show) {
    if (show) {
      els.banner.classList.remove('cmp-hidden');
    } else {
      els.banner.classList.add('cmp-hidden');
    }
  }

  function openModal() {
    previousFocused = safe(function () { return document.activeElement; }, null);
    els.overlay.classList.remove('cmp-hidden');
    setTimeout(function () {
      var focusables = els.modal.querySelectorAll(focusablesSelector);
      if (focusables.length > 0) {
        safe(function () { focusables[0].focus(); });
      } else {
        safe(function () { els.modal.focus(); });
      }
    }, 0);
  }

  function closeModal() {
    els.overlay.classList.add('cmp-hidden');
    if (previousFocused && typeof previousFocused.focus === 'function') {
      safe(function () { previousFocused.focus(); });
    }
  }

  function handleFocusTrap(e) {
    if (e.key !== 'Tab') return;
    var focusables = els.modal.querySelectorAll(focusablesSelector);
    if (!focusables.length) {
      e.preventDefault();
      return;
    }

    var first = focusables[0];
    var last = focusables[focusables.length - 1];
    var active = safe(function () { return shadowRoot.activeElement || document.activeElement; }, null);

    if (e.shiftKey) {
      if (active === first || active === els.modal) {
        e.preventDefault();
        safe(function () { last.focus(); });
      }
    } else if (active === last) {
      e.preventDefault();
      safe(function () { first.focus(); });
    }
  }

  function onEscClose(e) {
    if (e.key === 'Escape') {
      closeModal();
    }
  }

  function applyAndPublish(consent, source) {
    var c = sanitizeConsent(consent);
    saveRecord(c);
    applyConsentMode(c, 'update');
    var payload = fullStatePayload(c, source);
    pushDataLayer('cmp_consent_update', payload);
    log('Consent updated', payload);
    showBanner(false);
    setModalInputs(c);
  }

  function acceptAll(source) {
    applyAndPublish({ necessary: true, analytics: true, marketing: true, preferences: true }, source || 'user');
    closeModal();
  }

  function rejectAll(source) {
    applyAndPublish({ necessary: true, analytics: false, marketing: false, preferences: false }, source || 'user');
    closeModal();
  }

  els.accept.addEventListener('click', function () { acceptAll('user'); });
  els.reject.addEventListener('click', function () { rejectAll('user'); });
  els.customize.addEventListener('click', function () { openModal(); });
  els.settingsLink.addEventListener('click', function () { openModal(); });
  els.modalClose.addEventListener('click', function () { closeModal(); });
  els.save.addEventListener('click', function () {
    applyAndPublish(getModalConsentFromInputs(), 'user');
    closeModal();
  });
  els.modalAccept.addEventListener('click', function () { acceptAll('user'); });
  els.modalReject.addEventListener('click', function () { rejectAll('user'); });
  els.overlay.addEventListener('click', function (e) {
    if (e.target === els.overlay) {
      closeModal();
    }
  });

  els.modal.addEventListener('keydown', handleFocusTrap);
  els.overlay.addEventListener('keydown', onEscClose);

  var deniedDefault = defaultConsent();
  applyConsentMode(deniedDefault, 'default');
  pushDataLayer('cmp_loaded', fullStatePayload(deniedDefault, 'system'));

  var stored = loadRecord();
  if (stored && stored.consent) {
    setModalInputs(stored.consent);
    applyConsentMode(stored.consent, 'update');
    pushDataLayer('cmp_consent_restored', fullStatePayload(stored.consent, 'stored'));
    showBanner(false);
  } else {
    setModalInputs(defaultConsent());
    showBanner(true);
  }
})();
