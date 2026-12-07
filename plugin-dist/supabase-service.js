/*!
 * SFX Composer Pro — Supabase Service Client
 * Copyright (c) 2026 SFX Composer. All rights reserved.
 * Official Website: https://sfxcomposer.in/
 */
  /*
  SFX Composer — Supabase Service Client
  Connects to project wyjazmiihwjlrkggeeez (https://wyjazmiihwjlrkggeeez.supabase.co)
  Handles:
  - Edge Functions invocation with structured error handling
  - PostgREST RPC invocation
  - Network timeouts & offline detection
*/
(function () {
  'use strict';

  var SUPABASE_URL = 'https://wyjazmiihwjlrkggeeez.supabase.co';
  var SUPABASE_ANON_KEY = 'sb_publishable_UaQZtILaSTJgDudLnAdQ_w_xIe0-xYh';
  var DEFAULT_TIMEOUT_MS = 15000;

  var SupabaseService = {
    getUrl: function () {
      return SUPABASE_URL;
    },

    getPublishableKey: function () {
      return SUPABASE_ANON_KEY;
    },

    getHeaders: function (customHeaders) {
      var h = {
        'Content-Type': 'application/json',
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': 'Bearer ' + SUPABASE_ANON_KEY
      };
      if (customHeaders) {
        for (var k in customHeaders) {
          if (Object.prototype.hasOwnProperty.call(customHeaders, k)) {
            h[k] = customHeaders[k];
          }
        }
      }
      return h;
    },

    // Invoke Supabase Edge Function
    invokeFunction: async function (functionName, payload, options) {
      var opts = options || {};
      var timeoutMs = opts.timeout || DEFAULT_TIMEOUT_MS;
      var url = SUPABASE_URL + '/functions/v1/' + functionName;

      var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timeoutId = controller ? setTimeout(function () { controller.abort(); }, timeoutMs) : null;

      try {
        var headers = this.getHeaders(opts.headers);
        var fetchOpts = {
          method: 'POST',
          headers: headers,
          body: JSON.stringify(payload || {})
        };
        if (controller) fetchOpts.signal = controller.signal;

        var res = await fetch(url, fetchOpts);
        if (timeoutId) clearTimeout(timeoutId);

        var data = null;
        try { data = await res.json(); } catch (e) {}

        if (!res.ok) {
          var errorObj = new Error((data && (data.message || data.error)) || ('HTTP ' + res.status));
          errorObj.status = res.status;
          errorObj.code = (data && data.code) || ('HTTP_' + res.status);
          errorObj.data = data;
          throw errorObj;
        }

        return data;
      } catch (err) {
        if (timeoutId) clearTimeout(timeoutId);
        if (err.name === 'AbortError') {
          var timeoutErr = new Error('Request timed out while connecting to server.');
          timeoutErr.code = 'TIMEOUT';
          throw timeoutErr;
        }
        if (!err.status && !err.code) {
          err.code = 'NETWORK_ERROR';
        }
        throw err;
      }
    },

    // Invoke Supabase PostgREST RPC
    rpc: async function (functionName, params, options) {
      var opts = options || {};
      var timeoutMs = opts.timeout || DEFAULT_TIMEOUT_MS;
      var url = SUPABASE_URL + '/rest/v1/rpc/' + functionName;

      var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timeoutId = controller ? setTimeout(function () { controller.abort(); }, timeoutMs) : null;

      try {
        var headers = this.getHeaders(opts.headers);
        var fetchOpts = {
          method: 'POST',
          headers: headers,
          body: JSON.stringify(params || {})
        };
        if (controller) fetchOpts.signal = controller.signal;

        var res = await fetch(url, fetchOpts);
        if (timeoutId) clearTimeout(timeoutId);

        var data = null;
        try { data = await res.json(); } catch (e) {}

        if (!res.ok) {
          var errorObj = new Error((data && (data.message || data.hint)) || ('HTTP ' + res.status));
          errorObj.status = res.status;
          errorObj.code = (data && data.code) || ('HTTP_' + res.status);
          errorObj.data = data;
          throw errorObj;
        }

        return data;
      } catch (err) {
        if (timeoutId) clearTimeout(timeoutId);
        if (err.name === 'AbortError') {
          var timeoutErr = new Error('RPC request timed out.');
          timeoutErr.code = 'TIMEOUT';
          throw timeoutErr;
        }
        if (!err.status && !err.code) {
          err.code = 'NETWORK_ERROR';
        }
        throw err;
      }
    }
  };

  window.__sfxSupabase = SupabaseService;
})();
