// ==UserScript==
// @name         TLX Review Fallback (Home Depot & Amazon)
// @namespace    https://github.com/spencersutton/tampermonkey
// @version      1.2.0
// @description  Browser-assisted Home Depot & Amazon review score fallback for TLX (active bridge on TLX + passive capture on product pages)
// @match        https://www.amazon.com/dp/*
// @match        https://www.amazon.com/*/dp/*
// @match        https://www.amazon.com/gp/product/*
// @match        https://www.homedepot.com/p/*
// @match        http://127.0.0.1:8765/*
// @match        http://localhost:8765/*
// @match        http://localhost:5173/*
// @match        https://*.ts.net/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @connect      www.amazon.com
// @connect      www.homedepot.com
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

  function findJsonLdProduct(node) {
    if (!node || typeof node !== 'object') {
      return null;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = findJsonLdProduct(item);
        if (hit) {
          return hit;
        }
      }
      return null;
    }
    if (node.aggregateRating && typeof node.aggregateRating === 'object') {
      return node;
    }
    if (Array.isArray(node['@graph'])) {
      return findJsonLdProduct(node['@graph']);
    }
    return null;
  }

  function extractJsonLdRating(doc, url) {
    const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
    for (const script of scripts) {
      const text = script.textContent?.trim();
      if (!text) {
        continue;
      }
      try {
        const product = findJsonLdProduct(JSON.parse(text));
        if (!product?.aggregateRating) {
          continue;
        }
        const rawRating = Number(product.aggregateRating.ratingValue);
        if (!Number.isFinite(rawRating) || rawRating < 1 || rawRating > 5) {
          continue;
        }
        const rawCount = Number(
          product.aggregateRating.reviewCount ?? product.aggregateRating.ratingCount,
        );
        const reviewCount =
          Number.isFinite(rawCount) && rawCount >= 0 ? Math.round(rawCount) : null;
        const title =
          typeof product.name === 'string' && product.name.trim() ? product.name.trim() : null;
        return {
          rating: Math.round(rawRating * 10) / 10,
          reviewCount,
          title,
          url: url.split(/[?#]/)[0],
        };
      } catch {
        // Ignore malformed JSON-LD blocks.
      }
    }
    return null;
  }

  function extractHomeDepotFromDoc(doc, url, rawHtml) {
    if (/Access Denied/i.test(doc.title || '')) {
      return { error: 'Home Depot returned Access Denied (Akamai bot check)' };
    }
    const ld = extractJsonLdRating(doc, url);
    if (ld) {
      return ld;
    }
    // Fallback: embedded Apollo / hydration JSON in the HTML.
    if (rawHtml) {
      const rm = /"averageRating"\s*:\s*([1-5](?:\.\d+)?)/.exec(rawHtml);
      if (rm) {
        const rating = Math.round(Number(rm[1]) * 10) / 10;
        const cm = /"totalReviews"\s*:\s*(\d+)/.exec(rawHtml);
        const reviewCount = cm ? Number.parseInt(cm[1], 10) : null;
        const title = doc.querySelector('h1')?.textContent?.trim() || doc.title || null;
        return { rating, reviewCount, title, url: url.split(/[?#]/)[0] };
      }
    }
    // Fallback: live DOM rating aria-label when opened in a browser tab.
    const ratedEl = doc.querySelector('[aria-label*="out of 5"]');
    const rating = parseRatingText(ratedEl?.getAttribute?.('aria-label'));
    if (rating !== null) {
      const countEl =
        doc.querySelector('[data-testid="ratings-and-reviews"] span') ||
        doc.querySelector('[href*="#ratings-and-reviews"]');
      const reviewCount = parseCountText(countEl?.textContent);
      const title = doc.querySelector('h1')?.textContent?.trim() || doc.title || null;
      return { rating, reviewCount, title, url: url.split(/[?#]/)[0] };
    }
    return {
      error: `No rating found on Home Depot page (title: "${(doc.title || '').slice(0, 80)}")`,
    };
  }

  function extractAmazonFromDoc(doc, url) {
    // Reject Amazon bot-check / CAPTCHA pages.
    if (
      doc.querySelector('form[action*="/errors/validateCaptcha"]') ||
      /Robot Check|Enter the characters you see below/i.test(doc.title || '')
    ) {
      return { error: 'Amazon returned a CAPTCHA / robot check page' };
    }

    const popover =
      doc.querySelector('#acrPopover') ||
      doc.querySelector('[data-hook="rating-out-of-text"]') ||
      doc.querySelector('#averageCustomerReviews .a-icon-alt');
    const rating =
      parseRatingText(popover?.getAttribute?.('title')) ?? parseRatingText(popover?.textContent);
    if (rating === null) {
      const pageTitle = doc.querySelector('#productTitle')?.textContent?.trim() || doc.title || '';
      return {
        error: popover
          ? `Could not parse rating text (${popover.getAttribute?.('title') || popover.textContent?.trim()})`
          : `No rating element found on Amazon page (title: "${pageTitle.slice(0, 80)}")`,
      };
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

  function extractFromDoc(doc, url, rawHtml) {
    let host = '';
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      host = '';
    }
    if (host.endsWith('homedepot.com')) {
      return extractHomeDepotFromDoc(doc, url, rawHtml);
    }
    return extractAmazonFromDoc(doc, url);
  }

  function fetchRetailerReview(url) {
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
            const error = `HTTP ${res.status}${res.responseText ? '' : ' (empty body)'}`;
            console.warn('[TLX Reviews]', error, url);
            resolve({ error });
            return;
          }
          try {
            const doc = new DOMParser().parseFromString(res.responseText, 'text/html');
            const parsed = extractFromDoc(doc, res.finalUrl || url, res.responseText);
            if (parsed.error) {
              console.warn('[TLX Reviews]', parsed.error, res.finalUrl || url);
            }
            resolve(parsed);
          } catch (e) {
            const error = `HTML parse error: ${String(e)}`;
            console.warn('[TLX Reviews]', error, url);
            resolve({ error });
          }
        },
        onerror(err) {
          const error = `Network error fetching page (${err?.error || 'unknown'})`;
          console.warn('[TLX Reviews]', error, url);
          resolve({ error });
        },
        ontimeout() {
          const error = 'Timed out fetching product page (15s)';
          console.warn('[TLX Reviews]', error, url);
          resolve({ error });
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

  // 1) Passive capture on Amazon & Home Depot product pages opened from TLX (#tlx_b=...&tlx_m=...).
  if (location.hostname === 'www.amazon.com' || location.hostname === 'www.homedepot.com') {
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
      console.warn(
        '[TLX Reviews] No TLX origin saved yet; open TLX once with the userscript active',
      );
      return;
    }
    const parsed = extractFromDoc(document, location.href, document.documentElement.innerHTML);
    if (parsed.error) {
      console.warn('[TLX Reviews] Passive capture skipped:', parsed.error, location.href);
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
          console.warn('[TLX Reviews] PUT /api/reviews failed:', res.status, res.responseText);
          showToast(`TLX save failed (${res.status})`, true);
        }
      },
      onerror(err) {
        console.warn('[TLX Reviews] Could not reach TLX server:', tlxOrigin, err);
        showToast('Could not reach TLX server', true);
      },
    });
    return;
  }

  // 2) Active bridge on TLX app pages.
  GM_setValue(ORIGIN_KEY, location.origin);
  unsafeWindow.tlxAmazonBridge = {
    version: 2,
    fetchReview: fetchRetailerReview,
  };
  unsafeWindow.dispatchEvent(new CustomEvent('tlx-amazon-bridge-ready'));
})();
