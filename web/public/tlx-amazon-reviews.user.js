// ==UserScript==
// @name         TLX Amazon Review Fallback
// @namespace    https://github.com/spencersutton/tampermonkey
// @version      1.0.0
// @description  Browser-assisted Amazon review score fallback for TLX (active bridge on TLX + passive capture on Amazon product pages)
// @match        https://www.amazon.com/dp/*
// @match        https://www.amazon.com/*/dp/*
// @match        https://www.amazon.com/gp/product/*
// @match        http://127.0.0.1:8765/*
// @match        http://localhost:8765/*
// @match        http://localhost:5173/*
// @match        https://*.ts.net/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @connect      www.amazon.com
// @connect      *
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const ORIGIN_KEY = 'tlxOrigin';
  const ASIN_RE = /\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?#]|$)/i;

  function parseRatingText(text) {
    if (!text) {
      return null;
    }
    const m = /([1-5](?:\.\d+)?)\s+out of\s+5/i.exec(text);
    if (!m) {
      return null;
    }
    const n = Number(m[1]);
    return Number.isFinite(n) && n >= 1 && n <= 5 ? Math.round(n * 10) / 10 : null;
  }

  function parseCountText(text) {
    if (!text) {
      return null;
    }
    const m = /([\d,]+)\s*(?:global\s+)?(?:ratings?|reviews?)/i.exec(text) || /([\d,]+)/.exec(text);
    if (!m) {
      return null;
    }
    const n = Number.parseInt(m[1].replace(/,/g, ''), 10);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  function extractFromDoc(doc, url) {
    // Reject Amazon bot-check / CAPTCHA pages.
    if (
      doc.querySelector('form[action*="/errors/validateCaptcha"]') ||
      /Robot Check|Enter the characters you see below/i.test(doc.title || '')
    ) {
      return null;
    }

    const popover =
      doc.querySelector('#acrPopover') ||
      doc.querySelector('[data-hook="rating-out-of-text"]') ||
      doc.querySelector('#averageCustomerReviews .a-icon-alt');
    const rating =
      parseRatingText(popover?.getAttribute?.('title')) ?? parseRatingText(popover?.textContent);
    if (rating === null) {
      return null;
    }

    const countEl =
      doc.querySelector('#acrCustomerReviewText') ||
      doc.querySelector('[data-hook="total-review-count"]');
    const reviewCount = parseCountText(countEl?.textContent);

    const titleEl = doc.querySelector('#productTitle');
    const title = titleEl?.textContent?.trim() || null;

    const m = ASIN_RE.exec(url);
    const canonicalUrl = m ? `https://www.amazon.com/dp/${m[1].toUpperCase()}` : url;
    return { rating, reviewCount, title, url: canonicalUrl };
  }

  function fetchAmazonReview(url) {
    return new Promise(resolve => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        timeout: 15000,
        onload(res) {
          if (res.status < 200 || res.status >= 300 || !res.responseText) {
            resolve(null);
            return;
          }
          try {
            const doc = new DOMParser().parseFromString(res.responseText, 'text/html');
            resolve(extractFromDoc(doc, res.finalUrl || url));
          } catch {
            resolve(null);
          }
        },
        onerror() {
          resolve(null);
        },
        ontimeout() {
          resolve(null);
        },
      });
    });
  }

  function showToast(text, isError) {
    const el = document.createElement('div');
    el.textContent = text;
    Object.assign(el.style, {
      position: 'fixed',
      bottom: '16px',
      right: '16px',
      zIndex: '999999',
      padding: '8px 12px',
      borderRadius: '8px',
      fontSize: '13px',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      color: '#fff',
      background: isError ? '#b91c1c' : '#111827',
      boxShadow: '0 6px 20px rgba(0,0,0,0.3)',
    });
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  // 1) Passive capture on Amazon product pages opened from TLX (#tlx_b=...&tlx_m=...).
  if (location.hostname === 'www.amazon.com') {
    const hash = location.hash.replace(/^#/, '');
    if (!hash.includes('tlx_m=')) {
      return;
    }
    const params = new URLSearchParams(hash);
    const model = params.get('tlx_m');
    const brand = params.get('tlx_b') || null;
    if (!model) {
      return;
    }
    const tlxOrigin = GM_getValue(ORIGIN_KEY, '');
    if (!tlxOrigin) {
      return;
    }
    const parsed = extractFromDoc(document, location.href);
    if (!parsed) {
      return;
    }
    GM_xmlhttpRequest({
      method: 'PUT',
      url: `${tlxOrigin}/api/reviews`,
      headers: {
        'Content-Type': 'application/json',
        'X-TLX-Client': '1',
      },
      data: JSON.stringify({
        brand,
        model,
        rating: parsed.rating,
        reviewCount: parsed.reviewCount,
        url: parsed.url,
        matchedTitle: parsed.title,
      }),
      onload(res) {
        if (res.status >= 200 && res.status < 300) {
          const count =
            parsed.reviewCount != null ? ` (${parsed.reviewCount.toLocaleString('en-US')})` : '';
          showToast(`Saved ${parsed.rating.toFixed(1)}★${count} to TLX`, false);
        } else {
          showToast(`TLX save failed (${res.status})`, true);
        }
      },
      onerror() {
        showToast('Could not reach TLX server', true);
      },
    });
    return;
  }

  // 2) Active bridge on TLX app pages.
  GM_setValue(ORIGIN_KEY, location.origin);
  unsafeWindow.tlxAmazonBridge = {
    version: 1,
    fetchReview: fetchAmazonReview,
  };
  unsafeWindow.dispatchEvent(new CustomEvent('tlx-amazon-bridge-ready'));
})();
