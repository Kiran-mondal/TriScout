/* ============================================================================
   TriScout UI action delegation
   Every interactive control carries a data-action attribute instead of an
   inline onclick/onsubmit handler, so the Content-Security-Policy can run
   without 'unsafe-inline'. One listener per event type handles them all.
   ============================================================================ */
(function () {
    'use strict';

    function call(name, args) {
        if (typeof window[name] === 'function') return window[name].apply(null, args || []);
        return undefined;
    }

    document.addEventListener('click', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
        if (!el) return;
        var action = el.getAttribute('data-action');

        switch (action) {
            case 'tab':
                e.preventDefault();
                call('switchTab', [e, el.getAttribute('data-tab')]);
                break;
            case 'toggle-sidebar':
                call('toggleMobileSidebar');
                break;
            case 'pick-avatar': {
                const input = document.getElementById('avatar-input');
                if (input) input.click();
                break;
            }
            case 'signout':
                call('signOutSession');
                break;
            case 'send-report':
                call('sendReportEmail');
                break;
            case 'delete-account':
                call('deleteUserAccount');
                break;
            case 'paste-target':
                call('pasteTargetClipboard');
                break;
            case 'run-scan':
                call('executeTargetAssessment');
                break;
            case 'clear-history':
                call('clearScanHistory');
                break;
            case 'clear-terminal':
                call('clearTerminalBuffer');
                break;
            case 'export':
                call('exportScanReport', [el.getAttribute('data-format')]);
                break;
            case 'filter-ledger':
                call('filterLedgerByStatus', [el.getAttribute('data-status'), el]);
                break;
            case 'zoom':
                call('zoomTopology', [parseFloat(el.getAttribute('data-delta'))]);
                break;
            case 'toggle-branches':
                call('toggleAllTopologyBranches', [el.getAttribute('data-expand') === 'true']);
                break;
            case 'dismiss-parent':
                if (el.parentElement) el.parentElement.classList.add('hidden');
                break;
            case 'toggle-remedy': {
                var box = el.querySelector('.rem-box');
                if (box) box.classList.toggle('hidden');
                break;
            }
            default:
                break;
        }
    });

    document.addEventListener('submit', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[data-action="terminal-submit"]') : null;
        if (!el) return;
        call('handleTerminalCommand', [e]);
    });
})();
