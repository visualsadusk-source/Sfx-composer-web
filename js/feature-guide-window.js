/**
 * js/feature-guide-window.js
 * Standalone Feature Guide 2.0 Companion Window Controller (feature-guide.html).
 * Syncs with the main SFX Composer workspace via BroadcastChannel + postMessage.
 */
(function () {
  'use strict';

  var catalog = window.SFX_FEATURE_GUIDE_CATALOG;
  if (!catalog) return;

  var appEl = document.getElementById('fg-app');
  var contentEl = document.getElementById('fg-content');
  var modulePill = document.getElementById('fg-module-pill');
  var syncLabel = document.getElementById('fg-sync-label');
  var backBtn = document.getElementById('fg-btn-back');
  var historyMeta = document.getElementById('fg-history-meta');
  var searchInput = document.getElementById('fg-search-input');
  var searchResults = document.getElementById('fg-search-results');
  var minBtn = document.getElementById('fg-btn-min');
  var maxBtn = document.getElementById('fg-btn-max');
  var closeBtn = document.getElementById('fg-btn-close');

  var historyList = [];
  var historyIndex = -1;
  var isMaximized = false;
  var prevBounds = { w: 440, h: 720 };

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function updateHistoryUi() {
    if (backBtn) backBtn.disabled = historyIndex <= 0;
    if (historyMeta) {
      historyMeta.textContent = historyList.length ? ((historyIndex + 1) + ' / ' + historyList.length) : '0 / 0';
    }
  }

  function getTips(item) {
    if (Array.isArray(item.tips) && item.tips.length) return item.tips;
    return [
      'Inspecting controls in Feature Guide never executes or alters your timeline state.',
      'Use the search bar below to jump to any module or control.'
    ];
  }

  function getRelated(item) {
    if (Array.isArray(item.related) && item.related.length) return item.related;
    var sameCat = catalog.RULES.filter(function (r) {
      return r.category === item.category && r.name !== item.name;
    }).slice(0, 3);
    if (sameCat.length) return sameCat.map(function (r) { return r.name; });
    return ['Browser & Downloader', 'BGM Flow', 'Audio Tools & Essential Sound'];
  }

  function renderItem(item, moduleName, pushHistory) {
    if (!contentEl || !item) return;
    if (pushHistory !== false) {
      var top = historyList[historyIndex];
      if (!top || top.name !== item.name || top.category !== item.category) {
        historyList = historyList.slice(0, historyIndex + 1);
        historyList.push({ item: item, moduleName: moduleName || item.category || 'Main SFX Library' });
        if (historyList.length > 40) historyList.shift();
        historyIndex = historyList.length - 1;
      }
    }
    updateHistoryUi();

    if (modulePill) {
      modulePill.textContent = moduleName || item.category || 'Main SFX Library';
    }

    var stepsHtml = (item.how || []).map(function (s) {
      return '<li>' + escapeHtml(s) + '</li>';
    }).join('');

    var tipsHtml = getTips(item).map(function (t) {
      return '<li>' + escapeHtml(t) + '</li>';
    }).join('');

    var relatedHtml = getRelated(item).map(function (name) {
      return '<button type="button" class="fg-related-chip" data-rule-name="' + escapeHtml(name) + '">' + escapeHtml(name) + '</button>';
    }).join('');

    contentEl.classList.remove('is-updating');
    void contentEl.offsetWidth;
    contentEl.innerHTML =
      '<div class="fg-title-row fg-stagger">' +
        '<span class="fg-cat-badge">' + escapeHtml(item.category || 'Feature') + '</span>' +
        '<h1 class="fg-title">' + escapeHtml(item.name || 'Feature Guide') + '</h1>' +
      '</div>' +
      '<div class="fg-visual-stage fg-stagger" aria-hidden="true">' + catalog.renderVisualSvg(item.anim) + '</div>' +
      '<div class="fg-cards fg-stagger">' +
        '<div class="fg-card"><div class="fg-card__label">WHAT</div><p class="fg-card__text">' + escapeHtml(item.what) + '</p></div>' +
        '<div class="fg-card"><div class="fg-card__label">WHY</div><p class="fg-card__text">' + escapeHtml(item.why) + '</p></div>' +
        '<div class="fg-card"><div class="fg-card__label">HOW</div><ol class="fg-card__list">' + stepsHtml + '</ol></div>' +
        '<div class="fg-card"><div class="fg-card__label">TIPS</div><ul class="fg-card__list">' + tipsHtml + '</ul></div>' +
        '<div class="fg-card"><div class="fg-card__label">RELATED</div><div class="fg-related-wrap">' + relatedHtml + '</div></div>' +
      '</div>';
    contentEl.classList.add('is-updating');
  }

  function findRuleByName(name) {
    var lower = String(name || '').toLowerCase();
    for (var i = 0; i < catalog.RULES.length; i++) {
      if (catalog.RULES[i].name.toLowerCase() === lower) return catalog.RULES[i];
    }
    return null;
  }

  contentEl.addEventListener('click', function (e) {
    var chip = e.target.closest('.fg-related-chip');
    if (!chip) return;
    var found = findRuleByName(chip.getAttribute('data-rule-name'));
    if (found) renderItem(found, found.category, true);
  });

  if (backBtn) {
    backBtn.addEventListener('click', function () {
      if (historyIndex > 0) {
        historyIndex--;
        var entry = historyList[historyIndex];
        renderItem(entry.item, entry.moduleName, false);
      }
    });
  }

  if (searchInput && searchResults) {
    searchInput.addEventListener('input', function () {
      var q = searchInput.value.trim().toLowerCase();
      if (!q) {
        searchResults.hidden = true;
        searchResults.innerHTML = '';
        return;
      }
      var matches = catalog.RULES.filter(function (r) {
        return (r.name + ' ' + r.category + ' ' + r.what).toLowerCase().indexOf(q) !== -1;
      }).slice(0, 8);

      if (!matches.length) {
        searchResults.innerHTML = '<div class="fg-search-item"><span class="fg-search-item__name">No matching controls</span></div>';
        searchResults.hidden = false;
        return;
      }
      searchResults.innerHTML = matches.map(function (m) {
        return '<button type="button" class="fg-search-item" data-rule-name="' + escapeHtml(m.name) + '">' +
          '<span class="fg-search-item__name">' + escapeHtml(m.name) + '</span>' +
          '<span class="fg-search-item__cat">' + escapeHtml(m.category) + '</span>' +
        '</button>';
      }).join('');
      searchResults.hidden = false;
    });

    searchResults.addEventListener('click', function (e) {
      var btn = e.target.closest('.fg-search-item[data-rule-name]');
      if (!btn) return;
      var found = findRuleByName(btn.getAttribute('data-rule-name'));
      if (found) {
        renderItem(found, found.category, true);
        searchResults.hidden = true;
        searchInput.value = '';
      }
    });
  }

  if (minBtn) {
    minBtn.addEventListener('click', function () {
      appEl.classList.toggle('is-minimized');
      if (appEl.classList.contains('is-minimized')) {
        try { window.resizeTo(420, 64); } catch (_e) {}
      } else {
        try { window.resizeTo(prevBounds.w, prevBounds.h); } catch (_e) {}
      }
    });
  }

  if (maxBtn) {
    maxBtn.addEventListener('click', function () {
      appEl.classList.remove('is-minimized');
      isMaximized = !isMaximized;
      try {
        if (isMaximized) {
          prevBounds = { w: window.outerWidth || 440, h: window.outerHeight || 720 };
          window.resizeTo(Math.min(820, screen.availWidth), Math.min(920, screen.availHeight));
        } else {
          window.resizeTo(prevBounds.w, prevBounds.h);
        }
      } catch (_e) {}
    });
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', function () {
      window.close();
    });
  }

  function handleIncomingSync(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'SFX_GUIDE_SELECT' && msg.item) {
      if (syncLabel) syncLabel.textContent = 'Synced';
      renderItem(msg.item, msg.moduleName, true);
    }
  }

  // Channel 1: BroadcastChannel
  var bc = null;
  if (typeof BroadcastChannel === 'function') {
    bc = new BroadcastChannel('sfx_feature_guide_v2');
    bc.addEventListener('message', function (e) {
      handleIncomingSync(e.data);
    });
    bc.postMessage({ type: 'SFX_GUIDE_READY' });
  }

  // Channel 2: postMessage (same-origin verified)
  window.addEventListener('message', function (e) {
    if (e.origin !== window.location.origin) return;
    handleIncomingSync(e.data);
  });

  if (window.opener && !window.opener.closed) {
    try {
      window.opener.postMessage({ type: 'SFX_GUIDE_READY' }, window.location.origin);
    } catch (_e) {}
  }

  // Initial state
  renderItem(catalog.DEFAULT_ITEM, 'Main SFX Library', true);
})();
