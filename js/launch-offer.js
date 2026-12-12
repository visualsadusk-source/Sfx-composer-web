/**
 * SFX Composer — Global Pricing (INR & USD), Region Detection,
 * Server-Authoritative Launch Pricing & Anonymized Conversion Tracking.
 */
(function (window, document) {
  'use strict';

  var REGION_STORAGE_KEY = 'sfx_selected_region';

  // Closure-private server-synced state (permanent launch pricing until changed server-side)
  var serverOfferEnabled = true;
  var usdEnabled = true;
  var initialized = false;

  var pricing = {
    INR: {
      currency: 'INR',
      symbol: '₹',
      regular_display: '₹899',
      launch_display: '₹99',
      regular_minor: 89900,
      launch_minor: 9900,
      discount_percent: 89,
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
    if (!isLocal) return;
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

  function renderUI() {
    var offerActive = Boolean(serverOfferEnabled);
    var cur = getActiveCurrency();
    var p = pricing[cur];
    var activeDisplay = offerActive ? p.launch_display : p.regular_display;
    var regularDisplay = p.regular_display;
    var discountText = p.discount_percent + '% OFF';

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

    // Prices & discounts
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

  function setRegion(region, fromUser) {
    var next = region === 'INTL' || region === 'USD' ? 'INTL' : 'IN';
    var changed = next !== selectedRegion;
    selectedRegion = next;
    try { sessionStorage.setItem(REGION_STORAGE_KEY, selectedRegion); } catch (_e) {}
    if (fromUser) {
      trackEvent(selectedRegion === 'INTL' ? 'international_selected' : 'india_selected');
      if (changed) trackEvent('region_switched');
    }
    renderUI();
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
        if (data && data.ok) {
          serverOfferEnabled = data.offer_active !== false;
          usdEnabled = Boolean(data.usd_enabled);
          if (data.pricing && data.pricing.INR) pricing.INR = Object.assign({}, pricing.INR, data.pricing.INR);
          if (data.pricing && data.pricing.USD) pricing.USD = Object.assign({}, pricing.USD, data.pricing.USD);
          lastPricingSignature = '';
          renderUI();
          return;
        }
      } catch (_e) {}
    }
    renderUI();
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
    renderUI();
    syncFromServer();
  }

  Object.defineProperty(window, 'SFX_LAUNCH_OFFER', {
    value: Object.freeze({
      getState: function () {
        var active = Boolean(serverOfferEnabled);
        var cur = getActiveCurrency();
        var p = pricing[cur];
        return Object.freeze({
          offer_active: active,
          expires_at_ms: null,
          remaining_ms: null,
          selected_region: selectedRegion,
          selected_currency: cur,
          usd_enabled: usdEnabled,
          active_price_minor: active ? p.launch_minor : p.regular_minor,
          active_price_paise: active ? pricing.INR.launch_minor : pricing.INR.regular_minor,
          active_display: active ? p.launch_display : p.regular_display,
          regular_display: p.regular_display,
          discount_percent: p.discount_percent
        });
      },
      setRegion: function (r) { setRegion(r, true); },
      refresh: renderUI,
      sync: syncFromServer,
      trackEvent: trackEvent
    }),
    configurable: false,
    writable: false
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window, document);
