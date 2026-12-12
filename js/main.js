/**
 * SFX Composer — Main Website Controller
 * Scrollspy Left Nav, Hero Animated Waveform, Interactive Modals,
 * Pricing License Toggle, Checkout Preview, Video Gallery, and FAQ Accordion.
 */

(function () {
  'use strict';

  function escapeHtml(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(url, allowRelative) {
    if (!url || typeof url !== 'string') return '#';
    var trimmed = url.trim();
    if (!trimmed) return '#';
    if (allowRelative && trimmed.startsWith('/') && !trimmed.startsWith('//')) {
      return trimmed;
    }
    try {
      var parsed = new URL(trimmed, window.location.origin);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.href;
      }
    } catch (e) {}
    return '#';
  }

  document.addEventListener('DOMContentLoaded', function () {
    setupLeftNav();
    setupHeroWaveform();
    setupVideoGallery();
    setupPricingAndCheckout();
    setupCustomerDashboard();
    setupFaqAccordion();
    setupSmoothScrollButtons();
    setupFolderExplorer();
  });

  // ── 1. FIXED LEFT VERTICAL NAVIGATION & MOBILE DRAWER ──
  function setupLeftNav() {
    var navLinks = document.querySelectorAll('.sfx-site-nav-link, .sfx-nav-link');
    var sections = document.querySelectorAll('section[id]');
    var mobileToggle = document.getElementById('mobile-nav-toggle') || document.getElementById('sfx-site-hamburger');
    var navSidebar = document.getElementById('sfx-left-nav');
    var navOverlay = document.getElementById('sfx-nav-overlay');

    // Mobile drawer toggle
    if (mobileToggle && navSidebar && navOverlay) {
      function toggleMobileNav() {
        navSidebar.classList.toggle('is-open');
        navOverlay.classList.toggle('is-open');
        mobileToggle.setAttribute('aria-expanded', navSidebar.classList.contains('is-open'));
      }

      mobileToggle.addEventListener('click', toggleMobileNav);
      navOverlay.addEventListener('click', toggleMobileNav);

      // Close on nav link click in mobile
      navLinks.forEach(function (link) {
        link.addEventListener('click', function () {
          if (window.innerWidth <= 1024) {
            navSidebar.classList.remove('is-open');
            navOverlay.classList.remove('is-open');
          }
        });
      });
    }

    // Scrollspy using IntersectionObserver
    if ('IntersectionObserver' in window) {
      var observerOptions = {
        root: null,
        rootMargin: '-20% 0px -60% 0px',
        threshold: 0
      };

      var observer = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            var id = entry.target.getAttribute('id');
            navLinks.forEach(function (link) {
              var href = link.getAttribute('href');
              if (href === '#' + id || href === 'index.html#' + id) {
                link.classList.add('is-active');
              } else if (href && (href.startsWith('#') || href.startsWith('index.html#'))) {
                link.classList.remove('is-active');
              }
            });
          }
        });
      }, observerOptions);

      sections.forEach(function (sec) {
        observer.observe(sec);
      });
    }
  }

  // ── 2. HERO ANIMATED NEON WAVEFORM ──
  function setupHeroWaveform() {
    var canvas = document.getElementById('hero-waveform-canvas');
    if (!canvas) return;

    var ctx = canvas.getContext('2d');
    var width = 0;
    var height = 0;
    var mouseX = -1;
    var mouseY = -1;

    function resize() {
      var rect = canvas.getBoundingClientRect();
      width = canvas.width = rect.width * (window.devicePixelRatio || 1);
      height = canvas.height = rect.height * (window.devicePixelRatio || 1);
    }
    resize();
    window.addEventListener('resize', resize);

    canvas.addEventListener('mousemove', function (e) {
      var rect = canvas.getBoundingClientRect();
      mouseX = (e.clientX - rect.left) * (window.devicePixelRatio || 1);
      mouseY = (e.clientY - rect.top) * (window.devicePixelRatio || 1);
    });

    canvas.addEventListener('mouseleave', function () {
      mouseX = -1;
      mouseY = -1;
    });

    var time = 0;
    function renderWave() {
      time += 0.025;
      ctx.clearRect(0, 0, width, height);

      var lines = 3;
      var numPoints = 80;
      var step = width / numPoints;

      for (var l = 0; l < lines; l++) {
        ctx.beginPath();
        var baseAlpha = l === 0 ? 1.0 : (l === 1 ? 0.35 : 0.18);

        // Horizontal gradient across width providing wide, soft feathered edges
        // Left fade: 0% -> 20%
        // Center: 20% -> 58% pure/strong
        // Right fade: 58% -> 100% wide gradual dissolve into black background
        var grad = ctx.createLinearGradient(0, 0, width, 0);
        grad.addColorStop(0.0, 'rgba(255, 255, 255, 0)');
        grad.addColorStop(0.10, 'rgba(255, 255, 255, ' + (baseAlpha * 0.5) + ')');
        grad.addColorStop(0.20, 'rgba(255, 255, 255, ' + baseAlpha + ')');
        grad.addColorStop(0.58, 'rgba(255, 255, 255, ' + baseAlpha + ')');
        grad.addColorStop(0.75, 'rgba(255, 255, 255, ' + (baseAlpha * 0.55) + ')');
        grad.addColorStop(0.88, 'rgba(255, 255, 255, ' + (baseAlpha * 0.2) + ')');
        grad.addColorStop(1.0, 'rgba(255, 255, 255, 0)');

        ctx.strokeStyle = grad;
        ctx.lineWidth = l === 0 ? 2.2 : 1.2;

        if (l === 0) {
          ctx.shadowColor = 'rgba(255, 255, 255, 0.4)';
          ctx.shadowBlur = 4;
        } else {
          ctx.shadowBlur = 0;
        }

        var speed = (l + 1) * 0.8;
        var baseAmp = (height * 0.22) / (l * 0.5 + 1);

        for (var i = 0; i <= numPoints; i++) {
          var x = i * step;
          var normX = x / width;

          // Spatial envelope (pin ends to center)
          var env = Math.sin(normX * Math.PI);

          // Harmonic waves
          var y1 = Math.sin(normX * 12 + time * speed) * baseAmp;
          var y2 = Math.cos(normX * 24 - time * 1.2) * (baseAmp * 0.4);
          var y3 = Math.sin(normX * 6 + time * 0.5) * (baseAmp * 0.25);

          // Mouse ripple attraction
          var mouseBump = 0;
          if (mouseX >= 0) {
            var dist = Math.abs(x - mouseX);
            if (dist < 180) {
              mouseBump = Math.cos((dist / 180) * (Math.PI / 2)) * 30 * Math.sin(time * 6);
            }
          }

          var y = (height / 2) + (y1 + y2 + y3 + mouseBump) * env;

          if (i === 0) {
            ctx.moveTo(x, y);
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      }

      ctx.shadowBlur = 0;
      requestAnimationFrame(renderWave);
    }
    requestAnimationFrame(renderWave);
  }

  // ── 3. VIDEO TUTORIAL GALLERY & MODAL ──
  async function setupVideoGallery() {
    var modal = document.getElementById('tutorial-video-modal');
    var modalTitle = document.getElementById('tvm-title');
    var modalDesc = document.getElementById('tvm-desc');
    var modalClose = document.getElementById('tvm-close');
    var modalBackdrop = document.getElementById('tvm-backdrop');
    var playerWrapper = document.getElementById('tvm-player-wrapper');
    var gridContainer = document.getElementById('tutorials-grid-container');

    var secKicker = document.getElementById('tutorials-sec-kicker');
    var secTitle = document.getElementById('tutorials-sec-title');
    var secDesc = document.getElementById('tutorials-sec-desc');
    var mainIframe = document.getElementById('tutorial-main-iframe');

    function openVideoModal(video) {
      if (!video) return;
      if (modalTitle) modalTitle.textContent = video.title || 'SFX Composer Tutorial';
      if (modalDesc) modalDesc.textContent = video.description || '';

      if (playerWrapper) {
        var ytId = video.youtube_id || (window.SFX_CONTENT_SERVICE ? window.SFX_CONTENT_SERVICE.extractYouTubeId(video.youtube_url) : '');
        if (ytId) {
          playerWrapper.innerHTML = '<iframe src="https://www.youtube-nocookie.com/embed/' + encodeURIComponent(ytId) + '?autoplay=1&rel=0" style="width: 100%; height: 100%; border: none;" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>';
        } else {
          playerWrapper.innerHTML = '<div style="color: var(--sfx-text-muted); font-size: 13px;">Video link unavailable.</div>';
        }
      }

      if (modal) modal.classList.add('is-open');
      document.body.classList.add('sfx-modal-open');
      document.body.style.overflow = 'hidden';
    }

    function closeVideoModal() {
      if (modal) modal.classList.remove('is-open');
      document.body.classList.remove('sfx-modal-open');
      document.body.style.overflow = '';
      if (playerWrapper) {
        playerWrapper.innerHTML = '';
      }
    }

    if (modalClose) modalClose.addEventListener('click', closeVideoModal);
    if (modalBackdrop) modalBackdrop.addEventListener('click', closeVideoModal);

    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal && modal.classList.contains('is-open')) {
        closeVideoModal();
      }
    });

    // Dynamically load videos & section headings from Supabase
    if (window.SFX_CONTENT_SERVICE) {
      try {
        var secData = await window.SFX_CONTENT_SERVICE.getSectionContent('tutorials');
        if (secData) {
          if (secKicker && secData.kicker) secKicker.textContent = secData.kicker;
          if (secTitle && secData.title) secTitle.textContent = secData.title;
          if (secDesc && secData.description) secDesc.textContent = secData.description;
        }
      } catch (e) {}

      try {
        var videos = await window.SFX_CONTENT_SERVICE.getPublishedVideos('tutorials');
        if (videos && videos.length > 0) {
          var primaryVideo = videos[0];
          var primaryYtId = primaryVideo.youtube_id || (window.SFX_CONTENT_SERVICE ? window.SFX_CONTENT_SERVICE.extractYouTubeId(primaryVideo.youtube_url) : '');
          if (mainIframe && primaryYtId) {
            mainIframe.src = 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(primaryYtId) + '?rel=0';
            if (primaryVideo.title) {
              mainIframe.title = primaryVideo.title;
            }
          }

          if (gridContainer) {
            if (videos.length > 1) {
              gridContainer.style.display = 'grid';
              gridContainer.innerHTML = '';
              videos.forEach(function (video) {
                var card = document.createElement('div');
                card.className = 'tutorial-card';
                card.style.cursor = 'pointer';

                var thumbRaw = video.custom_thumbnail_url || video.thumbnail_url || ('https://img.youtube.com/vi/' + encodeURIComponent(video.youtube_id || '') + '/hqdefault.jpg');
                var thumb = safeUrl(thumbRaw, true);

                var thumbDiv = document.createElement('div');
                thumbDiv.className = 'tutorial-thumb';
                thumbDiv.style.backgroundSize = 'cover';
                thumbDiv.style.backgroundPosition = 'center';
                thumbDiv.style.position = 'relative';
                if (thumb !== '#') {
                  thumbDiv.style.backgroundImage = 'url("' + thumb.replace(/"/g, '%22') + '")';
                }

                var overlayDiv = document.createElement('div');
                overlayDiv.style.position = 'absolute';
                overlayDiv.style.inset = '0';
                overlayDiv.style.background = 'linear-gradient(180deg, rgba(0,0,0,0.1) 0%, rgba(0,0,0,0.6) 100%)';
                thumbDiv.appendChild(overlayDiv);

                var playDiv = document.createElement('div');
                playDiv.className = 'tutorial-play-icon';
                playDiv.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
                thumbDiv.appendChild(playDiv);

                if (video.duration) {
                  var durSpan = document.createElement('span');
                  durSpan.className = 'tutorial-tag';
                  durSpan.style.background = 'rgba(0,0,0,0.85)';
                  durSpan.style.color = '#fff';
                  durSpan.textContent = video.duration;
                  thumbDiv.appendChild(durSpan);
                }

                var infoDiv = document.createElement('div');
                infoDiv.className = 'tutorial-info';

                if (video.category) {
                  var catSpan = document.createElement('span');
                  catSpan.style.cssText = 'font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--sfx-accent); font-weight: 700; display: block; margin-bottom: 4px;';
                  catSpan.textContent = video.category;
                  infoDiv.appendChild(catSpan);
                }

                var titleH4 = document.createElement('h4');
                titleH4.className = 'tutorial-title';
                titleH4.textContent = video.title || '';
                infoDiv.appendChild(titleH4);

                var descP = document.createElement('p');
                descP.className = 'tutorial-desc';
                descP.textContent = video.description || '';
                infoDiv.appendChild(descP);

                card.appendChild(thumbDiv);
                card.appendChild(infoDiv);

                card.addEventListener('click', function () {
                  var vidId = video.youtube_id || (window.SFX_CONTENT_SERVICE ? window.SFX_CONTENT_SERVICE.extractYouTubeId(video.youtube_url) : '');
                  if (mainIframe && vidId) {
                    mainIframe.src = 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(vidId) + '?autoplay=1&rel=0';
                    mainIframe.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  } else {
                    openVideoModal(video);
                  }
                });

                gridContainer.appendChild(card);
              });
            } else {
              gridContainer.style.display = 'none';
              gridContainer.innerHTML = '';
            }
          }
        }
      } catch (err) {
        console.error('Failed to load dynamic tutorials:', err);
      }
    }
  }

  // ── 4. PRICING SECTION & RAZORPAY CHECKOUT ──
  function setupPricingAndCheckout() {
    var modal = document.getElementById('checkout-modal');
    var modalClose = document.getElementById('checkout-close');
    var modalBackdrop = document.getElementById('checkout-backdrop');
    var buyButtons = document.querySelectorAll('.sfx-buy-trigger');
    var checkoutForm = document.getElementById('checkout-form');
    var emailInput = document.getElementById('checkout-email');
    var submitBtn = document.getElementById('checkout-submit-btn');
    var errorMsg = document.getElementById('checkout-error-msg');
    var successView = document.getElementById('checkout-success');
    var issuedKeyVal = document.getElementById('issued-license-key-val');
    var copyKeyBtn = document.getElementById('btn-copy-license-key');
    var successEmailDisp = document.getElementById('success-email-display');
    var successPayIdDisp = document.getElementById('success-payment-id-display');
    var successEmailStatusDisp = document.getElementById('success-email-status-display');
    var goToDashboardBtn = document.getElementById('btn-go-to-dashboard');

    var activeCheckoutFlow = 'india'; // 'india' (INR) | 'international' (USD)

    function getCheckoutPayBtnHtml() {
      var st = window.SFX_LAUNCH_OFFER && typeof window.SFX_LAUNCH_OFFER.getState === 'function'
        ? window.SFX_LAUNCH_OFFER.getState()
        : { active_display: '₹99', selected_currency: 'INR' };
      return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="1" y="4" width="22" height="16" rx="2" ry="2"></rect><line x1="1" y1="10" x2="23" y2="10"></line></svg> <span id="checkout-submit-label">Pay ' + st.active_display + ' via Razorpay</span>';
    }

    function openCheckoutForFlow(flow, prefillEmail) {
      activeCheckoutFlow = flow === 'international' ? 'international' : 'india';
      if (window.SFX_LAUNCH_OFFER && typeof window.SFX_LAUNCH_OFFER.setRegion === 'function') {
        window.SFX_LAUNCH_OFFER.setRegion(activeCheckoutFlow === 'international' ? 'INTL' : 'IN');
      }
      if (modal) {
        modal.classList.add('is-open');
        document.body.classList.add('sfx-modal-open');
        document.body.style.overflow = 'hidden';
        if (window.SFX_LAUNCH_OFFER && typeof window.SFX_LAUNCH_OFFER.refresh === 'function') {
          window.SFX_LAUNCH_OFFER.refresh();
        }
        var tierName = document.getElementById('checkout-tier-name');
        if (tierName) {
          tierName.textContent = 'SFX Composer Ultimate Bundle';
        }
        if (emailInput && prefillEmail && typeof prefillEmail === 'string') {
          emailInput.value = prefillEmail.trim();
        }
        if (checkoutForm) checkoutForm.style.display = 'flex';
        if (successView) successView.style.display = 'none';
        if (errorMsg) errorMsg.style.display = 'none';
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.innerHTML = getCheckoutPayBtnHtml();
        }
        if (typeof resetCheckoutCoupon === 'function') {
          resetCheckoutCoupon(false);
        }
      }
    }

    function initiateIndiaCheckout(prefillEmail) {
      openCheckoutForFlow('india', prefillEmail);
    }

    function initiateInternationalCheckout(prefillEmail) {
      openCheckoutForFlow('international', prefillEmail);
    }

    function openCheckout(prefillEmail) {
      var st = window.SFX_LAUNCH_OFFER && typeof window.SFX_LAUNCH_OFFER.getState === 'function'
        ? window.SFX_LAUNCH_OFFER.getState()
        : { selected_region: 'IN' };
      if (st.selected_region === 'INTL') {
        initiateInternationalCheckout(prefillEmail);
      } else {
        initiateIndiaCheckout(prefillEmail);
      }
    }

    window.initiateIndiaCheckout = initiateIndiaCheckout;
    window.initiateInternationalCheckout = initiateInternationalCheckout;
    window.openSFXCheckout = openCheckout;

    function closeCheckout() {
      if (modal) {
        modal.classList.remove('is-open');
        document.body.classList.remove('sfx-modal-open');
        document.body.style.overflow = '';
      }
    }

    buyButtons.forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        var explicitFlow = btn.getAttribute('data-checkout-flow');
        if (explicitFlow === 'international') {
          initiateInternationalCheckout();
        } else if (explicitFlow === 'india') {
          initiateIndiaCheckout();
        } else {
          openCheckout();
        }
      });
    });

    if (modalClose) modalClose.addEventListener('click', closeCheckout);
    if (modalBackdrop) modalBackdrop.addEventListener('click', closeCheckout);

    // ── Checkout Coupon Apply / Remove Controller ──
    var appliedCheckoutCoupon = null;
    var cpnInput = document.getElementById('checkout-coupon-input');
    var cpnApplyBtn = document.getElementById('checkout-coupon-apply');
    var cpnRemoveBtn = document.getElementById('checkout-coupon-remove');
    var cpnStatusEl = document.getElementById('checkout-coupon-status');
    var cpnBreakdownEl = document.getElementById('checkout-coupon-breakdown');
    var cpnOrigEl = document.getElementById('cpn-brk-orig');
    var cpnLabelEl = document.getElementById('cpn-brk-label');
    var cpnDiscEl = document.getElementById('cpn-brk-disc');
    var cpnFinalEl = document.getElementById('cpn-brk-final');
    var checkoutTotalEl = document.getElementById('checkout-total-price');
    var checkoutSubmitLabelEl = document.getElementById('checkout-submit-label');

    function formatMoney(amount, currency) {
      var sym = String(currency || 'INR').toUpperCase() === 'USD' ? '$' : '₹';
      var num = Number(amount) || 0;
      return sym + (Number.isInteger(num) ? String(num) : num.toFixed(2));
    }

    function resetCheckoutCoupon(keepStatus) {
      appliedCheckoutCoupon = null;
      if (cpnInput) {
        cpnInput.disabled = false;
        if (!keepStatus) cpnInput.value = '';
      }
      if (cpnApplyBtn) {
        cpnApplyBtn.style.display = 'inline-flex';
        cpnApplyBtn.disabled = false;
        cpnApplyBtn.textContent = 'Apply';
      }
      if (cpnRemoveBtn) cpnRemoveBtn.style.display = 'none';
      if (cpnBreakdownEl) cpnBreakdownEl.style.display = 'none';
      if (!keepStatus && cpnStatusEl) cpnStatusEl.style.display = 'none';

      var st = window.SFX_LAUNCH_OFFER && typeof window.SFX_LAUNCH_OFFER.getState === 'function'
        ? window.SFX_LAUNCH_OFFER.getState()
        : null;
      if (st) {
        var cur = st.selected_currency === 'USD' ? 'USD' : 'INR';
        var basePrice = cur === 'USD' ? (st.offer_active ? 3.99 : 24.95) : (st.offer_active ? 99 : 199);
        var fmt = formatMoney(basePrice, cur);
        if (checkoutTotalEl) checkoutTotalEl.textContent = fmt;
        if (checkoutSubmitLabelEl) checkoutSubmitLabelEl.textContent = 'Pay ' + fmt + ' via Razorpay';
      }
    }

    if (cpnApplyBtn && cpnInput) {
      cpnApplyBtn.addEventListener('click', async function () {
        var code = (cpnInput.value || '').trim().toUpperCase();
        if (!code) {
          if (cpnStatusEl) {
            cpnStatusEl.style.display = 'block';
            cpnStatusEl.style.color = '#ff8580';
            cpnStatusEl.textContent = 'Please enter a coupon code.';
          }
          return;
        }
        var offerSt = window.SFX_LAUNCH_OFFER && typeof window.SFX_LAUNCH_OFFER.getState === 'function'
          ? window.SFX_LAUNCH_OFFER.getState()
          : { selected_currency: 'INR' };
        var currency = offerSt.selected_currency === 'USD' ? 'USD' : 'INR';
        var emailVal = emailInput ? emailInput.value.trim().toLowerCase() : '';

        cpnApplyBtn.disabled = true;
        cpnApplyBtn.textContent = 'Checking…';
        if (cpnStatusEl) {
          cpnStatusEl.style.display = 'block';
          cpnStatusEl.style.color = '#93c5fd';
          cpnStatusEl.textContent = 'Validating coupon code…';
        }

        try {
          var res = await window.SFX_PAYMENT_SERVICE.validateCoupon(code, {
            email: emailVal,
            currency: currency,
            product: 'sfx_composer_bundle'
          });
          appliedCheckoutCoupon = res;
          var origTxt = formatMoney(res.original_amount, res.currency);
          var discTxt = formatMoney(res.discount_amount, res.currency);
          var finalTxt = formatMoney(res.final_amount, res.currency);
          var discDesc = res.discount_type === 'percentage'
            ? ('Coupon ' + res.code + ' (' + res.discount_value + '% OFF)')
            : ('Coupon ' + res.code + ' (' + discTxt + ' OFF)');

          if (cpnOrigEl) cpnOrigEl.textContent = origTxt;
          if (cpnLabelEl) cpnLabelEl.textContent = discDesc;
          if (cpnDiscEl) cpnDiscEl.textContent = '-' + discTxt;
          if (cpnFinalEl) cpnFinalEl.textContent = finalTxt;
          if (cpnBreakdownEl) cpnBreakdownEl.style.display = 'flex';
          if (checkoutTotalEl) checkoutTotalEl.textContent = finalTxt;
          if (checkoutSubmitLabelEl) checkoutSubmitLabelEl.textContent = 'Pay ' + finalTxt + ' via Razorpay';
          if (cpnStatusEl) {
            cpnStatusEl.style.display = 'block';
            cpnStatusEl.style.color = '#35ea86';
            cpnStatusEl.textContent = '✓ Coupon ' + res.code + ' applied! You save ' + discTxt + '.';
          }
          cpnInput.value = res.code;
          cpnInput.disabled = true;
          cpnApplyBtn.style.display = 'none';
          if (cpnRemoveBtn) cpnRemoveBtn.style.display = 'inline-flex';
        } catch (err) {
          appliedCheckoutCoupon = null;
          if (cpnBreakdownEl) cpnBreakdownEl.style.display = 'none';
          if (cpnStatusEl) {
            cpnStatusEl.style.display = 'block';
            cpnStatusEl.style.color = '#ff8580';
            cpnStatusEl.textContent = err.message || 'Invalid or expired coupon code.';
          }
          cpnApplyBtn.disabled = false;
          cpnApplyBtn.textContent = 'Apply';
        }
      });
    }

    if (cpnRemoveBtn) {
      cpnRemoveBtn.addEventListener('click', function () {
        resetCheckoutCoupon(false);
      });
    }

    // Clear applied coupon if customer switches region (INR <-> USD)
    document.querySelectorAll('#checkout-modal [data-region-select]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (appliedCheckoutCoupon) resetCheckoutCoupon(false);
      });
    });

    // Form submit: Call Supabase create-razorpay-order and launch Razorpay Standard Checkout
    if (checkoutForm) {
      checkoutForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        var email = emailInput.value.trim().toLowerCase();
        if (!email || !email.includes('@')) {
          if (errorMsg) {
            errorMsg.textContent = 'Please enter a valid email address.';
            errorMsg.style.display = 'block';
          }
          return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = 'Creating secure Razorpay order…';
        if (errorMsg) errorMsg.style.display = 'none';

        try {
          var offerState = window.SFX_LAUNCH_OFFER && typeof window.SFX_LAUNCH_OFFER.getState === 'function'
            ? window.SFX_LAUNCH_OFFER.getState()
            : { selected_currency: 'INR', offer_active: true };
          var isInternational = offerState.selected_currency === 'USD';
          activeCheckoutFlow = isInternational ? 'international' : 'india';
          if (window.SFX_LAUNCH_OFFER && typeof window.SFX_LAUNCH_OFFER.trackEvent === 'function') {
            window.SFX_LAUNCH_OFFER.trackEvent('checkout_initiated');
          }
          var checkoutSessionId = 'chk_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
          if (window.SFX_PAYMENT_SERVICE && typeof window.SFX_PAYMENT_SERVICE.trackPaymentAttempt === 'function') {
            window.SFX_PAYMENT_SERVICE.trackPaymentAttempt({
              session_id: checkoutSessionId,
              event_type: 'checkout_started',
              customer_email: email,
              currency: isInternational ? 'USD' : 'INR',
              coupon_code: appliedCheckoutCoupon ? appliedCheckoutCoupon.code : null
            });
          }
          var orderData = isInternational
            ? await window.SFX_PAYMENT_SERVICE.createInternationalOrder(email, {
                expected_offer_active: offerState.offer_active,
                coupon_code: appliedCheckoutCoupon ? appliedCheckoutCoupon.code : ''
              })
            : await window.SFX_PAYMENT_SERVICE.createIndiaOrder(email, {
                expected_offer_active: offerState.offer_active,
                coupon_code: appliedCheckoutCoupon ? appliedCheckoutCoupon.code : ''
              });

          var expectedCur = isInternational ? 'USD' : 'INR';
          if (String(orderData.currency || '').toUpperCase() !== expectedCur) {
            throw new Error('Currency mismatch: expected ' + expectedCur + ' order but received ' + (orderData.currency || 'unknown') + '.');
          }

          if (typeof window.Razorpay !== 'function') {
            throw new Error('Razorpay Checkout SDK failed to load. Please check your internet connection.');
          }

          if (!orderData.key_id || orderData.key_id === 'rzp_test_placeholder') {
            throw new Error(orderData.message || 'Razorpay Key ID is not configured on the backend. Please configure RAZORPAY_KEY_ID in Supabase secrets.');
          }

          submitBtn.textContent = 'Opening Razorpay Checkout…';

          var options = {
            key: orderData.key_id,
            amount: orderData.amount,
            currency: orderData.currency || 'INR',
            name: 'SFX Composer',
            description: (window.SFX_FEATURE_FLAGS && window.SFX_FEATURE_FLAGS.ENABLE_AUDIO_EFFECTS_STORE)
              ? 'SFX Composer Ultimate Bundle (Software + 6GB SFX Library)'
              : 'SFX Composer Pro Software (Premiere Pro & After Effects Extension)',
            image: 'assets/brand/mark-128.png',
            order_id: orderData.order_id,
            prefill: {
              email: email
            },
            theme: {
              color: '#0a84ff'
            },
            handler: async function (response) {
              submitBtn.textContent = 'Verifying cryptographic signature…';
              try {
                await verifyAndDisplayPayment({
                  razorpay_order_id: response.razorpay_order_id || orderData.order_id,
                  razorpay_payment_id: response.razorpay_payment_id,
                  razorpay_signature: response.razorpay_signature,
                  email: email
                });
                if (window.SFX_LAUNCH_OFFER && typeof window.SFX_LAUNCH_OFFER.trackEvent === 'function') {
                  window.SFX_LAUNCH_OFFER.trackEvent('payment_success');
                }
              } catch (verErr) {
                if (errorMsg) {
                  errorMsg.textContent = 'Verification Failed: ' + verErr.message;
                  errorMsg.style.display = 'block';
                }
                submitBtn.disabled = false;
                submitBtn.innerHTML = getCheckoutPayBtnHtml();
              }
            },
            modal: {
              ondismiss: function () {
                if (window.SFX_PAYMENT_SERVICE && typeof window.SFX_PAYMENT_SERVICE.trackPaymentAttempt === 'function') {
                  window.SFX_PAYMENT_SERVICE.trackPaymentAttempt({
                    session_id: checkoutSessionId,
                    event_type: 'checkout_abandoned',
                    customer_email: email,
                    provider_order_id: orderData.order_id,
                    amount: Number(orderData.final_amount || orderData.active_price_major || (orderData.amount / 100)),
                    currency: orderData.currency || 'INR',
                    coupon_code: orderData.coupon_code || null
                  });
                }
                submitBtn.disabled = false;
                submitBtn.innerHTML = getCheckoutPayBtnHtml();
                if (errorMsg) {
                  errorMsg.textContent = 'Payment cancelled or dismissed. You can retry whenever you are ready.';
                  errorMsg.style.display = 'block';
                }
              }
            }
          };

          var rzp = new window.Razorpay(options);
          rzp.on('payment.failed', function (resp) {
            if (window.SFX_LAUNCH_OFFER && typeof window.SFX_LAUNCH_OFFER.trackEvent === 'function') {
              window.SFX_LAUNCH_OFFER.trackEvent('payment_failed');
            }
            if (window.SFX_PAYMENT_SERVICE && typeof window.SFX_PAYMENT_SERVICE.trackPaymentAttempt === 'function') {
              window.SFX_PAYMENT_SERVICE.trackPaymentAttempt({
                session_id: checkoutSessionId,
                event_type: 'payment_failed',
                customer_email: email,
                provider_order_id: orderData.order_id,
                provider_payment_id: resp && resp.error && resp.error.metadata ? resp.error.metadata.payment_id : null,
                amount: Number(orderData.final_amount || orderData.active_price_major || (orderData.amount / 100)),
                currency: orderData.currency || 'INR',
                coupon_code: orderData.coupon_code || null,
                failure_reason: (resp && resp.error && (resp.error.description || resp.error.reason)) || 'Payment failed in checkout'
              });
            }
            submitBtn.disabled = false;
            submitBtn.innerHTML = getCheckoutPayBtnHtml();
            if (errorMsg) {
              errorMsg.textContent = 'Payment Failed: ' + (resp.error.description || resp.error.reason || 'Transaction could not be completed.');
              errorMsg.style.display = 'block';
            }
          });
          if (window.SFX_PAYMENT_SERVICE && typeof window.SFX_PAYMENT_SERVICE.trackPaymentAttempt === 'function') {
            window.SFX_PAYMENT_SERVICE.trackPaymentAttempt({
              session_id: checkoutSessionId,
              event_type: 'payment_attempted',
              customer_email: email,
              provider_order_id: orderData.order_id,
              amount: Number(orderData.final_amount || orderData.active_price_major || (orderData.amount / 100)),
              currency: orderData.currency || 'INR',
              coupon_code: orderData.coupon_code || null
            });
          }
          rzp.open();
        } catch (err) {
          if (errorMsg) {
            errorMsg.textContent = 'Checkout Error: ' + err.message;
            errorMsg.style.display = 'block';
          }
          submitBtn.disabled = false;
          submitBtn.innerHTML = getCheckoutPayBtnHtml();
        }
      });
    }

    // Common payment verification & UI update
    async function verifyAndDisplayPayment(payload) {
      var result = await window.SFX_PAYMENT_SERVICE.verifyPayment(payload);

      if (checkoutForm) checkoutForm.style.display = 'none';
      if (successView) successView.style.display = 'block';

      if (issuedKeyVal) issuedKeyVal.textContent = result.license_key;
      if (successEmailDisp) successEmailDisp.textContent = result.email;
      if (successPayIdDisp) successPayIdDisp.textContent = result.payment_id;
      var successAmtDisp = document.getElementById('success-amount-display');
      if (successAmtDisp) {
        var cur = String(result.currency || 'INR').toUpperCase();
        var amtVal = result.final_amount != null ? result.final_amount : (result.amount != null ? result.amount : 99);
        successAmtDisp.textContent = formatMoney(amtVal, cur);
      }
      if (successEmailStatusDisp) {
        successEmailStatusDisp.textContent = 'Instant Website Access Active';
        successEmailStatusDisp.style.color = 'var(--sfx-positive)';
      }

      // Deliver verified download links securely post-verification
      var successZxpBtn = document.getElementById('success-download-zxp-btn');
      var successDriveBtn = document.getElementById('success-sfx-library-btn');

      if (successZxpBtn && result.downloads && result.downloads.zxp_url) {
        successZxpBtn.href = result.downloads.zxp_url;
      }
      if (successDriveBtn && result.downloads && result.downloads.sfx_library_url) {
        successDriveBtn.href = result.downloads.sfx_library_url;
      }
    }

    // 1-Click Copy Key
    if (copyKeyBtn) {
      copyKeyBtn.addEventListener('click', function () {
        var key = issuedKeyVal.textContent;
        navigator.clipboard.writeText(key).then(function () {
          copyKeyBtn.textContent = 'Copied!';
          copyKeyBtn.style.color = 'var(--sfx-positive)';
          setTimeout(function () {
            copyKeyBtn.textContent = 'Copy Key';
            copyKeyBtn.style.color = '#fff';
          }, 2000);
        });
      });
    }

    // Navigate to Customer Dashboard
    if (goToDashboardBtn) {
      goToDashboardBtn.addEventListener('click', function () {
        closeCheckout();
        var openDashboardLink = document.getElementById('open-customer-dashboard-btn');
        if (openDashboardLink) {
          openDashboardLink.click();
        }
      });
    }

    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal && modal.classList.contains('is-open')) {
        closeCheckout();
      }
    });
  }

  // ── 5. SIMPLIFIED CUSTOMER LICENSE RETRIEVAL & MY LICENSES ──
  function setupCustomerDashboard() {
    var modal = document.getElementById('customer-dashboard-modal');
    var modalClose = document.getElementById('cdm-close');
    var modalBackdrop = document.getElementById('cdm-backdrop');
    var openBtn = document.getElementById('open-customer-dashboard-btn');

    // Views
    var authView = document.getElementById('cdm-auth-view');
    var dashboardView = document.getElementById('cdm-dashboard-view');
    var authStatus = document.getElementById('cdm-auth-status');

    // Recent session quick access banner
    var recentSessionBanner = document.getElementById('cdm-recent-session-banner');
    var recentSessionEmail = document.getElementById('cdm-recent-session-email');
    var btnInstantUnlock = document.getElementById('cdm-btn-instant-unlock');

    // Minimal Lookup Form Elements
    var lookupForm = document.getElementById('cdm-lookup-form');
    var emailInput = document.getElementById('cdm-email-input');
    var paymentInput = document.getElementById('cdm-payment-id-input');
    var proofContainer = document.getElementById('cdm-proof-container');
    var proofInput = document.getElementById('cdm-proof-input');
    var btnLookup = document.getElementById('cdm-btn-lookup');

    // Dashboard View Elements
    var authEmailDisplay = document.getElementById('cdm-auth-email-display');
    var btnSignout = document.getElementById('cdm-btn-signout');
    var statusBanner = document.getElementById('cdm-account-status-banner');
    var licensesContainer = document.getElementById('cdm-licenses-container');
    var downloadsContainer = document.getElementById('cdm-downloads-container');
    var ordersTbody = document.getElementById('cdm-orders-tbody');
    var setupGuide = document.getElementById('cdm-setup-guide');

    var currentAuthEmail = '';
    var activeCustomerSession = null;

    // ── EMAIL DELIVERABILITY & VALIDATION ENGINE ──
    function validateEmailDeliverability(rawEmail) {
      if (!rawEmail || typeof rawEmail !== 'string') {
        return { valid: false, error: 'Please enter your registered purchase email address.' };
      }

      var email = rawEmail.trim().toLowerCase();

      // 1. Minimum & Maximum Length
      if (email.length < 5 || email.length > 254) {
        return { valid: false, error: 'Email address must be between 5 and 254 characters.' };
      }

      // 2. Strict RFC 5322 regex validation
      var emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
      if (!emailRegex.test(email)) {
        return { valid: false, error: 'Please enter a valid email address (e.g., editor@studio.com).' };
      }

      var parts = email.split('@');
      if (parts.length !== 2) {
        return { valid: false, error: 'Email address must contain exactly one "@" symbol.' };
      }

      var user = parts[0];
      var domain = parts[1];

      // 3. Domain validation
      if (!domain.includes('.')) {
        return { valid: false, error: 'Domain must include a valid extension (e.g. .com, .org, .net).' };
      }

      if (domain.startsWith('.') || domain.endsWith('.') || domain.startsWith('-') || domain.endsWith('-')) {
        return { valid: false, error: 'Domain name contains invalid leading or trailing characters.' };
      }

      if (domain.includes('..')) {
        return { valid: false, error: 'Domain name cannot contain consecutive dots.' };
      }

      var domainParts = domain.split('.');
      var tld = domainParts[domainParts.length - 1];
      if (tld.length < 2 || !/^[a-z]+$/.test(tld)) {
        return { valid: false, error: 'Email has an invalid domain extension (.' + tld + ').' };
      }

      // 4. Common Typo Detection (prevents high-frequency accidental bounces)
      var typoMap = {
        'gnail.com': 'gmail.com',
        'gmai.com': 'gmail.com',
        'gamil.com': 'gmail.com',
        'gmial.com': 'gmail.com',
        'hotmial.com': 'hotmail.com',
        'hotmai.com': 'hotmail.com',
        'yaho.com': 'yahoo.com',
        'yahooo.com': 'yahoo.com',
        'outlok.com': 'outlook.com',
        'outloo.com': 'outlook.com',
        'icld.com': 'icloud.com'
      };
      if (typoMap[domain]) {
        return {
          valid: false,
          error: 'Did you mean ' + user + '@' + typoMap[domain] + '? Please verify your email spelling.'
        };
      }

      // 5. Block known disposable, dummy, and fabricated test domains
      var blockedDomains = [
        'example.com',
        'example.org',
        'example.net',
        'test.com',
        'tempmail.com',
        '10minutemail.com',
        'mailinator.com',
        'guerrillamail.com',
        'throwawaymail.com',
        'fake.com',
        'fakemail.com'
      ];
      if (blockedDomains.includes(domain)) {
        return {
          valid: false,
          error: 'Disposable and placeholder email domains are not allowed. Please enter your real purchase email address.'
        };
      }

      return { valid: true, email: email };
    }

    // ── RESEND COOLDOWNS & RATE LIMITING ENGINE ──
    var COOLDOWN_SECONDS = 60;
    var cooldownTimers = {};

    function getCooldownKey(action, email) {
      return 'sfx_cooldown_' + action + '_' + (email ? encodeURIComponent(email) : 'global');
    }

    function getRemainingCooldown(action, email) {
      try {
        var key = getCooldownKey(action, email);
        var lastSent = parseInt(localStorage.getItem(key) || '0', 10);
        if (!lastSent) return 0;
        var elapsed = Math.floor((Date.now() - lastSent) / 1000);
        return elapsed < COOLDOWN_SECONDS ? (COOLDOWN_SECONDS - elapsed) : 0;
      } catch (e) {
        return 0;
      }
    }

    function recordEmailSend(action, email) {
      try {
        var key = getCooldownKey(action, email);
        localStorage.setItem(key, String(Date.now()));
      } catch (e) {}
    }

    function startButtonCooldown(btnEl, defaultText, remainingSeconds, onComplete) {
      if (!btnEl) return;
      if (cooldownTimers[btnEl.id]) {
        clearInterval(cooldownTimers[btnEl.id]);
      }

      var secs = remainingSeconds;
      btnEl.disabled = true;
      btnEl.textContent = 'Retry available in ' + secs + 's';

      cooldownTimers[btnEl.id] = setInterval(function () {
        secs--;
        if (secs <= 0) {
          clearInterval(cooldownTimers[btnEl.id]);
          delete cooldownTimers[btnEl.id];
          btnEl.disabled = false;
          btnEl.textContent = defaultText;
          if (typeof onComplete === 'function') onComplete();
        } else {
          btnEl.textContent = 'Retry available in ' + secs + 's';
        }
      }, 1000);
    }

    // ── SUPABASE AUTH ERROR FORMATTER ──
    function formatAuthError(err) {
      if (!err) return 'No verified purchase was found matching these details.';
      var raw = (typeof err === 'string' ? err : err.message || err.error_description || err.msg || '');
      var msg = raw.toLowerCase();

      if (msg.includes('refunded') || msg.includes('revoked')) {
        return 'This purchase has been refunded or revoked. Access to licenses and downloads is disabled.';
      }
      if (msg.includes('failed') || msg.includes('cancelled')) {
        return 'Payment for this order was not completed. No active license found.';
      }
      if (msg.includes('pending')) {
        return 'Payment for this order is pending confirmation. Please check back shortly.';
      }
      if (msg.includes('rate limit') || msg.includes('too many requests') || (err && err.error_code === 'over_email_send_rate_limit')) {
        return 'Too many requests. Service is temporarily rate-limited. Please wait a minute before searching again.';
      }
      if (msg.includes('invalid login credentials') || msg.includes('invalid credentials')) {
        return 'Invalid email or password. If you have not created an account yet, please use Create Account.';
      }
      if (msg.includes('user already registered') || msg.includes('already exists')) {
        return 'An account already exists for this email. Please sign in or use Forgot Password.';
      }
      if (msg.includes('network') || msg.includes('fetch') || msg.includes('failed to fetch')) {
        return 'Could not connect to verification server. Please check your internet connection.';
      }
      if (msg.includes('not_paid') || msg.includes('no verified purchase') || msg.includes('forbidden') || msg.includes('access denied')) {
        return raw || 'No verified purchase was found matching these details. Please check your purchase email and Razorpay Payment ID.';
      }
      return raw || 'No verified purchase was found matching these details.';
    }

    // Expose deliverability validator globally for unit testing
    window.SFX_VALIDATE_EMAIL = validateEmailDeliverability;
    window.SFX_COOLDOWN_CHECK = getRemainingCooldown;
    window.SFX_FORMAT_AUTH_ERROR = formatAuthError;

    function setAuthStatus(msg, isSuccess) {
      if (!authStatus) return;
      if (!msg) {
        authStatus.style.display = 'none';
        return;
      }
      authStatus.style.display = 'block';
      authStatus.textContent = msg;
      authStatus.style.background = isSuccess ? 'rgba(48, 209, 88, 0.15)' : 'rgba(255, 69, 58, 0.15)';
      authStatus.style.color = isSuccess ? 'var(--sfx-positive)' : 'var(--sfx-critical)';
      authStatus.style.border = isSuccess ? '1px solid rgba(48, 209, 88, 0.3)' : '1px solid rgba(255, 69, 58, 0.3)';
    }

    function showAuthView() {
      if (authView) authView.style.display = 'block';
      if (dashboardView) dashboardView.style.display = 'none';
    }

    function showDashboardView() {
      if (authView) authView.style.display = 'none';
      if (dashboardView) dashboardView.style.display = 'flex';
    }

    async function checkCurrentSession() {
      try {
        try { localStorage.removeItem('sfx_customer_session'); } catch (e) {}
        var rawSess = sessionStorage.getItem('sfx_customer_session');
        if (rawSess) {
          var cached = JSON.parse(rawSess);
          if (cached && cached.email && (cached.token || cached.order_id || cached.payment_id)) {
            activeCustomerSession = cached;
            if (recentSessionBanner && recentSessionEmail) {
              recentSessionEmail.textContent = cached.email;
              recentSessionBanner.style.display = 'block';
            }
            if (emailInput && !emailInput.value) {
              emailInput.value = cached.email;
            }
            var bestPaymentRef = cached.payment_id || cached.order_id || '';
            if (paymentInput && !paymentInput.value && bestPaymentRef) {
              paymentInput.value = bestPaymentRef;
              paymentInput.dataset.autofilled = 'true';
            }
          }
        }
      } catch (e) {}

      showAuthView();
      return false;
    }

    async function openDashboard() {
      if (modal) {
        modal.classList.add('is-open');
        document.body.style.overflow = 'hidden';
        await checkCurrentSession();
      }
    }

    function closeDashboard() {
      if (modal) {
        modal.classList.remove('is-open');
        document.body.style.overflow = '';
      }
    }

    // Attach click listeners to all dashboard triggers
    var dashboardTriggers = document.querySelectorAll('.open-customer-dashboard-link, .open-customer-dashboard-trigger, #open-customer-dashboard-btn, [id^="open-customer-dashboard-footer-btn"], a[href="#customer-dashboard"]');
    dashboardTriggers.forEach(function (trigger) {
      trigger.addEventListener('click', function (e) {
        e.preventDefault();
        openDashboard();
      });
    });

    window.addEventListener('hashchange', function () {
      if (window.location.hash === '#customer-dashboard') {
        openDashboard();
      }
    });

    if (window.location.hash === '#customer-dashboard') {
      openDashboard();
    }

    if (modalClose) modalClose.addEventListener('click', closeDashboard);
    if (modalBackdrop) modalBackdrop.addEventListener('click', closeDashboard);

    // Instant unlock via recent purchase session
    if (btnInstantUnlock) {
      btnInstantUnlock.addEventListener('click', async function () {
        if (!activeCustomerSession) return;
        this.disabled = true;
        this.textContent = 'Verifying…';
        try {
          var paymentRef = activeCustomerSession.payment_id || activeCustomerSession.order_id || (paymentInput ? paymentInput.value.trim() : '');
          var portal = await window.SFX_PAYMENT_SERVICE.getCustomerPortal({
            email: activeCustomerSession.email,
            order_id: activeCustomerSession.order_id,
            payment_id: paymentRef,
            token: activeCustomerSession.token
          });
          await loadVerifiedPortalData(portal, activeCustomerSession.email);
        } catch (err) {
          setAuthStatus('Could not verify recent session: ' + err.message, false);
        } finally {
          this.disabled = false;
          this.textContent = 'Open My Dashboard';
        }
      });
    }

    // Invalidate cached session if customer types a different email address
    if (emailInput) {
      emailInput.addEventListener('input', function () {
        var cleanVal = (this.value || '').trim().toLowerCase();
        if (activeCustomerSession && activeCustomerSession.email && activeCustomerSession.email.toLowerCase() !== cleanVal) {
          activeCustomerSession = null;
          sessionStorage.removeItem('sfx_customer_session');
          localStorage.removeItem('sfx_customer_session');
          if (recentSessionBanner) recentSessionBanner.style.display = 'none';
          if (paymentInput && paymentInput.dataset.autofilled === 'true') {
            paymentInput.value = '';
            delete paymentInput.dataset.autofilled;
          }
        }
      });
    }

    // In-flight submission lock to prevent duplicate requests
    var isSubmittingLookup = false;

    // ── SUBMIT: FIND MY LICENSE (EMAIL + PAYMENT ID) ──
    if (lookupForm) {
      lookupForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        if (isSubmittingLookup) return;

        var emailCheck = validateEmailDeliverability(emailInput?.value);
        if (!emailCheck.valid) {
          setAuthStatus(emailCheck.error, false);
          return;
        }

        var email = emailCheck.email;
        var paymentId = (paymentInput?.value || proofInput?.value || '').trim();

        if (!paymentId) {
          setAuthStatus('Please enter your Razorpay Payment ID from your email receipt.', false);
          if (paymentInput) paymentInput.focus();
          return;
        }

        // Reset previous dashboard DOM elements to prevent stale/cross-customer view
        if (licensesContainer) licensesContainer.innerHTML = '';
        if (statusBanner) statusBanner.innerHTML = '';
        if (authEmailDisplay) authEmailDisplay.textContent = '';

        isSubmittingLookup = true;
        btnLookup.disabled = true;
        var origBtnText = btnLookup.textContent;
        btnLookup.textContent = 'Verifying Purchase…';
        setAuthStatus('', true);

        try {
          var payload = { email: email, payment_id: paymentId };
          var portal = await window.SFX_PAYMENT_SERVICE.getCustomerPortal(payload);

          if (portal && portal.ok && portal.is_paid) {
            currentAuthEmail = portal.email || email;
            if (portal.token) {
              sessionStorage.setItem('sfx_customer_session', JSON.stringify({
                email: currentAuthEmail,
                payment_id: paymentId,
                token: portal.token
              }));
            }
            setAuthStatus('', true);
            await loadVerifiedPortalData(portal, currentAuthEmail);
          } else {
            if (licensesContainer) licensesContainer.innerHTML = '';
            if (statusBanner) statusBanner.innerHTML = '';
            if (authEmailDisplay) authEmailDisplay.textContent = '';
            setAuthStatus(portal?.message || 'No verified purchase was found matching these details.', false);
          }
        } catch (err) {
          if (licensesContainer) licensesContainer.innerHTML = '';
          if (statusBanner) statusBanner.innerHTML = '';
          if (authEmailDisplay) authEmailDisplay.textContent = '';
          setAuthStatus(formatAuthError(err), false);
        } finally {
          isSubmittingLookup = false;
          btnLookup.disabled = false;
          btnLookup.textContent = origBtnText;
        }
      });
    }

    // ── SIGN OUT / SWITCH EMAIL ──
    if (btnSignout) {
      btnSignout.addEventListener('click', function () {
        sessionStorage.removeItem('sfx_customer_session');
        localStorage.removeItem('sfx_customer_session');
        activeCustomerSession = null;
        currentAuthEmail = '';
        if (recentSessionBanner) recentSessionBanner.style.display = 'none';
        if (emailInput) emailInput.value = '';
        if (paymentInput) {
          paymentInput.value = '';
          delete paymentInput.dataset.autofilled;
        }
        if (proofInput) proofInput.value = '';
        if (proofContainer) proofContainer.style.display = 'none';
        if (btnLookup) btnLookup.textContent = 'FIND MY LICENSE';
        if (licensesContainer) licensesContainer.innerHTML = '';
        if (statusBanner) statusBanner.innerHTML = '';
        if (authEmailDisplay) authEmailDisplay.textContent = '';
        setAuthStatus('', true);
        showAuthView();
      });
    }

    // ── RENDER VERIFIED PORTAL DATA ──
    async function loadVerifiedPortalData(portalData, emailHint) {
      if (licensesContainer) licensesContainer.innerHTML = '';
      if (statusBanner) statusBanner.innerHTML = '';

      var portal = portalData;
      if (typeof portalData === 'string') {
        portal = await window.SFX_PAYMENT_SERVICE.getCustomerPortal(portalData);
      }
      var email = portal.email || emailHint || 'Customer';
      var isPaid = !!(portal.is_paid || (portal.licenses && portal.licenses.length > 0) || (portal.orders && portal.orders.length > 0));
      var authToken = portal.token || (activeCustomerSession && activeCustomerSession.token) || '';

      if (authEmailDisplay) {
        authEmailDisplay.textContent = email;
      }

      // ── Entitlements: Plugin vs Library vs Bundle ──
      var hasPlugin = false;
      var hasLibrary = false;

      if (portal.entitlements) {
        hasPlugin = !!portal.entitlements.has_plugin;
        hasLibrary = !!portal.entitlements.has_library;
      } else {
        hasPlugin = Array.isArray(portal.licenses) && portal.licenses.length > 0;
        hasLibrary = !!(portal.downloads && portal.downloads.sfx_library_url);
      }

      var productName = portal.entitlements?.product_name || 
        ((hasPlugin && hasLibrary) ? 'SFX Composer Complete Bundle' : (hasPlugin ? 'SFX Composer Pro Software' : '6GB Master SFX Library'));

      // ── 1. Render Account Entitlement Status Banner ──
      if (statusBanner) {
        statusBanner.style.display = 'block';
        if (!isPaid) {
          var activeDisplayPrice = (window.SFX_LAUNCH_OFFER && typeof window.SFX_LAUNCH_OFFER.getState === 'function')
            ? window.SFX_LAUNCH_OFFER.getState().active_display
            : '₹99';
          statusBanner.innerHTML = 
            '<div class="sfx-dashboard-card" style="border: 1px solid rgba(255, 69, 58, 0.4); background: rgba(255, 69, 58, 0.05); padding: 16px; margin-bottom: 4px;">' +
              '<div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; flex-wrap: wrap; gap: 8px;">' +
                '<span class="sfx-badge-status revoked" style="color: #ff453a; border-color: rgba(255, 69, 58, 0.5); background: rgba(255, 69, 58, 0.1);">No Verified Purchase</span>' +
              '</div>' +
              '<p style="font-size: 12.5px; color: var(--sfx-text-muted); line-height: 1.5; margin: 0 0 14px 0;">' +
                'No verified purchase was found for this email address. Please make sure to enter the exact email used during checkout.' +
              '</p>' +
              '<button type="button" id="cdm-btn-upgrade-checkout" class="sfx-site-btn-primary" style="width: 100%; justify-content: center; height: 38px; font-size: 13px; font-weight: 700;">' +
                'Purchase SFX Composer (' + escapeHtml(activeDisplayPrice) + ')' +
              '</button>' +
            '</div>';

          var upgradeBtn = statusBanner.querySelector('#cdm-btn-upgrade-checkout');
          if (upgradeBtn) {
            upgradeBtn.addEventListener('click', function () {
              closeDashboard();
              if (typeof window.openSFXCheckout === 'function') {
                window.openSFXCheckout(email);
              } else {
                var buyBtn = document.querySelector('a[href="#buy-now"], .sfx-buy-trigger');
                if (buyBtn) buyBtn.click();
              }
            });
          }
        } else {
          statusBanner.innerHTML = 
            '<div class="sfx-dashboard-card" style="border: 1px solid rgba(16, 185, 129, 0.35); background: rgba(16, 185, 129, 0.05); padding: 14px; margin-bottom: 4px;">' +
              '<div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">' +
                '<div>' +
                  '<div style="font-size: 14px; font-weight: 700; color: #fff;">' + escapeHtml(productName) + '</div>' +
                  '<div style="font-size: 11.5px; color: var(--sfx-text-muted);">Verified Purchase • Lifetime Access • Official Order Granted</div>' +
                '</div>' +
                '<span class="sfx-badge-status active">Active Lifetime Entitlement</span>' +
              '</div>' +
            '</div>';
        }
      }

      // ── 2. Render Plugin License (Only if customer purchased plugin) ──
      // Requirement: If customer purchased only library, do not show plugin license.
      if (licensesContainer) {
        var licenses = portal.licenses || [];
        if (!isPaid || !hasPlugin || !licenses.length) {
          licensesContainer.innerHTML = '';
        } else {
          licensesContainer.innerHTML = licenses.map(function (lic) {
            var activeDevs = lic.active_devices || [];
            var devCount = activeDevs.length;
            var maxDevs = lic.max_devices || 1;
            var isExpired = lic.expires_at && new Date(lic.expires_at) < new Date();

            var statusBadge = '';
            if (lic.status === 'revoked') {
              statusBadge = '<span class="sfx-badge-status revoked">Revoked</span>';
            } else if (isExpired) {
              statusBadge = '<span class="sfx-badge-status revoked">Expired</span>';
            } else {
              statusBadge = '<span class="sfx-badge-status active">Active Lifetime</span>';
            }

            var workstationStatus = '';
            if (devCount > 0) {
              var devNames = activeDevs.map(function (d) { return escapeHtml(d.device_name || 'Workstation'); }).join(', ');
              workstationStatus = '<span style="color: var(--sfx-positive); font-weight: 600;">Bound to: ' + devNames + '</span> (' + escapeHtml(devCount) + '/' + escapeHtml(maxDevs) + ' Slots)';
            } else {
              workstationStatus = '<span style="color: var(--sfx-accent);">Available for Activation (0/' + escapeHtml(maxDevs) + ' Slots Bound)</span>';
            }

            var purchaseDateStr = lic.purchase_date || lic.created_at 
              ? new Date(lic.purchase_date || lic.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
              : 'Verified Purchase';

            var paymentStatusStr = lic.payment_status === 'completed'
              ? '<span style="color: var(--sfx-positive); font-weight: 600;">Paid (₹' + escapeHtml(lic.payment_amount || 199) + ')</span>'
              : (lic.payment_status ? '<span style="color: var(--sfx-caution);">' + escapeHtml(lic.payment_status) + '</span>' : '<span style="color: var(--sfx-positive);">Verified Purchase</span>');

            var expiryStr = lic.expires_at 
              ? new Date(lic.expires_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) 
              : 'Lifetime Access (Never Expires)';

            // Key Box with Reveal/Hide & Copy Buttons
            var keyBoxHtml = '';
            if (lic.license_key) {
              var safeKey = escapeHtml(lic.license_key);
              keyBoxHtml = 
                '<div style="background: #000; border: 1px solid var(--sfx-accent); border-radius: 8px; padding: 14px; margin: 12px 0;">' +
                  '<div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">' +
                    '<span style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: var(--sfx-accent); font-weight: 700;">Official License Key</span>' +
                    '<span style="font-size: 11px; color: var(--sfx-positive); font-weight: 600;">Verified & Active</span>' +
                  '</div>' +
                  '<div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;">' +
                    '<code class="portal-lic-key-val" data-raw="' + safeKey + '" style="font-family: var(--sfx-font-mono); font-size: 17px; font-weight: 800; color: #ffffff; letter-spacing: 0.08em; user-select: all;">' + safeKey + '</code>' +
                    '<div style="display: flex; gap: 6px;">' +
                      '<button type="button" class="btn-toggle-portal-key sfx-button sfx-button--quiet" style="height: 30px; font-size: 11px; padding: 0 12px; border: 1px solid var(--sfx-border); color: var(--sfx-accent);">' +
                        'Hide' +
                      '</button>' +
                      '<button type="button" class="btn-copy-portal-key sfx-button sfx-button--quiet" data-key="' + safeKey + '" style="height: 30px; font-size: 11px; padding: 0 12px; border: 1px solid var(--sfx-border); color: #fff;">' +
                        'Copy' +
                      '</button>' +
                    '</div>' +
                  '</div>' +
                '</div>';
            } else {
              keyBoxHtml = 
                '<div style="background: rgba(255, 69, 58, 0.08); border: 1px solid rgba(255, 69, 58, 0.35); border-radius: 8px; padding: 14px; margin: 12px 0;">' +
                  '<div style="color: #ff453a; font-weight: 700; font-size: 12.5px; margin-bottom: 6px; display: flex; align-items: center; gap: 6px;">' +
                    '<span>⚠️</span> Administrative Action Required: License Key Missing' +
                  '</div>' +
                  '<p style="font-size: 12px; color: var(--sfx-text-muted); line-height: 1.6; margin: 0 0 10px 0;">' +
                    'A valid purchase record exists for this order, but no encrypted license key was generated in the database.<br>' +
                    'Please contact support at <a href="mailto:sfxcomposer@gmail.com" style="color: var(--sfx-accent);">sfxcomposer@gmail.com</a> with your Payment ID (<code>' + escapeHtml(lic.provider_payment_id || 'receipt') + '</code>) to receive your official key.' +
                  '</p>' +
                  '<a href="mailto:sfxcomposer@gmail.com?subject=License%20Key%20Issue%20Request%20-%20Payment%20' + encodeURIComponent(lic.provider_payment_id || '') + '&body=Hello%20SFX%20Composer%20Support%2C%0A%0AMy%20verified%20purchase%20email%20is%3A%20' + encodeURIComponent(lic.customer_email || currentAuthEmail) + '%0APayment%20ID%3A%20' + encodeURIComponent(lic.provider_payment_id || '') + '%0AOrder%20ID%3A%20' + encodeURIComponent(lic.provider_order_id || '') + '%0ALicense%20ID%3A%20' + encodeURIComponent(lic.id || '') + '%0A%0APlease%20issue%20my%20license%20key.%20Thank%20you!" ' +
                  'style="display: inline-block; height: 32px; line-height: 32px; padding: 0 16px; background: rgba(255,69,58,0.15); border: 1px solid rgba(255,69,58,0.5); border-radius: 6px; color: #ff453a; font-size: 12px; font-weight: 700; text-decoration: none;">' +
                    'Request License Key from Support' +
                  '</a>' +
                '</div>';
            }

            return '<div class="sfx-dashboard-card" style="margin-bottom: 12px;">' +
              '<div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">' +
                '<div>' +
                  '<div style="font-weight: 700; font-size: 15px; color: #fff;">SFX Composer Pro</div>' +
                  '<div style="font-size: 11.5px; color: var(--sfx-text-muted);">License ID: <code style="color:var(--sfx-accent); font-size:11px;">' + escapeHtml(lic.license_id || lic.id) + '</code></div>' +
                '</div>' +
                statusBadge +
              '</div>' +
              keyBoxHtml +
              '<!-- License Metadata Grid -->' +
              '<div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px; margin: 10px 0; background: rgba(0,0,0,0.25); border: 1px solid var(--sfx-border); border-radius: 6px; padding: 10px 12px; font-size: 11.5px;">' +
                '<div><span style="color: var(--sfx-text-muted); font-size: 10.5px; display: block;">Purchase Date</span><strong>' + escapeHtml(purchaseDateStr) + '</strong></div>' +
                '<div><span style="color: var(--sfx-text-muted); font-size: 10.5px; display: block;">Payment Status</span>' + paymentStatusStr + '</div>' +
                '<div><span style="color: var(--sfx-text-muted); font-size: 10.5px; display: block;">Activation Status</span>' + workstationStatus + '</div>' +
                '<div><span style="color: var(--sfx-text-muted); font-size: 10.5px; display: block;">Product Name</span><span style="font-size: 11.5px; color: #fff; font-weight: 600;">SFX Composer Pro</span></div>' +
                '<div><span style="color: var(--sfx-text-muted); font-size: 10.5px; display: block;">Product ID</span><code style="font-size: 10.5px; color: var(--sfx-accent);">' + escapeHtml(lic.product_id || 'sfx-composer-pro') + '</code></div>' +
                (lic.provider_payment_id ? '<div><span style="color: var(--sfx-text-muted); font-size: 10.5px; display: block;">Payment ID</span><code style="font-size: 10.5px; color: var(--sfx-accent);">' + escapeHtml(lic.provider_payment_id) + '</code></div>' : '') +
              '</div>' +
            '</div>';
          }).join('');

          // Reveal/Hide Key listener
          licensesContainer.querySelectorAll('.btn-toggle-portal-key').forEach(function (btn) {
            btn.addEventListener('click', function () {
              var parent = this.closest('.sfx-dashboard-card');
              var valEl = parent.querySelector('.portal-lic-key-val');
              if (!valEl) return;
              var rawKey = valEl.getAttribute('data-raw');
              if (this.textContent.trim() === 'Hide') {
                valEl.textContent = '••••-••••-••••-••••';
                this.textContent = 'Show';
              } else {
                valEl.textContent = rawKey;
                this.textContent = 'Hide';
              }
            });
          });

          // Copy key listener
          licensesContainer.querySelectorAll('.btn-copy-portal-key').forEach(function (btn) {
            btn.addEventListener('click', function () {
              var key = this.getAttribute('data-key');
              if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(key).catch(function () {});
              } else {
                var ta = document.createElement('textarea');
                ta.value = key;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                try { document.execCommand('copy'); } catch (e) {}
                document.body.removeChild(ta);
              }
              var originalText = this.textContent;
              this.textContent = 'Copied!';
              this.style.color = 'var(--sfx-positive)';
              var that = this;
              setTimeout(function () {
                that.textContent = originalText;
                that.style.color = '#fff';
              }, 2000);
            });
          });

          // Reissue key listener
          licensesContainer.querySelectorAll('.btn-customer-reissue-key').forEach(function (btn) {
            btn.addEventListener('click', async function () {
              var licId = this.getAttribute('data-id');
              if (confirm('Reissue a new license key for your account? Your previous key will be replaced.')) {
                var origText = this.textContent;
                this.textContent = 'Reissuing…';
                this.disabled = true;
                try {
                  var res = await window.SFX_PAYMENT_SERVICE.reissueLicenseKeyCustomer(authToken || portal, licId);
                  alert(res.message || 'License key successfully reissued!');
                  await loadVerifiedPortalData(portal, emailHint);
                } catch (err) {
                  alert('Error reissuing license key: ' + err.message);
                  this.textContent = origText;
                  this.disabled = false;
                }
              }
            });
          });
        }
      }

      // ── 3. Render Downloads (Plugin and/or 6GB Library) ──
      // Requirement: If customer purchased only plugin, do not show 6GB library download.
      // If customer purchased only library, do not show plugin license.
      if (downloadsContainer) {
        if (!isPaid) {
          downloadsContainer.innerHTML = '';
        } else {
          var tokenQuery = authToken ? ('&token=' + encodeURIComponent(authToken)) : '';
          var functionsDlBase = 'https://wyjazmiihwjlrkggeeez.supabase.co/functions/v1/download';
          var isLocalHost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
          var fallbackDlBase = isLocalHost ? '/api/download' : functionsDlBase;
          var zxpUrl = safeUrl((portal.downloads && portal.downloads.zxp_url)
            ? portal.downloads.zxp_url
            : (fallbackDlBase + '?type=zxp' + tokenQuery), true);
          var sfxLibUrl = safeUrl((portal.downloads && portal.downloads.sfx_library_url)
            ? portal.downloads.sfx_library_url
            : (fallbackDlBase + '?type=sfx-library' + tokenQuery), true);

          var rel = portal.release || {};
          var relVer = rel.latest_version ? ('v' + escapeHtml(rel.latest_version)) : (portal.downloads && portal.downloads.version ? escapeHtml(portal.downloads.version) : 'Latest');
          var relDate = rel.release_date ? escapeHtml(rel.release_date) : 'Current';
          var relShaText = rel.sha256 ? escapeHtml(rel.sha256) : 'Verified on release manifest';
          var relNotesHtml = '';
          if (Array.isArray(rel.changelog) && rel.changelog.length > 0) {
            relNotesHtml = '<ul class="sfx-dl-notes">' +
              rel.changelog.slice(0, 3).map(function (item) { return '<li>' + escapeHtml(String(item)) + '</li>'; }).join('') +
              '</ul>';
          }

          var dlIconSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';

          var downloadCardsHtml = '<div class="sfx-dl-center">';
          downloadCardsHtml +=
            '<div class="sfx-dl-center__header">' +
              '<div class="sfx-dl-center__title">Customer Download Center</div>' +
              '<span class="sfx-dl-badge sfx-dl-badge--green">Entitlement Verified</span>' +
            '</div>' +
            '<div class="sfx-dl-grid">';

          if (hasPlugin) {
            downloadCardsHtml +=
              '<div class="sfx-dl-card">' +
                '<div class="sfx-dl-card__head">' +
                  '<div>' +
                    '<h5 class="sfx-dl-card__name">SFX Composer Pro</h5>' +
                    '<div class="sfx-dl-card__sub">Premiere Pro &amp; After Effects Extension (.zxp)</div>' +
                  '</div>' +
                  '<span class="sfx-dl-badge sfx-dl-badge--blue">' + relVer + '</span>' +
                '</div>' +
                '<div class="sfx-dl-meta">' +
                  '<div class="sfx-dl-meta__item"><span class="sfx-dl-meta__label">Version</span><span class="sfx-dl-meta__value">' + relVer + '</span></div>' +
                  '<div class="sfx-dl-meta__item"><span class="sfx-dl-meta__label">Release Date</span><span class="sfx-dl-meta__value">' + relDate + '</span></div>' +
                  '<div class="sfx-dl-meta__item"><span class="sfx-dl-meta__label">Supported OS</span><span class="sfx-dl-meta__value">Win 10/11 &amp; macOS 11+</span></div>' +
                  '<div class="sfx-dl-meta__item"><span class="sfx-dl-meta__label">Update Status</span><span class="sfx-dl-meta__value sfx-dl-meta__value--green">Latest Release</span></div>' +
                '</div>' +
                relNotesHtml +
                '<div class="sfx-dl-sha">' +
                  '<span class="sfx-dl-sha__code">SHA-256: ' + relShaText + '</span>' +
                  (rel.sha256 ? '<button type="button" class="sfx-dl-sha__copy" id="cdm-copy-sha-btn">Copy</button>' : '') +
                '</div>' +
                '<div class="sfx-dl-card__actions">' +
                  '<button type="button" id="cdm-zxp-download-btn" data-dl-url="' + zxpUrl + '" class="sfx-dl-btn sfx-dl-btn--blue">' +
                    dlIconSvg +
                    '<span class="sfx-dl-btn__label">Download Latest Version (' + relVer + ')</span>' +
                  '</button>' +
                  '<div id="cdm-zxp-status" class="sfx-dl-status">' +
                    '<div class="sfx-dl-status__row"><span id="cdm-zxp-status-text"></span><button type="button" id="cdm-zxp-retry-btn" class="sfx-dl-retry-btn" style="display:none;">Retry</button></div>' +
                    '<div id="cdm-zxp-progress" class="sfx-dl-progress"><div class="sfx-dl-progress__bar"></div></div>' +
                  '</div>' +
                '</div>' +
              '</div>';
          }

          if (hasLibrary) {
            downloadCardsHtml +=
              '<div class="sfx-dl-card sfx-dl-card--library">' +
                '<div class="sfx-dl-card__head">' +
                  '<div>' +
                    '<h5 class="sfx-dl-card__name">6GB Master SFX Library</h5>' +
                    '<div class="sfx-dl-card__sub">24-bit / 48kHz Broadcast WAV Archive</div>' +
                  '</div>' +
                  '<span class="sfx-dl-badge sfx-dl-badge--green">Unlocked</span>' +
                '</div>' +
                '<div class="sfx-dl-meta">' +
                  '<div class="sfx-dl-meta__item"><span class="sfx-dl-meta__label">Sound Effects</span><span class="sfx-dl-meta__value">4,500+ Files</span></div>' +
                  '<div class="sfx-dl-meta__item"><span class="sfx-dl-meta__label">Categories</span><span class="sfx-dl-meta__value">18 Categories</span></div>' +
                  '<div class="sfx-dl-meta__item"><span class="sfx-dl-meta__label">Archive Size</span><span class="sfx-dl-meta__value">~6.0 GB ZIP</span></div>' +
                  '<div class="sfx-dl-meta__item"><span class="sfx-dl-meta__label">Access Status</span><span class="sfx-dl-meta__value sfx-dl-meta__value--green">Authorized</span></div>' +
                '</div>' +
                '<div class="sfx-dl-card__actions">' +
                  '<button type="button" id="cdm-sfx-library-btn" data-dl-url="' + sfxLibUrl + '" class="sfx-dl-btn sfx-dl-btn--green">' +
                    dlIconSvg +
                    '<span class="sfx-dl-btn__label">Download 6GB Master SFX Library</span>' +
                  '</button>' +
                  '<div id="cdm-lib-status" class="sfx-dl-status">' +
                    '<div class="sfx-dl-status__row"><span id="cdm-lib-status-text"></span><button type="button" id="cdm-lib-retry-btn" class="sfx-dl-retry-btn" style="display:none;">Retry</button></div>' +
                    '<div id="cdm-lib-progress" class="sfx-dl-progress"><div class="sfx-dl-progress__bar sfx-dl-progress__bar--green"></div></div>' +
                  '</div>' +
                '</div>' +
              '</div>';
          }

          downloadCardsHtml += '</div></div>';
          downloadsContainer.innerHTML = downloadCardsHtml;

          var copyShaBtn = document.getElementById('cdm-copy-sha-btn');
          if (copyShaBtn && rel.sha256) {
            copyShaBtn.addEventListener('click', function () {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(rel.sha256).then(function () {
                  copyShaBtn.textContent = 'Copied';
                  setTimeout(function () { copyShaBtn.textContent = 'Copy'; }, 1600);
                });
              }
            });
          }

          function bindManagedDownload(btnId, statusId, textId, retryId, progressId, isLibrary) {
            var btn = document.getElementById(btnId);
            var statusBox = document.getElementById(statusId);
            var statusText = document.getElementById(textId);
            var retryBtn = document.getElementById(retryId);
            var progressEl = document.getElementById(progressId);
            if (!btn || !statusBox || !statusText) return;

            var labelEl = btn.querySelector('.sfx-dl-btn__label');
            var defaultLabel = labelEl ? labelEl.textContent : 'Download';

            function triggerBrowserDownload(href, fileName) {
              var a = document.createElement('a');
              a.href = href;
              if (fileName) a.download = fileName;
              a.rel = 'noopener noreferrer';
              a.style.display = 'none';
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
            }

            function formatFriendlyDownloadError(status, code, msg) {
              if (status === 429 || (code && code.indexOf('QUOTA') !== -1) || (msg && /quota/i.test(msg))) {
                return 'Storage quota exceeded. Please wait a few minutes and click Retry.';
              }
              if (status === 401 || status === 403 || code === 'UNAUTHENTICATED' || code === 'FORBIDDEN') {
                return msg || 'Access denied. Please re-verify your license and retry.';
              }
              if (status === 404 || status === 502 || status === 503 || status === 504 || (code && code.indexOf('DRIVE_') === 0)) {
                return msg || 'Download unavailable right now. Please click Retry.';
              }
              if (!msg || /failed to fetch/i.test(msg)) {
                return 'Download unavailable — unable to reach download server. Please click Retry.';
              }
              return msg;
            }

            async function startDownload() {
              if (btn.getAttribute('data-busy') === 'true') return;
              var rawUrl = btn.getAttribute('data-dl-url');
              if (!rawUrl || rawUrl === '#') return;

              btn.setAttribute('data-busy', 'true');
              btn.disabled = true;
              if (labelEl) labelEl.textContent = 'Preparing download…';
              statusBox.className = 'sfx-dl-status is-visible';
              statusText.textContent = 'Preparing download…';
              if (retryBtn) retryBtn.style.display = 'none';
              if (progressEl) progressEl.classList.add('is-active');

              try {
                var isEdgeUrl = rawUrl.indexOf('/functions/v1/download') !== -1;
                var preRes;
                var preData = {};

                if (isEdgeUrl) {
                  var edgeBase = rawUrl.split('?')[0];
                  var cfg = window.SFX_PAYMENT_SERVICE && window.SFX_PAYMENT_SERVICE.getConfig ? window.SFX_PAYMENT_SERVICE.getConfig() : {};
                  try {
                    preRes = await fetch(edgeBase, {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        'Accept': 'application/json',
                        ...(cfg.SUPABASE_ANON_KEY ? { 'apikey': cfg.SUPABASE_ANON_KEY } : {})
                      },
                      body: JSON.stringify({
                        type: isLibrary ? 'sfx-library' : 'zxp',
                        token: authToken || ''
                      })
                    });
                    preData = await preRes.json().catch(function () { return {}; });
                  } catch (_edgeNetErr) {
                    // Fallback to browser-native download navigation if cross-origin preflight is blocked by a legacy redirect
                    statusText.textContent = 'Download starting…';
                    triggerBrowserDownload(rawUrl, '');
                    statusBox.className = 'sfx-dl-status is-visible sfx-dl-status--success';
                    statusText.textContent = 'Download started — check your browser downloads.';
                    if (progressEl) progressEl.classList.remove('is-active');
                    if (labelEl) labelEl.textContent = 'Download Started';
                    setTimeout(function () {
                      btn.removeAttribute('data-busy');
                      btn.disabled = false;
                      if (labelEl) labelEl.textContent = defaultLabel;
                    }, 3500);
                    return;
                  }
                } else {
                  var preflightUrl = rawUrl + (rawUrl.indexOf('?') !== -1 ? '&' : '?') + 'format=json';
                  preRes = await fetch(preflightUrl, { headers: { 'Accept': 'application/json' } });
                  preData = await preRes.json().catch(function () { return {}; });
                }

                if (!preRes.ok || (preData && preData.ok === false)) {
                  var errMsg = formatFriendlyDownloadError(preRes.status, preData.code, preData.message);
                  throw new Error(errMsg);
                }

                statusText.textContent = 'Download starting…';
                var targetDownloadUrl = (isEdgeUrl && preData.download_url) ? preData.download_url : rawUrl;
                var sizeNote = preData.content_length
                  ? (' (' + (preData.content_length / (1024 * 1024 * 1024) >= 1
                    ? (preData.content_length / (1024 * 1024 * 1024)).toFixed(2) + ' GB'
                    : (preData.content_length / (1024 * 1024)).toFixed(1) + ' MB') + ')')
                  : '';

                triggerBrowserDownload(targetDownloadUrl, '');

                statusBox.className = 'sfx-dl-status is-visible sfx-dl-status--success';
                statusText.textContent = 'Download started' + sizeNote + ' — check your browser downloads.';
                if (progressEl) progressEl.classList.remove('is-active');

                if (labelEl) labelEl.textContent = 'Download Started';
                setTimeout(function () {
                  btn.removeAttribute('data-busy');
                  btn.disabled = false;
                  if (labelEl) labelEl.textContent = defaultLabel;
                }, 3500);
              } catch (dlErr) {
                btn.removeAttribute('data-busy');
                btn.disabled = false;
                if (labelEl) labelEl.textContent = defaultLabel;
                if (progressEl) progressEl.classList.remove('is-active');
                statusBox.className = 'sfx-dl-status is-visible sfx-dl-status--error';
                statusText.textContent = formatFriendlyDownloadError(0, '', dlErr && dlErr.message);
                if (retryBtn) retryBtn.style.display = 'inline-block';
              }
            }

            btn.addEventListener('click', startDownload);
            if (retryBtn) retryBtn.addEventListener('click', startDownload);
          }

          bindManagedDownload('cdm-zxp-download-btn', 'cdm-zxp-status', 'cdm-zxp-status-text', 'cdm-zxp-retry-btn', 'cdm-zxp-progress', false);
          bindManagedDownload('cdm-sfx-library-btn', 'cdm-lib-status', 'cdm-lib-status-text', 'cdm-lib-retry-btn', 'cdm-lib-progress', true);
        }
      }

      // ── 4. Setup Guide Visibility ──
      if (setupGuide) {
        setupGuide.style.display = hasPlugin ? 'block' : 'none';
      }

      // ── 5. Render Orders History ──
      if (ordersTbody) {
        var orders = portal.orders || [];
        if (!orders.length) {
          ordersTbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color: var(--sfx-text-muted); padding: 14px;">No purchase orders found.</td></tr>';
        } else {
          ordersTbody.innerHTML = orders.map(function (ord) {
            var date = new Date(ord.created_at).toLocaleDateString();
            var ordStatus = (ord.payment_status || '').toLowerCase();
            var badge = (ordStatus === 'completed' || ordStatus === 'paid')
              ? '<span class="sfx-badge-status active">Paid</span>'
              : (ordStatus === 'failed' ? '<span class="sfx-badge-status revoked">Failed</span>' : '<span class="sfx-badge-status pending">Pending</span>');

            return '<tr>' +
              '<td><code style="font-size:11px;">' + escapeHtml(ord.provider_order_id || '—') + '</code></td>' +
              '<td><code style="font-size:11px;">' + escapeHtml(ord.provider_payment_id || '—') + '</code></td>' +
              '<td>₹' + escapeHtml(ord.amount) + '</td>' +
              '<td>' + badge + '</td>' +
              '<td>' + escapeHtml(date) + '</td>' +
            '</tr>';
          }).join('');
        }
      }

      showDashboardView();
    }

    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal && modal.classList.contains('is-open')) {
        closeDashboard();
      }
    });
  }

  // ── 5. FAQ INTERACTIVE ACCORDION ──
  function setupFaqAccordion() {
    var faqItems = document.querySelectorAll('.faq-item');
    if (!faqItems.length) return;

    faqItems.forEach(function (item, index) {
      var questionBtn = item.querySelector('.faq-question');
      if (!questionBtn) return;

      // Click: Toggle question and close siblings
      questionBtn.addEventListener('click', function () {
        var isOpen = item.classList.contains('is-open');

        // Close other items (support opening one FAQ at a time)
        faqItems.forEach(function (other) {
          if (other !== item) {
            other.classList.remove('is-open');
            var otherBtn = other.querySelector('.faq-question');
            if (otherBtn) otherBtn.setAttribute('aria-expanded', 'false');
          }
        });

        // Toggle clicked item
        if (isOpen) {
          item.classList.remove('is-open');
          questionBtn.setAttribute('aria-expanded', 'false');
        } else {
          item.classList.add('is-open');
          questionBtn.setAttribute('aria-expanded', 'true');
        }
      });

      // Keyboard Accessibility: ArrowUp and ArrowDown navigate between questions
      questionBtn.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          var nextIndex = (index + 1) % faqItems.length;
          var nextBtn = faqItems[nextIndex].querySelector('.faq-question');
          if (nextBtn) nextBtn.focus();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          var prevIndex = (index - 1 + faqItems.length) % faqItems.length;
          var prevBtn = faqItems[prevIndex].querySelector('.faq-question');
          if (prevBtn) prevBtn.focus();
        }
      });
    });
  }

  // ── 6. SMOOTH SCROLL CTA BUTTONS ──
  function setupSmoothScrollButtons() {
    var scrollTriggers = document.querySelectorAll('[data-scroll-to]');
    scrollTriggers.forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        var targetId = this.getAttribute('data-scroll-to');
        var targetEl = document.getElementById(targetId);
        if (targetEl) {
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });
  }

  // ── 7. SFX LIBRARY 20-FOLDER EXPLORER ──
  function setupFolderExplorer() {
    var searchInput = document.getElementById('folder-search-input');
    var countBadge = document.getElementById('folder-count-badge');
    var filterBtns = document.querySelectorAll('.sfx-folder-filter-btn');
    var folderCards = document.querySelectorAll('.sfx-folder-card');

    if (!folderCards.length) return;

    var currentCategory = 'all';
    var currentQuery = '';

    function filterFolders() {
      var visibleCount = 0;
      var q = currentQuery.trim().toLowerCase();

      folderCards.forEach(function (card) {
        var cat = card.getAttribute('data-category') || '';
        var name = (card.getAttribute('data-name') || '').toLowerCase();
        var text = card.textContent.toLowerCase();

        var matchesCategory = (currentCategory === 'all' || cat === currentCategory);
        var matchesQuery = (!q || name.indexOf(q) !== -1 || text.indexOf(q) !== -1);

        if (matchesCategory && matchesQuery) {
          card.style.display = 'block';
          visibleCount++;
        } else {
          card.style.display = 'none';
        }
      });

      if (countBadge) {
        countBadge.textContent = 'Showing ' + visibleCount + ' of 20 categories';
      }
    }

    if (searchInput) {
      searchInput.addEventListener('input', function () {
        currentQuery = this.value;
        filterFolders();
      });
    }

    filterBtns.forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        filterBtns.forEach(function (b) { b.classList.remove('is-active'); });
        this.classList.add('is-active');
        currentCategory = this.getAttribute('data-filter') || 'all';
        filterFolders();
      });
    });

    // Expand/Collapse folder card on click (card or header)
    folderCards.forEach(function (card) {
      card.addEventListener('click', function (e) {
        if (e.target.closest('a, button, input')) return;
        card.classList.toggle('is-expanded');
      });
    });
  }

  // ── 10. RAZORPAY COMPLIANCE & LEGAL POLICY MODALS ──
  (function initComplianceModals() {
    function openModal(modalId) {
      var modal = document.getElementById(modalId);
      if (modal) {
        modal.classList.add('is-open');
        document.body.classList.add('sfx-modal-open');
      }
    }

    function closeModal(modal) {
      if (modal) {
        modal.classList.remove('is-open');
        if (!document.querySelector('.sfx-modal.is-open')) {
          document.body.classList.remove('sfx-modal-open');
        }
      }
    }

    // Trigger buttons and links
    var triggers = document.querySelectorAll('[data-open-modal], a[href="#terms"], a[href="#privacy"], a[href="#refund"], a[href="#install-guide"]');
    triggers.forEach(function (trig) {
      trig.addEventListener('click', function (e) {
        var modalId = trig.getAttribute('data-open-modal');
        if (!modalId) {
          var href = trig.getAttribute('href');
          if (href === '#terms') modalId = 'terms-modal';
          else if (href === '#privacy') modalId = 'privacy-modal';
          else if (href === '#refund') modalId = 'refund-modal';
          else if (href === '#install-guide') modalId = 'install-guide-modal';
        }
        if (modalId && document.getElementById(modalId)) {
          e.preventDefault();
          openModal(modalId);
        }
      });
    });

    // Close buttons & backdrops for compliance modals
    ['terms-modal', 'privacy-modal', 'refund-modal', 'install-guide-modal'].forEach(function (id) {
      var m = document.getElementById(id);
      if (m) {
        var closeBtn = m.querySelector('.sfx-modal-close');
        var backdrop = m.querySelector('.sfx-modal-backdrop');
        if (closeBtn) closeBtn.addEventListener('click', function () { closeModal(m); });
        if (backdrop) backdrop.addEventListener('click', function () { closeModal(m); });
      }
    });

    // Global escape key handler
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        ['terms-modal', 'privacy-modal', 'refund-modal', 'install-guide-modal'].forEach(function (id) {
          var m = document.getElementById(id);
          if (m && m.classList.contains('is-open')) {
            closeModal(m);
          }
        });
      }
    });
  })();
})();
