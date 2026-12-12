/**
 * SFX Composer — Global Pricing (INR & USD), Region Detection,
 * 23-Hour Server-Authoritative Countdown & Anonymized Conversion Tracking.
 */
(function (window, document) {
  'use strict';

  var DEFAULT_STARTS_AT_MS = Date.parse('2026-12-12T18:20:00Z');
  var DEFAULT_EXPIRES_AT_MS = Date.parse('2026-12-13T18:20:00Z');
  var CYCLE_DURATION_MS = 24 * 60 * 60 * 1000;
  var REGION_STORAGE_KEY = 'sfx_selected_region';

  // Closure-private server-synced state (cannot be tampered via localStorage)
  var startsAtMs = DEFAULT_STARTS_AT_MS;
  var expiresAtMs = DEFAULT_EXPIRES_AT_MS;
  var recurring24h = false;
  var serverOfferEnabled = true;
  var clockOffsetMs = 0;
  var syncedFromServer = false;
  var usdEnabled = true;
  var expiredEventSent = false;
  var initialized = false;
  var tickIntervalId = null;

  var pricing = {
    INR: {
      currency: 'INR',
      symbol: '₹',
      regular_display: '₹199',
      launch_display: '₹99',
      regular_minor: 19900,
      launch_minor: 9900,
      discount_percent: 50,
      gateway_ready: true
    },
    USD: {
      currency: 'USD',
      symbol: '$',
      regular_display: '$24.95',
      launch_display: '$3.99',
      regular_minor: 2495,
      launch_minor: 399,
      discount_percent: 84,
      gateway_ready: true
    }
  };

  function detectInitialRegion() {
    try {
      var saved = sessionStorage.getItem(REGION_STORAGE_KEY);
      if (saved === 'IN' || saved === 'INTL') return saved;
    } catch (_e) {}
    try {
      var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      if (/^(Asia\/Kolkata|Asia\/Calcutta)$/i.test(tz)) return 'IN';
      var lang = (navigator.language || '').toLowerCase();
      if (lang.endsWith('-in')) return 'IN';
      if (tz) return 'INTL';
    } catch (_e2) {}
    return 'IN';
  }

  var selectedRegion = detectInitialRegion(); // 'IN' | 'INTL'

  function pad2(n) {
    return n < 10 ? ('0' + n) : String(n);
  }

  function getServerNowMs() {
    return Date.now() + clockOffsetMs;
  }

  function getActiveCurrency() {
    return selectedRegion === 'INTL' ? 'USD' : 'INR';
  }

  function getOfferEndpoints() {
    var endpoints = [];
    var isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (isLocal) endpoints.push('/api/offer');
    var cfg = window.SFX_PAYMENT_SERVICE && typeof window.SFX_PAYMENT_SERVICE.getConfig === 'function'
      ? window.SFX_PAYMENT_SERVICE.getConfig()
      : null;
    var fnBase = (cfg && cfg.FUNCTIONS_URL) || 'https://wyjazmiihwjlrkggeeez.supabase.co/functions/v1';
    endpoints.push(fnBase + '/create-razorpay-order');
    return endpoints;
  }

  function trackEvent(eventName) {
    var isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (!isLocal) return; // Non-blocking local/serverless tracking when /api/offer is present
    try {
      fetch('/api/offer', {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'track',
          event_name: eventName,
          currency: getActiveCurrency()
        })
      }).catch(function () {});
    } catch (_e) {}
  }

  function syncPaymentServiceConfig(offerActive) {
    var cur = getActiveCurrency();
    var p = pricing[cur];
    if (window.SFX_PAYMENT_SERVICE && typeof window.SFX_PAYMENT_SERVICE.getConfig === 'function') {
      var cfg = window.SFX_PAYMENT_SERVICE.getConfig();
      if (cfg) {
        cfg.CURRENCY = cur;
        cfg.PRICE_PAISE = offerActive ? p.launch_minor : p.regular_minor;
        cfg.PRICE_INR = Number((cfg.PRICE_PAISE / 100).toFixed(2));
      }
    }
  }

  var lastPricingSignature = '';

  function renderCountdownOnly(hours, minutes, seconds) {
    // Update ONLY the countdown digit spans — never touch navbar or trigger layout reflows
    var hStr = pad2(hours), mStr = pad2(minutes), sStr = pad2(seconds);
    document.querySelectorAll('[data-offer-hours]').forEach(function (el) {
      if (el.textContent !== hStr) el.textContent = hStr;
    });
    document.querySelectorAll('[data-offer-minutes]').forEach(function (el) {
      if (el.textContent !== mStr) el.textContent = mStr;
    });
    document.querySelectorAll('[data-offer-seconds]').forEach(function (el) {
      if (el.textContent !== sStr) el.textContent = sStr;
    });
  }

  function renderUI(offerActive, hours, minutes, seconds) {
    renderCountdownOnly(hours, minutes, seconds);

    var cur = getActiveCurrency();
    var p = pricing[cur];
    var activeDisplay = offerActive ? p.launch_display : p.regular_display;
    var regularDisplay = p.regular_display;
    var discountText = p.discount_percent + '% OFF';

    // Skip all non-timer DOM updates (including navbar Buy button) unless pricing/region/state actually changed
    var sig = [offerActive ? '1' : '0', selectedRegion, cur, activeDisplay, regularDisplay, usdEnabled ? '1' : '0'].join('|');
    if (sig === lastPricingSignature) {
      return;
    }
    lastPricingSignature = sig;

    document.documentElement.classList.toggle('sfx-offer-expired', !offerActive);
    document.documentElement.setAttribute('data-sfx-region', selectedRegion);
    document.documentElement.setAttribute('data-sfx-currency', cur);
    syncPaymentServiceConfig(offerActive);

    // Region switcher active state & separate India / International pricing tab panels
    var regBtns = document.querySelectorAll('[data-region-select]');
    for (var r = 0; r < regBtns.length; r++) {
      var isSel = regBtns[r].getAttribute('data-region-select') === selectedRegion;
      regBtns[r].classList.toggle('is-active', isSel);
      regBtns[r].setAttribute('aria-pressed', isSel ? 'true' : 'false');
    }
    var indiaPanel = document.getElementById('pricing-panel-india');
    var intlPanel = document.getElementById('pricing-panel-international');
    if (indiaPanel) indiaPanel.style.display = selectedRegion === 'IN' ? '' : 'none';
    if (intlPanel) intlPanel.style.display = selectedRegion === 'INTL' ? '' : 'none';

    var payInBtn = document.getElementById('btn-pay-india');
    if (payInBtn) payInBtn.textContent = 'PAY ' + (offerActive ? pricing.INR.launch_display : pricing.INR.regular_display);
    var payUsdBtn = document.getElementById('btn-pay-international');
    if (payUsdBtn) payUsdBtn.textContent = 'PAY ' + (offerActive ? pricing.USD.launch_display : pricing.USD.regular_display);

    // Prices & discounts (never display the word "USD" in customer-facing labels)
    document.querySelectorAll('[data-offer-active-price]').forEach(function (el) { el.textContent = activeDisplay; });
    document.querySelectorAll('[data-offer-regular-price]').forEach(function (el) { el.textContent = regularDisplay; });
    document.querySelectorAll('[data-offer-discount]').forEach(function (el) {
      var explicitRegion = el.getAttribute('data-discount-region');
      if (explicitRegion === 'IN') {
        el.textContent = pricing.INR.discount_percent + '% OFF';
      } else if (explicitRegion === 'INTL') {
        el.textContent = pricing.USD.discount_percent + '% OFF';
      } else {
        el.textContent = discountText;
      }
    });
    document.querySelectorAll('[data-offer-currency-label]').forEach(function (el) {
      el.textContent = cur === 'USD' ? 'International' : 'India';
    });

    // Primary CTAs
    document.querySelectorAll('[data-offer-cta]').forEach(function (btn) {
      var lbl = btn.querySelector('[data-offer-cta-label]') || btn;
      lbl.textContent = 'GET SFX COMPOSER — ' + activeDisplay;
    });

    document.querySelectorAll('[data-offer-nav-cta]').forEach(function (btn) {
      var nextTxt = 'Buy — ' + activeDisplay;
      if (btn.textContent !== nextTxt) btn.textContent = nextTxt;
    });

    // Checkout modal
    var checkoutTotal = document.getElementById('checkout-total-price');
    if (checkoutTotal) checkoutTotal.textContent = activeDisplay;
    var checkoutSubmitLabel = document.getElementById('checkout-submit-label');
    if (checkoutSubmitLabel) {
      checkoutSubmitLabel.textContent = 'Pay ' + activeDisplay + ' via Razorpay';
    }
    var cpnBrkOrig = document.getElementById('cpn-brk-orig');
    if (cpnBrkOrig) cpnBrkOrig.textContent = activeDisplay;
    var cpnBrkFinal = document.getElementById('cpn-brk-final');
    if (cpnBrkFinal && document.getElementById('checkout-coupon-breakdown')?.style.display === 'none') {
      cpnBrkFinal.textContent = activeDisplay;
    }
    var usdNotice = document.getElementById('checkout-usd-notice');
    if (usdNotice) {
      usdNotice.style.display = (cur === 'USD' && !usdEnabled) ? 'block' : 'none';
    }
    var intlCardNote = document.getElementById('checkout-intl-card-note');
    if (intlCardNote) {
      intlCardNote.style.display = (cur === 'USD' && usdEnabled) ? 'block' : 'none';
    }
  }

  function tick() {
    var nowMs = getServerNowMs();
    if (recurring24h && serverOfferEnabled && nowMs >= expiresAtMs) {
      var elapsed = Math.max(0, nowMs - startsAtMs);
      var cycleIndex = Math.floor(elapsed / CYCLE_DURATION_MS);
      expiresAtMs = startsAtMs + (cycleIndex + 1) * CYCLE_DURATION_MS;
    }
    var remainingMs = (serverOfferEnabled && nowMs >= startsAtMs) ? Math.max(0, expiresAtMs - nowMs) : 0;
    if (!serverOfferEnabled || remainingMs <= 0) {
      if (!expiredEventSent) {
        expiredEventSent = true;
        trackEvent('campaign_expired');
      }
      renderUI(false, 0, 0, 0);
      if (tickIntervalId) {
        clearInterval(tickIntervalId);
        tickIntervalId = null;
      }
      return;
    }

    var totalSeconds = Math.floor(remainingMs / 1000);
    var hours = Math.floor(totalSeconds / 3600);
    var minutes = Math.floor((totalSeconds % 3600) / 60);
    var seconds = totalSeconds % 60;
    renderUI(true, hours, minutes, seconds);
  }

  function setRegion(region, fromUser) {
    var next = region === 'INTL' || region === 'USD' ? 'INTL' : 'IN';
    var changed = next !== selectedRegion;
    selectedRegion = next;
    try { sessionStorage.setItem(REGION_STORAGE_KEY, selectedRegion); } catch (_e) {}
    if (fromUser) {
      trackEvent(selectedRegion === 'INTL' ? 'international_selected' : 'india_selected');
      if (changed) trackEvent('region_switched');
    }
    tick();
  }

  async function syncFromServer() {
    var endpoints = getOfferEndpoints();
    var cfg = window.SFX_PAYMENT_SERVICE && typeof window.SFX_PAYMENT_SERVICE.getConfig === 'function'
      ? window.SFX_PAYMENT_SERVICE.getConfig()
      : null;

    for (var i = 0; i < endpoints.length; i++) {
      var url = endpoints[i];
      try {
        var headers = { 'Accept': 'application/json' };
        if (url.indexOf('supabase.co') !== -1 && cfg && cfg.SUPABASE_ANON_KEY) {
          headers['apikey'] = cfg.SUPABASE_ANON_KEY;
        }
        var res = await fetch(url, { method: 'GET', cache: 'no-store', headers: headers });
        if (!res.ok) continue;
        var data = await res.json();
        if (data && data.ok && typeof data.expires_at_ms === 'number' && typeof data.server_now_ms === 'number') {
          if (typeof data.starts_at_ms === 'number') startsAtMs = data.starts_at_ms;
          expiresAtMs = data.expires_at_ms;
          recurring24h = data.recurring_24h === true;
          serverOfferEnabled = Boolean(data.offer_active);
          clockOffsetMs = data.server_now_ms - Date.now();
          usdEnabled = Boolean(data.usd_enabled);
          if (data.pricing && data.pricing.INR) pricing.INR = Object.assign({}, pricing.INR, data.pricing.INR);
          if (data.pricing && data.pricing.USD) pricing.USD = Object.assign({}, pricing.USD, data.pricing.USD);
          syncedFromServer = true;
          tick();
          return;
        }
      } catch (_e) {}
    }
    tick();
  }

  function bindRegionButtons() {
    document.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('[data-region-select]') : null;
      if (!btn) return;
      setRegion(btn.getAttribute('data-region-select'), true);
    });
  }

  function observePricingView() {
    var pricingEl = document.getElementById('pricing');
    if (!pricingEl || typeof IntersectionObserver !== 'function') return;
    var tracked = false;
    var obs = new IntersectionObserver(function (entries) {
      if (!tracked && entries.some(function (en) { return en.isIntersecting; })) {
        tracked = true;
        trackEvent('pricing_viewed');
        obs.disconnect();
      }
    }, { threshold: 0.25 });
    obs.observe(pricingEl);
  }

  function init() {
    if (initialized) return;
    initialized = true;
    bindRegionButtons();
    observePricingView();
    tick();
    syncFromServer();
    if (!tickIntervalId) tickIntervalId = setInterval(tick, 1000);
    // Re-sync with server periodically and after browser sleep, offline recovery, or bfcache restore
    setInterval(syncFromServer, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') {
        tick();
        syncFromServer();
      }
    });
    window.addEventListener('online', function () {
      tick();
      syncFromServer();
    });
    window.addEventListener('pageshow', function (ev) {
      if (ev && ev.persisted) {
        tick();
        syncFromServer();
      }
    });
  }

  Object.defineProperty(window, 'SFX_LAUNCH_OFFER', {
    value: Object.freeze({
      getState: function () {
        var nowMs = getServerNowMs();
        var remainingMs = (serverOfferEnabled && nowMs >= startsAtMs) ? Math.max(0, expiresAtMs - nowMs) : 0;
        var active = serverOfferEnabled && remainingMs > 0;
        var cur = getActiveCurrency();
        var p = pricing[cur];
        return Object.freeze({
          offer_active: active,
          expires_at_ms: expiresAtMs,
          remaining_ms: remainingMs,
          selected_region: selectedRegion,
          selected_currency: cur,
          usd_enabled: usdEnabled,
          active_display: active ? p.launch_display : p.regular_display,
          regular_display: p.regular_display,
          active_minor: active ? p.launch_minor : p.regular_minor,
          discount_percent: p.discount_percent,
          synced_from_server: syncedFromServer
        });
      },
      setRegion: function (r) { setRegion(r, true); },
      trackEvent: trackEvent,
      refresh: syncFromServer
    }),
    writable: false,
    configurable: false
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window, document);
