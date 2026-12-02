/**
 * SFX Composer — Data-Driven Infinite Review-Style Marquee
 * - Loads genuinely published customer reviews (`published === true`) from Supabase
 *   `customer_reviews` when available; otherwise displays illustrative sample
 *   workflow cards (clearly disclosed once above the marquee, never inside cards).
 * - Displays Instagram-style circular human portrait avatars (42px desktop / 38px mobile)
 *   immediately before each reviewer's name with zero layout shift.
 * - Uses pure CSS GPU-accelerated transforms (`translate3d`) for seamless
 *   right-to-left infinite looping (no JS animation timers).
 */
(function (window, document) {
  'use strict';

  var DEFAULT_SAMPLE_PREVIEWS = [
    {
      id: 'sample_01',
      review_text: 'Auditioning impacts and risers right inside Premiere Pro saves me from digging through nested desktop folders on tight turnarounds.',
      customer_name: 'sumit.mov',
      customer_role: 'Premiere Pro Editor',
      avatar_url: 'assets/images/avatars/creative-edit.jpg',
      avatar_style: 'portrait',
      rating: 5,
      is_sample: true
    },
    {
      id: 'sample_02',
      review_text: 'Visual waveform trimming before dropping a clip onto the timeline keeps my After Effects audio layers clean and well-timed.',
      customer_name: 'subh',
      customer_role: 'Motion Designer',
      avatar_url: 'assets/images/avatars/fateh-faran.jpg',
      avatar_style: 'logo',
      rating: 5,
      is_sample: true
    },
    {
      id: 'sample_03',
      review_text: 'Having 20 organized categories of 24-bit WAV sound effects bundled in one place makes scoring YouTube edits much smoother.',
      customer_name: 'creative.edits',
      customer_role: 'YouTube Video Editor',
      avatar_url: 'assets/images/avatars/vedant.jpg',
      avatar_style: 'portrait',
      rating: 5,
      is_sample: true
    },
    {
      id: 'sample_04',
      review_text: 'Quick fade-in, fade-out, and gain shaping directly in the panel lets transitions sit naturally in the mix without extra steps.',
      customer_name: 'fateh.edits',
      customer_role: 'Commercial Filmmaker',
      avatar_url: 'assets/images/avatars/jayam.jpg',
      avatar_style: 'portrait',
      rating: 5,
      is_sample: true
    },
    {
      id: 'sample_05',
      review_text: 'Fast search across whooshes, glitches, and UI clicks keeps short-form editing fluid without breaking creative momentum.',
      customer_name: 'shyamx.mov',
      customer_role: 'Short-Form Editor',
      avatar_url: 'assets/images/avatars/sumit-visuals.jpg',
      avatar_style: 'portrait',
      rating: 5,
      is_sample: true
    },
    {
      id: 'sample_06',
      review_text: 'A clean dark interface that matches Premiere Pro and works offline with a one-time setup — straightforward and distraction-free.',
      customer_name: 'ravix.mov',
      customer_role: 'Post-Production Artist',
      avatar_url: 'assets/images/avatars/sob.png',
      avatar_style: 'logo',
      rating: 5,
      is_sample: true
    }
  ];

  var viewportEl = null;
  var trackEl = null;
  var sampleNoteEl = null;

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeAvatarUrl(url) {
    if (typeof url !== 'string') return '';
    var trimmed = url.trim();
    if (/^https:\/\//i.test(trimmed) || /^assets\//i.test(trimmed)) {
      return trimmed;
    }
    return '';
  }

  function renderStars(rating, isSample) {
    if (typeof rating !== 'number' || !isFinite(rating)) return '';
    var clamped = Math.max(1, Math.min(5, Math.round(rating)));
    var stars = '';
    for (var i = 1; i <= 5; i++) {
      stars += '<span class="ew-review-star' + (i <= clamped ? ' is-filled' : '') + '" aria-hidden="true">&#9733;</span>';
    }
    var ariaLabel = isSample
      ? ('Illustrative ' + clamped + ' out of 5 star sample rating')
      : (clamped + ' out of 5 stars');
    return '<div class="ew-review-rating" aria-label="' + ariaLabel + '">' + stars + '</div>';
  }

  function buildCardHtml(item) {
    var isSample = item.is_sample === true;
    var text = escapeHtml(item.review_text);
    var name = item.customer_name ? escapeHtml(item.customer_name) : 'Creator';
    var role = item.customer_role ? escapeHtml(item.customer_role) : '';
    var avatarUrl = sanitizeAvatarUrl(item.avatar_url);

    // Never show "Sample Example" badges inside cards; only show Verified Purchase for genuine DB-verified reviews
    var badgeHtml = (!isSample && item.verified_purchase === true)
      ? '<span class="ew-review-verified" title="Independently verified purchase">' +
          '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>' +
          'Verified Purchase' +
        '</span>'
      : '';

    var avatarClass = item.avatar_style === 'logo'
      ? 'ew-review-avatar ew-review-avatar--logo'
      : 'ew-review-avatar';
    var avatarHtml = avatarUrl
      ? '<img class="' + avatarClass + '" src="' + escapeHtml(avatarUrl) + '" alt="' + name + '" width="42" height="42" loading="eager" decoding="async" />'
      : '';

    var ratingHtml = renderStars(item.rating, isSample);

    return (
      '<article class="ew-review-card" tabindex="0">' +
        '<div class="ew-review-card-top">' +
          ratingHtml +
          badgeHtml +
        '</div>' +
        '<p class="ew-review-quote">&ldquo;' + text + '&rdquo;</p>' +
        '<footer class="ew-review-author">' +
          avatarHtml +
          '<div class="ew-review-author-meta">' +
            '<span class="ew-review-name">' + name + '</span>' +
            (role ? '<span class="ew-review-role">' + role + '</span>' : '') +
          '</div>' +
        '</footer>' +
      '</article>'
    );
  }

  function normalizePublishedReviews(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(function (item) {
      return item &&
        item.published === true &&
        item.is_sample !== true &&
        typeof item.review_text === 'string' &&
        item.review_text.trim().length >= 5;
    });
  }

  function renderCards(items, isSampleMode) {
    if (!viewportEl || !trackEl) return;
    if (!Array.isArray(items) || items.length === 0) return;

    var groupItems = items.slice();
    while (groupItems.length < 4) {
      groupItems = groupItems.concat(items);
    }

    var cardsHtml = groupItems.map(buildCardHtml).join('');
    // Duplicate visual sequence internally ONLY for seamless -50% translate3d loop
    trackEl.innerHTML =
      '<div class="ew-review-group">' + cardsHtml + '</div>' +
      '<div class="ew-review-group ew-review-group--clone" aria-hidden="true">' + cardsHtml + '</div>';

    var durationSec = Math.max(30, Math.round(groupItems.length * 6.5));
    trackEl.style.setProperty('--ew-marquee-duration', durationSec + 's');
    viewportEl.style.display = 'block';

    if (sampleNoteEl) {
      sampleNoteEl.style.display = isSampleMode ? 'block' : 'none';
    }
  }

  async function fetchReviewPayload() {
    var cfg = window.SFX_PAYMENT_SERVICE && typeof window.SFX_PAYMENT_SERVICE.getConfig === 'function'
      ? window.SFX_PAYMENT_SERVICE.getConfig()
      : null;

    if (cfg && cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY) {
      try {
        var endpoint = cfg.SUPABASE_URL.replace(/\/$/, '') +
          '/rest/v1/customer_reviews?select=id,review_text,customer_name,customer_role,rating,avatar_url,verified_purchase,published&published=eq.true&order=display_order.asc,created_at.desc&limit=24';
        var res = await fetch(endpoint, {
          method: 'GET',
          headers: {
            'apikey': cfg.SUPABASE_ANON_KEY,
            'Authorization': 'Bearer ' + cfg.SUPABASE_ANON_KEY,
            'Accept': 'application/json'
          }
        });
        if (res.ok) {
          var rows = await res.json();
          var genuine = normalizePublishedReviews(rows);
          if (genuine.length > 0) {
            return { items: genuine, isSample: false };
          }
        }
      } catch (_err) {}
    }

    try {
      var localRes = await fetch('data/reviews.json', { cache: 'no-store' });
      if (localRes.ok) {
        var payload = await localRes.json();
        var localGenuine = normalizePublishedReviews(payload && payload.reviews);
        if (localGenuine.length > 0) {
          return { items: localGenuine, isSample: false };
        }
        if (payload && Array.isArray(payload.sample_previews) && payload.sample_previews.length > 0) {
          return { items: payload.sample_previews, isSample: true };
        }
      }
    } catch (_err2) {}

    return { items: DEFAULT_SAMPLE_PREVIEWS, isSample: true };
  }

  async function init() {
    viewportEl = document.getElementById('ew-review-viewport');
    trackEl = document.getElementById('ew-review-track');
    sampleNoteEl = document.getElementById('ew-review-sample-note');
    if (!viewportEl || !trackEl) return;

    renderCards(DEFAULT_SAMPLE_PREVIEWS, true);

    var resolved = await fetchReviewPayload();
    renderCards(resolved.items, resolved.isSample);
  }

  window.SFX_REVIEWS_MARQUEE = Object.freeze({
    render: function (list) {
      var genuine = normalizePublishedReviews(list);
      if (genuine.length > 0) {
        renderCards(genuine, false);
      } else {
        renderCards(DEFAULT_SAMPLE_PREVIEWS, true);
      }
    },
    refresh: async function () {
      var resolved = await fetchReviewPayload();
      renderCards(resolved.items, resolved.isSample);
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window, document);
