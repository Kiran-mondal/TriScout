// Scroll reveals: any element that enters the viewport gets .in, which starts
// its masked lines. Nothing runs for people who asked for reduced motion.
(function () {
    'use strict';
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reduce && reduce.matches) return;

    // The first screen plays on load; everything below plays as it scrolls in.
    var heroMasks = document.querySelectorAll('.hero .mask, .k-mask');
    Array.prototype.forEach.call(heroMasks, function (el, i) {
        setTimeout(function () { el.classList.add('in'); }, 120 + i * 60);
    });

    var targets = document.querySelectorAll('section .mask, section .score, section .h2');
    if (!('IntersectionObserver' in window)) {
        Array.prototype.forEach.call(targets, function (el) { el.classList.add('in'); });
        return;
    }

    var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
            if (entry.isIntersecting) {
                entry.target.classList.add('in');
                var masks = entry.target.querySelectorAll('.mask');
                Array.prototype.forEach.call(masks, function (m) { m.classList.add('in'); });
                io.unobserve(entry.target);
            }
        });
    }, { rootMargin: '0px 0px -12% 0px', threshold: 0.15 });

    Array.prototype.forEach.call(targets, function (el) { io.observe(el); });
})();
