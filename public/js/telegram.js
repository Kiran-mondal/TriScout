/* ============================================================================
   Telegram in-app / Mini App integration
   ----------------------------------------------------------------------------
   The site is opened two different ways inside Telegram:

   1. Mini App  — the page runs in an iframe on web.telegram.org (or the native
      client). Telegram controls the chrome, blocks plain navigations out of the
      frame, and exposes window.Telegram.WebApp.
   2. In-app browser — a link tapped in a chat opens in the client's own browser
      view. window.Telegram.WebApp usually still exists, but the view is a
      separate session with its own storage.

   This file makes both behave: correct viewport height, safe-area padding, the
   Telegram header colour, no accidental swipe-to-close, and external links
   routed through openLink() instead of a navigation the frame will swallow.
   ============================================================================ */
(function () {
    'use strict';

    var tg = window.Telegram && window.Telegram.WebApp;
    var root = document.documentElement;
    var body = document.body;

    function isMiniApp() {
        return Boolean(tg && tg.initData !== undefined && tg.platform && tg.platform !== 'unknown');
    }

    function applyViewportHeight() {
        if (!tg) return;
        // Telegram reports the usable height; fall back to the CSS value.
        var h = (tg.viewportStableHeight || tg.viewportHeight || 0);
        if (h > 0) root.style.setProperty('--tg-viewport-height', h + 'px');
        if (tg.viewportStableHeight > 0) root.style.setProperty('--tg-viewport-stable-height', tg.viewportStableHeight + 'px');
    }

    function init() {
        if (!tg) return;

        // ready() before expand(): expand() before the app is ready is ignored on iOS.
        try { tg.ready(); } catch (e) {}
        try { tg.expand(); } catch (e) {}

        // Match the Telegram chrome to the blueprint background.
        try {
            if (tg.setHeaderColor) tg.setHeaderColor('#0d2850');
            if (tg.setBackgroundColor) tg.setBackgroundColor('#154078');
        } catch (e) {}

        // iOS: stop the page closing when the user swipes down inside it.
        try { if (tg.disableVerticalSwipes) tg.disableVerticalSwipes(); } catch (e) {}

        applyViewportHeight();
        if (body) body.classList.add('telegram-app');
        if (isMiniApp() && body) body.classList.add('telegram-mini-app');

        if (tg.onEvent) {
            tg.onEvent('viewportChanged', applyViewportHeight);
        }

        // Back button: return to the sign-in page from the dashboard.
        try {
            if (tg.BackButton && /^\/dashboard/.test(window.location.pathname)) {
                tg.BackButton.show();
                tg.BackButton.onClick(function () { window.location.href = '/login'; });
            }
        } catch (e) {}
    }

    // Telegram ignores a plain navigation out of the Mini App frame, so external
    // links go through openLink(). Internal links are left alone.
    function isExternal(url) {
        try {
            var u = new URL(url, window.location.href);
            return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin !== window.location.origin;
        } catch (e) {
            return false;
        }
    }

    document.addEventListener('click', function (e) {
        var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        if (!a) return;

        var href = a.getAttribute('href') || '';
        if (!href || href.charAt(0) === '#' || href.indexOf('javascript:') === 0) return;

        // Anything marked external, or any absolute link to another origin.
        var marked = a.hasAttribute('data-external');
        if (!marked && !isExternal(href)) return;

        if (tg && tg.openLink) {
            e.preventDefault();
            e.stopPropagation();
            try {
                tg.openLink(new URL(href, window.location.href).toString());
            } catch (err) {
                window.open(new URL(href, window.location.href).toString(), '_blank', 'noopener');
            }
        }
    }, true);

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.TriScoutTelegram = {
        isAvailable: function () { return Boolean(tg); },
        isMiniApp: isMiniApp,
        init: init
    };
})();
