let pendingLoginEmail = '';
let pendingVerifyEmail = '';
let pendingResetEmail = '';
let isPasswordFocused = false;
let isPeekingPassword = false;
let isAllInputsValid = false;
let dashboardPreloaded = false;
let emotionResetTimer = null;
let lastInteractionTime = Date.now();

// Preload /dashboard into browser cache once inputs are ready
// ---------------------------------------------------------------------------
// Mascot modes. The badge shows the state only — no "MOOD:" prefix, no debug
// readouts. Existing flows keep setting the badge directly; new states go
// through setMascotMode so the pose and the label stay in step.
// ---------------------------------------------------------------------------
const MASCOT_MODES = {
    walk:    { label: 'CURIOUS WALK',   colour: 'text-[#7ce0ff] font-bold',        pose: null },
    sleep:   { label: 'SLEEPING',       colour: 'text-[#bae0ff]/70 font-bold',     pose: 'mascot-sleep' },
    think:   { label: 'THINKING',       colour: 'text-[#7ce0ff] font-bold',        pose: 'mascot-think' },
    scan:    { label: 'SCANNING',       colour: 'text-[#39ff88] font-bold',        pose: 'mascot-scan' },
    granted: { label: 'ACCESS GRANTED', colour: 'text-[#39ff88] font-bold',        pose: 'mascot-success' }
};
const MASCOT_POSES = ['mascot-hop', 'mascot-alarmed', 'mascot-giggle', 'mascot-naughty',
                      'mascot-think', 'mascot-sleep', 'mascot-scan', 'mascot-success'];

function setMascotMode(mode) {
    const cfg = MASCOT_MODES[mode];
    if (!cfg) return;
    const badge = document.getElementById('mascot-state-badge');
    const bodyRoot = document.getElementById('mascot-body-root');
    if (badge) {
        badge.innerText = cfg.label;
        badge.className = cfg.colour;
    }
    if (bodyRoot) {
        MASCOT_POSES.forEach((c) => bodyRoot.classList.remove(c));
        if (cfg.pose) {
            void bodyRoot.offsetWidth;   // restart the animation
            bodyRoot.classList.add(cfg.pose);
        }
    }
}

// Falls asleep after a stretch of inactivity, wakes on the first sign of life.
let mascotIdleTimer = null;
function armMascotIdle() {
    clearTimeout(mascotIdleTimer);
    if (isPasswordFocused) return;
    mascotIdleTimer = setTimeout(function () {
        if (!document.hidden && !isPasswordFocused) setMascotMode('sleep');
    }, 22000);
}

function preloadDashboardCache() {
    if (dashboardPreloaded) return;
    dashboardPreloaded = true;
    try {
        if (!document.querySelector('link[rel="prefetch"][href="/dashboard"]')) {
            const link = document.createElement('link');
            link.rel = 'prefetch';
            link.href = '/dashboard';
            document.head.appendChild(link);
        }
        fetch('/dashboard', { cache: 'force-cache', credentials: 'same-origin' }).catch(() => {});
    } catch (e) {}
}

function getActiveForm() {
    const formIds = ['login-form', 'login-otp-form', 'register-form', 'register-otp-form', 'forgot-form', 'reset-form'];
    for (const id of formIds) {
        const el = document.getElementById(id);
        if (el && !el.classList.contains('hidden')) return el;
    }
    return null;
}

function checkAllActiveInputsValid() {
    const activeForm = getActiveForm();
    if (!activeForm) return;

    const requiredInputs = Array.from(activeForm.querySelectorAll('input[required]')).filter(inp => {
        const hiddenParent = inp.closest('.hidden');
        return !hiddenParent && inp.offsetParent !== null;
    });

    const allValid = requiredInputs.length > 0 && requiredInputs.every(inp => {
        if (!inp.value || inp.value.trim().length === 0) return false;
        if (inp.hasAttribute('minlength') && inp.value.trim().length < Number(inp.getAttribute('minlength'))) return false;
        if (inp.hasAttribute('pattern')) {
            const rx = new RegExp('^' + inp.getAttribute('pattern') + '$');
            if (!rx.test(inp.value.trim())) return false;
        }
        if (inp.type === 'email' && !inp.checkValidity()) return false;
        return true;
    });

    isAllInputsValid = allValid;

    if (allValid) {
        preloadDashboardCache();
        if (!isPasswordFocused) {
            applyStandingWelcomePose();
        }
    } else {
        // Wake the mascot on any activity, and let it doze off again when idle.
    ['keydown', 'pointerdown', 'focusin'].forEach(function (ev) {
        document.addEventListener(ev, function () {
            const bodyRoot = document.getElementById('mascot-body-root');
            if (bodyRoot && bodyRoot.classList.contains('mascot-sleep')) {
                setMascotMode('walk');
            }
            armMascotIdle();
        }, true);
    });
    armMascotIdle();

    const svgEl = document.getElementById('mascot-svg');
        if (svgEl) svgEl.classList.remove('welcome-standing');
        updateMascotPrivacyState();
    }
}

// Standing Welcome Pose (Not walking: head down & waving hand to invite in)
function applyStandingWelcomePose() {
    const svgEl = document.getElementById('mascot-svg');
    const bodyRoot = document.getElementById('mascot-body-root');
    const pupilCore = document.getElementById('pupil-core');
    const stateBadge = document.getElementById('mascot-state-badge');
    if (!svgEl || !bodyRoot) return;

    svgEl.classList.remove('privacy-shield', 'privacy-peek', 'emotion-alarmed', 'emotion-happy');
    bodyRoot.classList.remove('mascot-giggle', 'mascot-alarmed');
    svgEl.classList.add('welcome-standing');

    if (pupilCore) pupilCore.setAttribute('fill', '#39ff88');
    if (stateBadge) {
        stateBadge.innerText = 'WELCOME WAVE';
        stateBadge.className = 'text-[#39ff88] font-bold';
    }
}

function triggerMascotEmotion(emotion, durationMs = 700) {
    const svgEl = document.getElementById('mascot-svg');
    const bodyRoot = document.getElementById('mascot-body-root');
    const pupilCore = document.getElementById('pupil-core');
    const stateBadge = document.getElementById('mascot-state-badge');
    if (!svgEl || !bodyRoot) return;

    clearTimeout(emotionResetTimer);
    svgEl.classList.remove('emotion-happy', 'emotion-alarmed');
    bodyRoot.classList.remove('mascot-hop', 'mascot-alarmed');

    if (emotion === 'happy') {
        svgEl.classList.add('emotion-happy');
        void bodyRoot.offsetWidth;
        bodyRoot.classList.add('mascot-hop');
        if (pupilCore) pupilCore.setAttribute('fill', '#39ff88');
        if (stateBadge) {
            stateBadge.innerText = 'EXCITED!';
            stateBadge.className = 'text-[#39ff88] font-bold';
        }
    } else if (emotion === 'alarmed') {
        svgEl.classList.add('emotion-alarmed');
        void bodyRoot.offsetWidth;
        bodyRoot.classList.add('mascot-alarmed');
        if (pupilCore) pupilCore.setAttribute('fill', '#ffb4ab');
        if (stateBadge) {
            stateBadge.innerText = 'STARTLED!';
            stateBadge.className = 'text-[#ffb4ab] font-bold';
        }
    }

    if (durationMs > 0) {
        emotionResetTimer = setTimeout(() => {
            svgEl.classList.remove('emotion-happy', 'emotion-alarmed');
            bodyRoot.classList.remove('mascot-hop', 'mascot-alarmed');
            if (pupilCore) pupilCore.setAttribute('fill', '#00d9ff');
            if (isAllInputsValid && !isPasswordFocused) {
                applyStandingWelcomePose();
            } else {
                updateMascotPrivacyState();
            }
        }, durationMs);
    }
}

function updateMascotPrivacyState() {
    const svgEl = document.getElementById('mascot-svg');
    const bodyRoot = document.getElementById('mascot-body-root');
    const stateBadge = document.getElementById('mascot-state-badge');
    if (!svgEl) return;

    if (isAllInputsValid && !isPasswordFocused) {
        applyStandingWelcomePose();
        return;
    }

    svgEl.classList.remove('privacy-shield', 'privacy-peek', 'welcome-standing');
    if (bodyRoot) bodyRoot.classList.remove('mascot-giggle');

    if (isPasswordFocused) {
        if (isPeekingPassword) {
            svgEl.classList.add('privacy-peek');
            if (bodyRoot) bodyRoot.classList.add('mascot-giggle');
            if (stateBadge) {
                stateBadge.innerText = 'PEEKING';
                stateBadge.className = 'text-[#39ff88] font-bold';
            }
        } else {
            svgEl.classList.add('privacy-shield');
            if (stateBadge) {
                stateBadge.innerText = 'EYES CLOSED';
                stateBadge.className = 'text-[#7ce0ff] font-bold';
            }
        }
    } else {
        if (stateBadge) {
            stateBadge.innerText = 'CURIOUS WALK';
            stateBadge.className = 'text-[#7ce0ff] font-bold';
        }
    }
}

function togglePasskeyPeek(inputId, btnEl) {
    const inp = document.getElementById(inputId);
    if (!inp) return;

    if (inp.type === 'password') {
        inp.type = 'text';
        isPeekingPassword = true;
        btnEl.innerHTML = `<svg class="w-4 h-4 fill-none stroke-[#39ff88]" stroke-width="2" viewBox="0 0 24 24"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;
    } else {
        inp.type = 'password';
        isPeekingPassword = false;
        btnEl.innerHTML = `<svg class="w-4 h-4 fill-none stroke-current" stroke-width="2" viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
    }

    isPasswordFocused = true;
    inp.focus();
    updateMascotPrivacyState();

    if (isPeekingPassword) {
        const r = inp.getBoundingClientRect();
        pointEyeAt(r.left + r.width * 0.5, r.top + r.height * 0.5, true, true);
    }
}
    function pointEyeAt(clientX, clientY, isClickPulse = false, allowDuringPeek = false) {
    const svgEl = document.getElementById('mascot-svg');
    const pupilGroup = document.getElementById('mascot-pupil-group');
    const irisRing = document.getElementById('pupil-iris-ring');
    const pupilCore = document.getElementById('pupil-core');
    const coordsEl = document.getElementById('bp-cursor-coords');

    if (!svgEl || !pupilGroup) return;
    if (isPasswordFocused && !isPeekingPassword && !allowDuringPeek) return;

    const rect = svgEl.getBoundingClientRect();
    const eyeScreenX = rect.left + rect.width * 0.46;
    const eyeScreenY = rect.top + rect.height * 0.26;

    const deltaX = clientX - eyeScreenX;
    const deltaY = clientY - eyeScreenY;
    const angleRad = Math.atan2(deltaY, deltaX);
    const angleDeg = Math.round((angleRad * 180) / Math.PI);

    const maxRadius = (isPeekingPassword || allowDuringPeek) ? 4.5 : 10.5;
    const distance = Math.min(maxRadius, Math.hypot(deltaX, deltaY) / 14);

    const tx = Math.cos(angleRad) * distance;
    const ty = Math.sin(angleRad) * distance;

    pupilGroup.style.transform = `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px)`;

    if (irisRing) {
        irisRing.style.transform = `rotate(${angleDeg + 90}deg)`;
    }

    if (isClickPulse && pupilCore) {
        pupilCore.setAttribute('fill', '#39ff88');
        pupilCore.setAttribute('r', '6.5');
        setTimeout(() => {
            pupilCore.setAttribute('fill', '#00d9ff');
            pupilCore.setAttribute('r', '5');
        }, 220);
    }
}

// ------------------------------------------------------------------
// NAUGHTY BOY IDLE: every so often the little guy giggles to himself
// like he is up to something. Paused while the operator is typing a
// passkey, and skipped entirely for reduced-motion users.
// ------------------------------------------------------------------
let naughtyTimer = null;
const reduceMotionQuery = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');

function playNaughtyBurst() {
    const bodyRoot = document.getElementById('mascot-body-root');
    const badge = document.getElementById('mascot-state-badge');
    if (!bodyRoot || !badge) return;
    if (isPasswordFocused || (reduceMotionQuery && reduceMotionQuery.matches)) return;

    const previousBadge = badge.innerText;
    const previousClass = badge.className;
    bodyRoot.classList.remove('mascot-naughty');
    void bodyRoot.offsetWidth;
    bodyRoot.classList.add('mascot-naughty');
    badge.innerText = 'UP TO NO GOOD';
    badge.className = 'text-[#39ff88] font-bold';

    setTimeout(() => {
        bodyRoot.classList.remove('mascot-naughty');
        if (!isPasswordFocused) {
            badge.innerText = previousBadge;
            badge.className = previousClass;
        }
    }, 1650);
}

function scheduleNaughtyIdle() {
    clearTimeout(naughtyTimer);
    const gap = 20000 + Math.random() * 16000;
    naughtyTimer = setTimeout(() => {
        playNaughtyBurst();
        scheduleNaughtyIdle();
    }, gap);
}

document.addEventListener('DOMContentLoaded', () => {
    // Telegram init lives in /js/telegram.js so both pages share one path.

    scheduleNaughtyIdle();

    const svgEl = document.getElementById('mascot-svg');

    if (svgEl) {
        svgEl.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
            if (!isPasswordFocused) {
                triggerMascotEmotion('happy', 700);
            }
        });
    }

    window.addEventListener('pointermove', (e) => {
        lastInteractionTime = Date.now();
        pointEyeAt(e.clientX, e.clientY, false);
    }, { passive: true });

    window.addEventListener('touchstart', (e) => {
        if (e.touches && e.touches.length > 0) {
            lastInteractionTime = Date.now();
            pointEyeAt(e.touches[0].clientX, e.touches[0].clientY, true);
        }
    }, { passive: true });

    window.addEventListener('touchmove', (e) => {
        if (e.touches && e.touches.length > 0) {
            lastInteractionTime = Date.now();
            pointEyeAt(e.touches[0].clientX, e.touches[0].clientY, false);
        }
    }, { passive: true });

    window.addEventListener('pointerdown', (e) => {
        lastInteractionTime = Date.now();
        pointEyeAt(e.clientX, e.clientY, true);
        if (!isPasswordFocused && !isAllInputsValid) {
            const bodyRoot = document.getElementById('mascot-body-root');
            if (bodyRoot) {
                bodyRoot.classList.remove('mascot-hop');
                void bodyRoot.offsetWidth;
                bodyRoot.classList.add('mascot-hop');
                setTimeout(() => bodyRoot.classList.remove('mascot-hop'), 450);
            }
        }
    }, { passive: true });

    setInterval(() => {
        if (isAllInputsValid && !isPasswordFocused) return;
        if (isPasswordFocused && !isPeekingPassword) return;
        if (Date.now() - lastInteractionTime < 2200) return;

        const randomX = Math.random() * window.innerWidth;
        const randomY = Math.random() * window.innerHeight;
        pointEyeAt(randomX, randomY, Math.random() < 0.3);

        if (svgEl && Math.random() < 0.32) {
            svgEl.classList.add('mascot-wink');
            setTimeout(() => svgEl.classList.remove('mascot-wink'), 140);
            if (Math.random() < 0.4) {
                setTimeout(() => {
                    svgEl.classList.add('mascot-wink');
                    setTimeout(() => svgEl.classList.remove('mascot-wink'), 140);
                }, 220);
            }
        }
    }, 1500);

    document.querySelectorAll('input').forEach((inp) => {
        const isPass = inp.classList.contains('passkey-field');

        inp.addEventListener('focus', () => {
            lastInteractionTime = Date.now();
            if (isPass) {
                isPasswordFocused = true;
                isPeekingPassword = (inp.type === 'text');
                updateMascotPrivacyState();
            } else {
                isPasswordFocused = false;
                updateMascotPrivacyState();
                const r = inp.getBoundingClientRect();
                pointEyeAt(r.left + r.width / 2, r.top + r.height / 2, true);
            }
        });

        inp.addEventListener('input', () => {
            lastInteractionTime = Date.now();
            checkAllActiveInputsValid();

            if (!isPass || isPeekingPassword) {
                const r = inp.getBoundingClientRect();
                const progress = Math.min(1, inp.value.length / 22);
                pointEyeAt(r.left + 20 + progress * (r.width * 0.65), r.top + r.height / 2, false, true);
            }
        });

        inp.addEventListener('blur', () => {
            setTimeout(() => {
                const active = document.activeElement;
                if (!active || !active.classList.contains('passkey-field')) {
                    isPasswordFocused = false;
                    updateMascotPrivacyState();
                }
            }, 120);
        });
    });
});

function showAlert(msg, isError) {
    const box = document.getElementById('auth-alert');
    box.classList.remove('hidden', 'bg-red-950/60', 'border-red-400', 'text-red-200', 'bg-emerald-950/60', 'border-[#39ff88]', 'text-[#39ff88]');
    if (isError) {
        box.classList.add('bg-red-950/60', 'border-red-400', 'text-red-200');
        triggerMascotEmotion('alarmed', 1100);
    } else {
        box.classList.add('bg-emerald-950/60', 'border-[#39ff88]', 'text-[#39ff88]');
        triggerMascotEmotion('happy', 700);
    }
    box.innerText = msg;
}

function redirectToDashboardNow() {
    applyStandingWelcomePose();
    preloadDashboardCache();
    window.location.href = '/dashboard';
}

function switchAuthView(view) {
    const views = ['login-form', 'login-otp-form', 'register-form', 'register-otp-form', 'forgot-form', 'reset-form'];
    views.forEach(id => document.getElementById(id).classList.add('hidden'));
    document.getElementById('auth-alert').classList.add('hidden');

    isPasswordFocused = false;
    isPeekingPassword = false;
    isAllInputsValid = false;
    updateMascotPrivacyState();

    const loginBtn = document.getElementById('tab-login-btn');
    const regBtn = document.getElementById('tab-register-btn');

    if (view === 'register' || view === 'register-otp') {
        document.getElementById(view === 'register' ? 'register-form' : 'register-otp-form').classList.remove('hidden');
        regBtn.className = "py-1.5 font-bold uppercase tracking-wider transition-all bg-[#1c539e] text-white border border-[#bae0ff]/80 cursor-pointer";
        loginBtn.className = "py-1.5 font-bold uppercase tracking-wider transition-all text-[#bae0ff] hover:text-white cursor-pointer";
    } else if (view === 'forgot') {
        document.getElementById('forgot-form').classList.remove('hidden');
    } else if (view === 'reset') {
        document.getElementById('reset-form').classList.remove('hidden');
    } else if (view === 'login-otp') {
        document.getElementById('login-otp-form').classList.remove('hidden');
    } else {
        document.getElementById('login-form').classList.remove('hidden');
        loginBtn.className = "py-1.5 font-bold uppercase tracking-wider transition-all bg-[#1c539e] text-white border border-[#bae0ff]/80 cursor-pointer";
        regBtn.className = "py-1.5 font-bold uppercase tracking-wider transition-all text-[#bae0ff] hover:text-white cursor-pointer";
    }

    checkAllActiveInputsValid();
}

function toggleAuthMode(mode) {
    switchAuthView(mode);
}

async function handleLoginStep1(e) {
    e.preventDefault();
    const btn = document.getElementById('login-submit-btn');
    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value;
    const email = document.getElementById('login-legacy-email').value.trim();

    btn.disabled = true;
    btn.innerText = 'VERIFYING...';
    setMascotMode('scan');

    try {
        const res = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password, email })
        });
        const data = await res.json();

        if (data.needsEmail) {
            document.getElementById('legacy-email-box').classList.remove('hidden');
            document.getElementById('login-legacy-email').required = true;
            checkAllActiveInputsValid();
            showAlert(data.error, true);
        } else if (!data.success) {
            showAlert(data.error || 'Authentication failed.', true);
        } else if (data.requireOtp) {
            setMascotMode('think');
            pendingLoginEmail = data.email;
            document.getElementById('login-otp-target-email').innerText = data.email;
            switchAuthView('login-otp');
            showAlert(data.message, false);
        } else if (data.token) {
            localStorage.setItem('token', data.token);
            sessionStorage.setItem('active_session', '1');
            setMascotMode('granted');
            redirectToDashboardNow();
        }
    } catch (err) {
        showAlert('Server connection failed. Please try again.', true);
    } finally {
        btn.disabled = false;
        btn.innerText = 'Authenticate Session →';
    }
}

async function handleLoginStep2(e) {
    e.preventDefault();
    const btn = document.getElementById('login-verify-btn');
    const otp = document.getElementById('login-otp-code').value.trim();

    btn.disabled = true;
    btn.innerText = 'VERIFYING OTP...';

    try {
        const res = await fetch('/api/auth/login-verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: pendingLoginEmail, otp })
        });
        const data = await res.json();

        if (!data.success) {
            showAlert(data.error || 'Invalid Sign-In OTP.', true);
        } else if (data.token) {
            localStorage.setItem('token', data.token);
            sessionStorage.setItem('active_session', '1');
            redirectToDashboardNow();
        }
    } catch (err) {
        showAlert('OTP verification request failed.', true);
    } finally {
        btn.disabled = false;
        btn.innerText = 'Verify Sign-In OTP';
    }
}

async function handleRegisterStep1(e) {
    e.preventDefault();
    const btn = document.getElementById('reg-submit-btn');
    const username = document.getElementById('reg-username').value.trim();
    const email = document.getElementById('reg-email').value.trim();
    const password = document.getElementById('reg-password').value;

    btn.disabled = true;
    btn.innerText = 'SENDING CODE...';

    try {
        const res = await fetch('/api/auth/register-request', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, email, password })
        });
        const data = await res.json();

        if (!data.success) {
            showAlert(data.error || 'Could not send verification code.', true);
        } else {
            pendingVerifyEmail = email;
            document.getElementById('otp-target-email').innerText = email;
            switchAuthView('register-otp');
            showAlert(data.message, false);
        }
    } catch (err) {
        showAlert('Network error while requesting verification code.', true);
    } finally {
        btn.disabled = false;
        btn.innerText = 'Send Verification Code →';
    }
}

async function handleRegisterStep2(e) {
    e.preventDefault();
    const btn = document.getElementById('reg-verify-btn');
    const otp = document.getElementById('reg-otp-code').value.trim();

    btn.disabled = true;
    btn.innerText = 'VERIFYING CODE...';

    try {
        const res = await fetch('/api/auth/register-verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: pendingVerifyEmail, otp })
        });
        const data = await res.json();

        if (!data.success) {
            showAlert(data.error || 'Verification failed.', true);
        } else if (data.token) {
            localStorage.setItem('token', data.token);
            sessionStorage.setItem('active_session', '1');
            redirectToDashboardNow();
        }
    } catch (err) {
        showAlert('Verification request failed.', true);
    } finally {
        btn.disabled = false;
        btn.innerText = 'Verify & Activate';
    }
}

async function handleForgotStep1(e) {
    e.preventDefault();
    const btn = document.getElementById('forgot-submit-btn');
    const identifier = document.getElementById('forgot-identifier').value.trim();

    btn.disabled = true;
    btn.innerText = 'DISPATCHING...';

    try {
        const res = await fetch('/api/auth/forgot-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifier })
        });
        const data = await res.json();

        if (!data.success) {
            showAlert(data.error || 'Account not found.', true);
        } else {
            pendingResetEmail = data.email;
            switchAuthView('reset');
            showAlert(data.message, false);
        }
    } catch (err) {
        showAlert('Error communicating with server.', true);
    } finally {
        btn.disabled = false;
        btn.innerText = 'Send Reset Code';
    }
}

async function handleForgotStep2(e) {
    e.preventDefault();
    const btn = document.getElementById('reset-submit-btn');
    const otp = document.getElementById('reset-otp-code').value.trim();
    const newPassword = document.getElementById('reset-new-password').value;

    btn.disabled = true;
    btn.innerText = 'UPDATING...';

    try {
        const res = await fetch('/api/auth/reset-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: pendingResetEmail, otp, newPassword })
        });
        const data = await res.json();

        if (!data.success) {
            showAlert(data.error || 'Passkey reset failed.', true);
        } else {
            switchAuthView('login');
            showAlert(data.message, false);
        }
    } catch (err) {
        showAlert('Failed to update passkey.', true);
    } finally {
        btn.disabled = false;
        btn.innerText = 'Update Passkey';
    }
}
    

/* ----------------------------------------------------------------------------
   UI action delegation — controls carry data-action instead of inline
   onclick/onsubmit, so the CSP does not need 'unsafe-inline'.
   ---------------------------------------------------------------------------- */
(function () {
    'use strict';

    document.addEventListener('click', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
        if (!el) return;
        var action = el.getAttribute('data-action');

        if (action === 'auth-view') {
            e.preventDefault();
            switchAuthView(el.getAttribute('data-view'));
        } else if (action === 'peek') {
            e.preventDefault();
            togglePasskeyPeek(el.getAttribute('data-target'), el);
        }
        // GitHub sign-in is a plain link to /api/auth/github. It must not be
        // intercepted: preventing the default here cancels the navigation.
    });

    var formHandlers = {
        'login-1': 'handleLoginStep1',
        'login-2': 'handleLoginStep2',
        'register-1': 'handleRegisterStep1',
        'register-2': 'handleRegisterStep2',
        'forgot-1': 'handleForgotStep1',
        'forgot-2': 'handleForgotStep2'
    };

    document.addEventListener('submit', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[data-action="form"]') : null;
        if (!el) return;
        var name = formHandlers[el.getAttribute('data-form')];
        if (name && typeof window[name] === 'function') window[name](e);
    });
})();
