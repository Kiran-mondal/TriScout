/* ============================================================================
   Finishes GitHub sign-in.
   The token arrives on the script tag's data-token attribute rather than in an
   inline <script>, because the Content-Security-Policy no longer allows inline
   scripts. Keeping it out of the URL means it never lands in history or a
   Referer header.
   ============================================================================ */
(function () {
    'use strict';

    var el = document.currentScript;
    var token = el && el.getAttribute('data-token');
    if (!token) {
        window.location.replace('/');
        return;
    }

    try {
        localStorage.setItem('token', token);
        sessionStorage.setItem('active_session', '1');
    } catch (e) {
        /* storage blocked (private mode): fall through to the sign-in page */
        window.location.replace('/');
        return;
    }

    window.location.replace('/dashboard');
})();
