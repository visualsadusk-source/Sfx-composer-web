/**
 * SFX Composer — Secure Razorpay & Supabase Payment & Licensing Service
 * Connects frontend to secure serverless backend (Vercel / Node API or Supabase Edge Functions).
 * No service-role keys or backend payment secrets are ever exposed in frontend code.
 */
(function (window) {
  'use strict';

  var CONFIG = {
    SUPABASE_URL: 'https://wyjazmiihwjlrkggeeez.supabase.co',
    SUPABASE_ANON_KEY: 'sb_publishable_UaQZtILaSTJgDudLnAdQ_w_xIe0-xYh',
    FUNCTIONS_URL: 'https://wyjazmiihwjlrkggeeez.supabase.co/functions/v1',
    PRICE_INR: 199,
    PRICE_PAISE: 19900,
    CURRENCY: 'INR'
  };

  var PaymentService = {
    getConfig: function () {
      return CONFIG;
    },

    // Determine the optimal API endpoint (Vercel Serverless / Local Node / Supabase Edge Functions)
    getEndpoints: function (action) {
      var endpoints = [];

      // 1. Explicit Custom Backend URL (e.g. window.SFX_API_URL = 'https://api.sfxcomposer.in' or Vercel URL)
      if (window.SFX_API_URL) {
        var base = String(window.SFX_API_URL).replace(/\/$/, '');
        endpoints.push(base + '/' + (action === 'create-order' ? 'create-order' : 'verify-payment'));
      }

      // 2. Same-origin Serverless API (when hosted on localhost Node.js server)
      if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
        endpoints.push(action === 'create-order' ? '/api/create-order' : '/api/verify-payment');
      }

      // 3. Supabase Edge Functions
      var sbAction = action === 'create-order' ? 'create-razorpay-order' : 'verify-payment';
      endpoints.push(CONFIG.FUNCTIONS_URL + '/' + sbAction);

      return endpoints;
    },

    // ── 1A. Create India (INR) Razorpay Order ──
    createIndiaOrder: async function (email, opts) {
      return this._createRegionalOrder(email, 'INR', opts);
    },

    // ── 1B. Create International (USD) Razorpay Order ──
    createInternationalOrder: async function (email, opts) {
      return this._createRegionalOrder(email, 'USD', opts);
    },

    // Internal strict regional order creator — NEVER silently falls back USD -> INR
    _createRegionalOrder: async function (email, requiredCurrency, opts) {
      var cleanEmail = String(email || '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        throw new Error('Please provide a valid email address.');
      }

      var cur = String(requiredCurrency || 'INR').trim().toUpperCase();
      if (cur !== 'INR' && cur !== 'USD') {
        throw new Error('Unsupported currency: ' + cur);
      }

      var options = opts && typeof opts === 'object' ? opts : {};
      var endpoints = [];
      if (window.SFX_API_URL) {
        var base = String(window.SFX_API_URL).replace(/\/$/, '');
        endpoints.push(base + (cur === 'USD' ? '/create-international-order' : '/create-india-order'));
      }
      if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
        endpoints.push(cur === 'USD' ? '/api/create-international-order' : '/api/create-india-order');
      }
      endpoints.push(CONFIG.FUNCTIONS_URL + '/create-razorpay-order');

      var lastError = null;
      for (var i = 0; i < endpoints.length; i++) {
        var url = endpoints[i];
        var res;
        try {
          res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'apikey': CONFIG.SUPABASE_ANON_KEY
            },
            body: JSON.stringify({
              email: cleanEmail,
              currency: cur,
              expected_offer_active: options.expected_offer_active,
              coupon_code: options.coupon_code || '',
              product: options.product || 'sfx_composer_bundle'
            })
          });
        } catch (netErr) {
          lastError = netErr;
          if (i < endpoints.length - 1) continue;
          throw lastError;
        }

        if (res.status === 404 && i < endpoints.length - 1) {
          continue;
        }

        var data = await res.json().catch(function () {
          return { ok: false, message: 'Invalid response from payment server' };
        });

        if (!res.ok || !data.ok) {
          // Do NOT fall back to another endpoint on explicit server rejection (400/409/502/503)
          throw new Error(data.message || ('Failed to create ' + cur + ' order'));
        }

        // Strict guard: never allow an INR order to be returned for an International USD checkout
        if (String(data.currency || '').toUpperCase() !== cur) {
          throw new Error('Payment server returned ' + (data.currency || 'unknown') + ' instead of ' + cur + '. Please redeploy the create-razorpay-order Edge Function to enable USD checkout on production.');
        }

        return data;
      }

      throw lastError || new Error('Could not connect to payment backend');
    },

    // Backwards-compatible dispatcher
    createOrder: async function (email, opts) {
      var cur = (opts && opts.currency) ? String(opts.currency).toUpperCase() : 'INR';
      return cur === 'USD' ? this.createInternationalOrder(email, opts) : this.createIndiaOrder(email, opts);
    },

    // ── 1b. Server-Side Coupon Validation ──
    validateCoupon: async function (code, opts) {
      var options = opts || {};
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/validate-coupon', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': CONFIG.SUPABASE_ANON_KEY
        },
        body: JSON.stringify({
          coupon_code: String(code || '').trim().toUpperCase(),
          email: String(options.email || '').trim().toLowerCase(),
          currency: String(options.currency || 'INR').trim().toUpperCase(),
          product: String(options.product || 'sfx_composer_bundle').trim().toLowerCase()
        })
      });
      var data = await res.json().catch(function () {
        return { ok: false, message: 'Unable to validate coupon right now.' };
      });
      if (!res.ok || !data.ok) {
        throw new Error(data.message || 'Invalid or expired coupon code.');
      }
      return data;
    },

    // ── 1c. Admin Coupon Management API ──
    adminCoupons: async function (authToken, payload) {
      var t = String(authToken || '').trim();
      var isSecretKey = t.indexOf('sb_secret_') === 0;
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/admin-coupons', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + t,
          'apikey': isSecretKey ? t : CONFIG.SUPABASE_ANON_KEY
        },
        body: JSON.stringify(payload || { action: 'list' })
      });
      var data = await res.json().catch(function () {
        return { ok: false, message: 'Invalid response from coupon service.' };
      });
      if (!res.ok || !data.ok) {
        throw new Error(data.message || 'Coupon operation failed.');
      }
      return data;
    },

    // ── 1d. Admin Sales & Payment Analytics + Razorpay Reconciliation API ──
    adminAnalytics: async function (authToken, payload) {
      var t = String(authToken || '').trim();
      var isSecretKey = t.indexOf('sb_secret_') === 0;
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/admin-analytics', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + t,
          'apikey': isSecretKey ? t : CONFIG.SUPABASE_ANON_KEY
        },
        body: JSON.stringify(payload || { action: 'dashboard' })
      });
      var data = await res.json().catch(function () {
        return { ok: false, message: 'Invalid response from analytics service.' };
      });
      if (!res.ok || !data.ok) {
        throw new Error(data.message || 'Analytics operation failed.');
      }
      return data;
    },

    // ── 1e. Public Checkout Funnel Attempt Tracker (non-blocking) ──
    trackPaymentAttempt: function (payload) {
      try {
        fetch(CONFIG.FUNCTIONS_URL + '/track-payment-attempt', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'apikey': CONFIG.SUPABASE_ANON_KEY
          },
          body: JSON.stringify(payload || {}),
          keepalive: true
        }).catch(function () {});
      } catch (_e) {}
    },

    // ── 2. Verify Payment & Generate License via Backend (HMAC SHA-256) ──
    verifyPayment: async function (verificationPayload) {
      var endpoints = this.getEndpoints('verify-payment');
      var lastError = null;

      for (var i = 0; i < endpoints.length; i++) {
        var url = endpoints[i];
        try {
          var res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'apikey': CONFIG.SUPABASE_ANON_KEY
            },
            body: JSON.stringify(verificationPayload)
          });

          var data = await res.json().catch(function () {
            return { ok: false, message: 'Invalid verification response from server' };
          });

          if (res.ok && data.ok) {
            // Cache session locally for Customer Dashboard
            try {
              localStorage.setItem('sfx_customer_session', JSON.stringify({
                email: data.email,
                license_key: data.license_key,
                order_id: data.order_id,
                payment_id: data.payment_id,
                verified_at: new Date().toISOString()
              }));
            } catch (e) {}

            return data;
          } else if (res.status === 404 && i < endpoints.length - 1) {
            continue;
          } else {
            throw new Error(data.message || 'Payment verification failed');
          }
        } catch (err) {
          lastError = err;
          if (i < endpoints.length - 1) continue;
        }
      }

      throw lastError || new Error('Payment verification connection failed');
    },

    // ── 3. Customer Portal: Fetch Orders & Decrypted Licenses (Secured) ──
    getCustomerPortal: async function (authArg) {
      var headers = {
        'Content-Type': 'application/json',
        'apikey': CONFIG.SUPABASE_ANON_KEY
      };
      var body = {};

      if (typeof authArg === 'string') {
        headers['Authorization'] = 'Bearer ' + authArg;
      } else if (authArg && typeof authArg === 'object') {
        if (authArg.token) {
          headers['Authorization'] = 'Bearer ' + authArg.token;
        }
        body = authArg;
      }

      var endpoints = [];
      if (window.SFX_API_URL) {
        endpoints.push(String(window.SFX_API_URL).replace(/\/$/, '') + '/customer-portal');
      }
      if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
        endpoints.push('/api/customer-portal');
      }
      endpoints.push(CONFIG.FUNCTIONS_URL + '/customer-portal');

      var lastError = null;
      for (var i = 0; i < endpoints.length; i++) {
        var url = endpoints[i];
        try {
          var res = await fetch(url, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(body)
          });

          var data = await res.json().catch(function () {
            return { ok: false, message: 'Failed to retrieve customer data' };
          });

          if (res.ok && data.ok) {
            return data;
          } else if (data.requires_verification) {
            return data;
          } else if (data.code === 'NOT_PAID' || data.code === 'FORBIDDEN' || data.code === 'RATE_LIMITED' || data.code === 'REFUNDED' || data.code === 'PAYMENT_FAILED' || data.code === 'PAYMENT_PENDING' || data.code === 'UNAUTHENTICATED') {
            throw new Error(data.message || 'No verified purchase was found matching these details.');
          } else if (res.status === 404 && i < endpoints.length - 1) {
            continue;
          } else {
            throw new Error(data.message || 'Failed to retrieve portal data');
          }
        } catch (err) {
          lastError = err;
          if (i < endpoints.length - 1) continue;
        }
      }

      throw lastError || new Error('Failed to retrieve customer portal data');
    },

    // ── 4. Admin API: Create / Issue License ──
    createLicense: async function (authToken, params) {
      var payload = {};
      if (typeof params === 'string') {
        payload.email = params;
        payload.max_devices = 1;
      } else if (params && typeof params === 'object') {
        payload.email = params.email;
        payload.max_devices = params.max_devices || 1;
        payload.expires_at = params.expires_at || null;
        payload.license_type = params.license_type || 'lifetime';
      }

      var cleanEmail = String(payload.email || '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        throw new Error('A valid customer email is required.');
      }
      payload.email = cleanEmail;

      var adminApiKey = (typeof authToken === 'string' && authToken.trim().indexOf('sb_secret_') === 0) ? authToken.trim() : CONFIG.SUPABASE_ANON_KEY;
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/create-license', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': adminApiKey,
          'Authorization': 'Bearer ' + authToken
        },
        body: JSON.stringify(payload)
      });

      var data = await res.json().catch(function () {
        return { ok: false, message: 'Failed to communicate with licensing service' };
      });

      if (!res.ok || !data.ok) {
        throw new Error(data.message || 'Failed to create license');
      }

      return data;
    },

    issueComplimentaryLicense: async function (authToken, email, type, expiryArg) {
      return await this.createLicense(authToken, {
        email: email,
        license_type: type || 'lifetime',
        expires_at: expiryArg || null
      });
    },

    // ── 5. Admin API: Load Licenses, Stats, and Orders ──
    getAdminLicensesData: async function (authToken, query) {
      var adminApiKey = (typeof authToken === 'string' && authToken.trim().indexOf('sb_secret_') === 0) ? authToken.trim() : CONFIG.SUPABASE_ANON_KEY;
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/admin-licenses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': adminApiKey,
          'Authorization': 'Bearer ' + authToken
        },
        body: JSON.stringify({ action: 'list', query: query || '' })
      });

      var data = await res.json().catch(function () {
        return { ok: false, message: 'Failed to load admin data' };
      });

      if (!res.ok || !data.ok) {
        throw new Error(data.message || 'Failed to load admin data');
      }

      return data;
    },

    getAdminTrialsData: async function (authToken) {
      var adminApiKey = (typeof authToken === 'string' && authToken.trim().indexOf('sb_secret_') === 0) ? authToken.trim() : CONFIG.SUPABASE_ANON_KEY;
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/admin-licenses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': adminApiKey,
          'Authorization': 'Bearer ' + authToken
        },
        body: JSON.stringify({ action: 'list_trials' })
      });

      var data = await res.json().catch(function () {
        return { ok: false, message: 'Failed to load trial licenses' };
      });

      if (!res.ok || !data.ok) {
        throw new Error(data.message || 'Failed to load trial licenses');
      }

      return data;
    },

    getAdminStats: async function (authToken) {
      var data = await this.getAdminLicensesData(authToken, '');
      return data.stats || {};
    },

    getAdminOrders: async function (authToken, limit) {
      var data = await this.getAdminLicensesData(authToken, '');
      var orders = data.orders || [];
      return limit ? orders.slice(0, limit) : orders;
    },

    searchAdminLicenses: async function (authToken, query) {
      var data = await this.getAdminLicensesData(authToken, query || '');
      return data.licenses || [];
    },

    // ── 6. Admin License Actions ──
    revokeLicense: async function (authToken, licenseId, reason) {
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/admin-licenses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': CONFIG.SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + authToken
        },
        body: JSON.stringify({
          action: 'revoke',
          license_id: licenseId,
          reason: reason || 'Revoked by admin'
        })
      });
      var data = await res.json().catch(function () { return { ok: false }; });
      if (!res.ok || !data.ok) throw new Error(data.message || 'Failed to revoke license');
      return data;
    },

    reactivateLicense: async function (authToken, licenseId) {
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/admin-licenses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': CONFIG.SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + authToken
        },
        body: JSON.stringify({
          action: 'reactivate',
          license_id: licenseId
        })
      });
      var data = await res.json().catch(function () { return { ok: false }; });
      if (!res.ok || !data.ok) throw new Error(data.message || 'Failed to reactivate license');
      return data;
    },

    resetDevice: async function (authToken, licenseId) {
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/admin-licenses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': CONFIG.SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + authToken
        },
        body: JSON.stringify({
          action: 'reset_device',
          license_id: licenseId
        })
      });
      var data = await res.json().catch(function () { return { ok: false }; });
      if (!res.ok || !data.ok) throw new Error(data.message || 'Failed to reset device activations');
      return data;
    },

    extendExpiry: async function (authToken, licenseId, newExpiresAt) {
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/admin-licenses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': CONFIG.SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + authToken
        },
        body: JSON.stringify({
          action: 'extend_expiry',
          license_id: licenseId,
          expires_at: newExpiresAt || null
        })
      });
      var data = await res.json().catch(function () { return { ok: false }; });
      if (!res.ok || !data.ok) throw new Error(data.message || 'Failed to extend license expiry');
      return data;
    },

    revealLicenseKey: async function (authToken, licenseId) {
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/admin-licenses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': CONFIG.SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + authToken
        },
        body: JSON.stringify({
          action: 'reveal_key',
          license_id: licenseId
        })
      });
      var data = await res.json().catch(function () { return { ok: false }; });
      if (!res.ok || !data.ok) throw new Error(data.message || 'Failed to reveal license key');
      return data;
    },

    reissueLicenseKeyAdmin: async function (authToken, licenseId, reason, sendEmail) {
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/admin-licenses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': CONFIG.SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + authToken
        },
        body: JSON.stringify({
          action: 'reissue_key',
          license_id: licenseId,
          reason: reason || 'Admin reissued key',
          send_email: sendEmail !== false
        })
      });
      var data = await res.json().catch(function () { return { ok: false }; });
      if (!res.ok || !data.ok) throw new Error(data.message || 'Failed to reissue license key');
      return data;
    },

    reissueLicenseKeyCustomer: async function (authArg, licenseId) {
      var headers = {
        'Content-Type': 'application/json',
        'apikey': CONFIG.SUPABASE_ANON_KEY
      };
      var body = {
        action: 'reissue_key',
        license_id: licenseId
      };

      if (typeof authArg === 'string') {
        headers['Authorization'] = 'Bearer ' + authArg;
      } else if (authArg && typeof authArg === 'object') {
        if (authArg.token) headers['Authorization'] = 'Bearer ' + authArg.token;
        if (authArg.email) body.email = authArg.email;
        if (authArg.order_id) body.order_id = authArg.order_id;
        if (authArg.payment_id) body.payment_id = authArg.payment_id;
      }

      var res = await fetch(CONFIG.FUNCTIONS_URL + '/customer-portal', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(body)
      });
      var data = await res.json().catch(function () { return { ok: false }; });
      if (!res.ok || !data.ok) throw new Error(data.message || 'Failed to reissue license key');
      return data;
    },

    getAuditLogs: async function (authToken, licenseId, limit) {
      var res = await fetch(CONFIG.FUNCTIONS_URL + '/admin-licenses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': CONFIG.SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + authToken
        },
        body: JSON.stringify({
          action: 'get_audit_logs',
          license_id: licenseId || null,
          limit: limit || 50
        })
      });
      var data = await res.json().catch(function () { return { ok: false }; });
      if (!res.ok || !data.ok) throw new Error(data.message || 'Failed to fetch audit logs');
      return data.logs || [];
    }
  };

  window.SFX_PAYMENT_SERVICE = PaymentService;
})(window);
