from http.server import BaseHTTPRequestHandler
import base64
import datetime
import hashlib
import hmac
import json
import os
import time

ALLOWED_ORIGINS = {
    "https://triscout.quarry.dpdns.org",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
}

MAX_BODY_BYTES = 65536

SENSITIVE_PORTS = {
    21: ("FTP", "P1", "Disable unencrypted FTP or migrate to SFTP and restrict firewall access."),
    22: ("SSH", "P2", "Restrict SSH (22) to trusted IPs/VPN, disable password auth, and enforce key-only login."),
    3306: ("MySQL", "P0", "Never expose MySQL (3306) publicly; bind to localhost/private subnet behind a firewall."),
    5432: ("PostgreSQL", "P0", "Never expose PostgreSQL (5432) publicly; restrict to private network or TLS-authenticated allowlist."),
}

OWASP_RULES = [
    ("homograph", "A07:2021 Identification & Spoofing", "P0", "Do NOT enter credentials or trust this URL. Punycode/IDN lookalike spoofing detected; verify the true ASCII domain."),
    ("key", "A02:2021 Cryptographic Failures", "P0", "Rotate exposed credentials immediately and move all secrets to server-side environment variables."),
    ("error", "A05:2021 Security Misconfiguration", "P1", "Disable stack traces, debug mode, and raw database error output in production."),
    ("form", "A03:2021 Injection / Transport", "P1", "Switch all <form> actions to HTTPS and remove inline javascript: event handlers."),
    ("csp", "A03:2021 Injection (XSS)", "P1", "Deploy a strict Content-Security-Policy header restricting script-src, object-src, and base-uri."),
    ("hsts", "A02:2021 Cryptographic Failures", "P1", "Enable Strict-Transport-Security (max-age=63072000; includeSubDomains; preload) and renew expiring TLS certs."),
    ("cors", "A05:2021 Security Misconfiguration", "P1", "Lock Access-Control-Allow-Origin to explicit trusted origins instead of '*' or reflected origins."),
    ("isolation", "A05:2021 Security Misconfiguration", "P2", "Add X-Frame-Options or CSP frame-ancestors alongside COOP/CORP isolation headers."),
    ("cookie", "A07:2021 Identification & Auth Failures", "P1", "Mark all session cookies with HttpOnly, Secure, SameSite=Lax/Strict, and explicit Max-Age."),
    ("mime", "A05:2021 Security Misconfiguration", "P2", "Add 'X-Content-Type-Options: nosniff' to prevent MIME-type sniffing attacks."),
    ("fingerprint", "A05:2021 Security Misconfiguration", "P2", "Disable X-Powered-By and strip server framework version banners."),
    ("log", "A09:2021 Security Logging & Monitoring", "P2", "Remove public source maps (.map), debug tokens, and console telemetry from production builds."),
    ("rate", "A04:2021 Insecure Design", "P3", "Enforce per-IP and per-account rate limiting (429 + Retry-After) on auth and API routes."),
]


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def verify_hs256_jwt(auth_header: str):
    secret = os.environ.get("JWT_SECRET", "").strip()
    if len(secret) < 32:
        return None, "server auth misconfigured"
    if not auth_header or not auth_header.startswith("Bearer "):
        return None, "missing bearer token"

    token = auth_header[7:].strip()
    parts = token.split(".")
    if len(parts) != 3:
        return None, "malformed token"

    try:
        header = json.loads(_b64url_decode(parts[0]).decode("utf-8"))
        if header.get("alg") != "HS256":
            return None, "unsupported jwt algorithm"

        signing_input = f"{parts[0]}.{parts[1]}".encode("utf-8")
        expected_sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
        actual_sig = _b64url_decode(parts[2])
        if not hmac.compare_digest(actual_sig, expected_sig):
            return None, "invalid token signature"

        claims = json.loads(_b64url_decode(parts[1]).decode("utf-8"))
    except Exception:
        return None, "invalid token encoding"

    user = str(claims.get("user", "")).strip()
    exp = claims.get("exp")
    if not user or not isinstance(exp, (int, float)):
        return None, "invalid claims"
    if exp <= time.time():
        return None, "token expired"

    return user, None


def map_check_to_owasp(name: str):
    low = (name or "").lower()
    for keyword, owasp, priority, fix in OWASP_RULES:
        if keyword in low:
            return owasp, priority, fix
    return "A05:2021 Security Misconfiguration", "P2", "Review server security headers and harden production defaults."


def compute_grade(score: int, critical_count: int, has_exposed_db: bool):
    if has_exposed_db or critical_count >= 2 or score < 45:
        return "F", "CRITICAL"
    if critical_count == 1 or score < 60:
        return "D", "HIGH"
    if score < 75:
        return "C", "MODERATE"
    if score < 88:
        return "B", "LOW"
    if score < 96:
        return "A", "LOW"
    return "A+", "MINIMAL"


def analyze_scan(payload: dict) -> dict:
    target = str(payload.get("target", "")).strip()[:512]
    raw_score = payload.get("score", 0)
    try:
        score = max(0, min(100, int(round(float(raw_score)))))
    except (TypeError, ValueError):
        score = 0

    checks = payload.get("checks") if isinstance(payload.get("checks"), list) else []
    tls_info = payload.get("tls") if isinstance(payload.get("tls"), dict) else {}
    dns_info = payload.get("dns") if isinstance(payload.get("dns"), dict) else {}
    open_ports = payload.get("open_ports") if isinstance(payload.get("open_ports"), list) else []
    idn_info = payload.get("idn") if isinstance(payload.get("idn"), dict) else {}

    priority_rank = {"P0": 0, "P1": 1, "P2": 2, "P3": 3}
    findings = []
    owasp_counts = {}
    critical_count = 0
    has_exposed_db = False

    if idn_info.get("verdict") == "SPOOFED_HOMOGRAPH":
        critical_count += 2

    for chk in checks:
        if not isinstance(chk, dict):
            continue
        status = str(chk.get("status", "")).upper()
        name = str(chk.get("name", "Control")).strip()[:100]
        if status == "SECURE":
            continue

        if status == "CRITICAL":
            critical_count += 1

        owasp, priority, fix = map_check_to_owasp(name)
        if status == "CRITICAL":
            priority = "P0"
        elif status == "NOTICE" and priority in ("P0", "P1"):
            priority = "P3"

        owasp_counts[owasp] = owasp_counts.get(owasp, 0) + 1
        findings.append({
            "priority": priority,
            "control": name,
            "status": status,
            "owasp": owasp,
            "action": fix,
        })

    # Inspect exposed network ports from Go scanner
    for p in open_ports:
        if not isinstance(p, dict):
            continue
        port_num = p.get("port")
        if port_num in SENSITIVE_PORTS:
            svc, prio, fix = SENSITIVE_PORTS[port_num]
            if port_num in (3306, 5432):
                has_exposed_db = True
                critical_count += 1
            owasp = "A05:2021 Security Misconfiguration"
            owasp_counts[owasp] = owasp_counts.get(owasp, 0) + 1
            findings.append({
                "priority": prio,
                "control": f"Exposed Port {port_num}/{svc}",
                "status": "CRITICAL" if prio == "P0" else "WARNING",
                "owasp": owasp,
                "action": fix,
            })

    # Inspect TLS expiry risk
    if tls_info.get("enabled"):
        days_left = tls_info.get("daysLeft")
        if isinstance(days_left, (int, float)) and days_left <= 14:
            owasp = "A02:2021 Cryptographic Failures"
            owasp_counts[owasp] = owasp_counts.get(owasp, 0) + 1
            findings.append({
                "priority": "P0" if days_left <= 3 else "P1",
                "control": "TLS Certificate Expiry",
                "status": "CRITICAL" if days_left <= 3 else "WARNING",
                "owasp": owasp,
                "action": f"TLS certificate expires in {int(days_left)} day(s). Renew immediately and verify auto-renewal.",
            })
    elif target.startswith("http://"):
        owasp = "A02:2021 Cryptographic Failures"
        owasp_counts[owasp] = owasp_counts.get(owasp, 0) + 1
        findings.append({
            "priority": "P0",
            "control": "Plaintext HTTP Transport",
            "status": "CRITICAL",
            "owasp": owasp,
            "action": "Enforce HTTPS with TLS 1.2/1.3 and redirect all HTTP traffic to HTTPS.",
        })

    # Inspect Email Authentication posture (SPF/DMARC)
    if dns_info:
        has_spf = bool(dns_info.get("hasSpf"))
        has_dmarc = bool(dns_info.get("hasDmarc"))
        if not has_spf or not has_dmarc:
            missing = []
            if not has_spf:
                missing.append("SPF")
            if not has_dmarc:
                missing.append("DMARC")
            owasp = "A05:2021 Security Misconfiguration"
            owasp_counts[owasp] = owasp_counts.get(owasp, 0) + 1
            findings.append({
                "priority": "P2",
                "control": f"Email Spoofing Defense ({'/'.join(missing)})",
                "status": "WARNING",
                "owasp": owasp,
                "action": f"Publish DNS TXT records for {', '.join(missing)} to prevent domain email spoofing.",
            })

    findings.sort(key=lambda item: priority_rank.get(item["priority"], 9))
    grade, risk_level = compute_grade(score, critical_count, has_exposed_db)

    top_actions = findings[:5]
    summary_lines = [
        f"--- PYTHON RISK INTELLIGENCE ENGINE (triscout-py/2.4) ---",
        f"[i] Security Grade: {grade} | Risk Tier: {risk_level} | Actionable Findings: {len(findings)}",
    ]
    if idn_info.get("isIdn"):
        summary_lines.append(
            f"[i] IDN Punycode: {idn_info.get('punycode', '')} -> {idn_info.get('unicode', '')} ({idn_info.get('verdict', '')})"
        )
    if top_actions:
        for idx, f in enumerate(top_actions, 1):
            summary_lines.append(f"[{f['priority']}] #{idx} {f['control']} ({f['owasp']}) -> {f['action']}")
    else:
        summary_lines.append("[+] No high-priority security gaps detected across audited controls.")

    return {
        "success": True,
        "engine": "triscout-py/2.4",
        "target": target,
        "grade": grade,
        "riskLevel": risk_level,
        "totalFindings": len(findings),
        "criticalCount": critical_count,
        "owaspBreakdown": owasp_counts,
        "prioritizedFixes": findings,
        "summaryReport": "\n".join(summary_lines),
        "analyzedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }


class handler(BaseHTTPRequestHandler):
    def _apply_cors(self):
        origin = self.headers.get("Origin", "").strip()
        host = self.headers.get("Host", "").strip()
        host_origin = f"https://{host}" if host else ""

        if origin:
            if origin in ALLOWED_ORIGINS or (host_origin and origin == host_origin):
                return origin, True
            return origin, False
        return None, True

    def _send_json(self, status_code: int, payload: dict, allowed_origin=None):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, private")
        self.send_header("X-Content-Type-Options", "nosniff")
        if allowed_origin:
            self.send_header("Access-Control-Allow-Origin", allowed_origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        origin, ok = self._apply_cors()
        if not ok:
            self._send_json(403, {"success": False, "error": "Locked Origin Policy: Cross-origin request denied."})
            return
        self.send_response(204)
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.end_headers()

    def do_GET(self):
        origin, ok = self._apply_cors()
        if not ok:
            self._send_json(403, {"success": False, "error": "Locked Origin Policy: Cross-origin request denied."})
            return
        self._send_json(200, {
            "success": True,
            "engine": "triscout-py/2.4",
            "status": "ready",
            "message": "TriScout Python Risk Intelligence Processor is online. Send POST with Bearer token.",
        }, allowed_origin=origin)

    def do_POST(self):
        origin, ok = self._apply_cors()
        if not ok:
            self._send_json(403, {"success": False, "error": "Locked Origin Policy: Cross-origin request denied."})
            return

        _, auth_err = verify_hs256_jwt(self.headers.get("Authorization", ""))
        if auth_err:
            self._send_json(401, {"success": False, "error": f"Access Denied: {auth_err}"}, allowed_origin=origin)
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"success": False, "error": "Invalid Content-Length header."}, allowed_origin=origin)
            return

        if content_length <= 0 or content_length > MAX_BODY_BYTES:
            self._send_json(413, {"success": False, "error": "Payload empty or exceeds 64KB limit."}, allowed_origin=origin)
            return

        try:
            raw_body = self.rfile.read(content_length)
            payload = json.loads(raw_body.decode("utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("JSON root must be an object")
        except Exception:
            self._send_json(400, {"success": False, "error": "Invalid JSON payload."}, allowed_origin=origin)
            return

        result = analyze_scan(payload)
        self._send_json(200, result, allowed_origin=origin)
