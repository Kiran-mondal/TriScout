/* Google Tag Manager bootstrap + deferred loader.
   External file so the CSP can forbid inline scripts. */
window.dataLayer = window.dataLayer || [];
window.gtag = function () { window.dataLayer.push(arguments); };
window.gtag('js', new Date());

window.addEventListener('load', function () {
    var loadGtm = function () {
        var s = document.createElement('script');
        s.async = true;
        s.src = 'https://www.googletagmanager.com/gtm.js?id=GTM-NGN9WK5Z';
        document.head.appendChild(s);
    };
    if ('requestIdleCallback' in window) requestIdleCallback(loadGtm, { timeout: 2500 });
    else setTimeout(loadGtm, 1200);
});
