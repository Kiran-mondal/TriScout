package scanner

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

var (
	secretRegex    = regexp.MustCompile(`(?:AIza[0-9A-Za-z\-_]{35}|sk-(?:proj-)?[a-zA-Z0-9\-_]{32,}|gh[pousr]_[A-Za-z0-9_]{36,255}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9a-zA-Z\-]{10,48}|sk_live_[0-9a-zA-Z]{24,}|-----BEGIN (?:RSA|OPENSSH|EC|PGP) PRIVATE KEY-----)`)
	errorLeakRegex = regexp.MustCompile(`(?i)(?:ReferenceError|TypeError|SyntaxError|RangeError):\s+[^\n]+|(?:SQL syntax.*MySQL|Warning.*mysql_|PostgreSQL.*ERROR|ORA-\d{5}|SQLite/JDBCDriver|ROLLBACK\s+FAILED)`)
	debugLeakRegex = regexp.MustCompile(`(?i)(?:console\.debug\(|DEBUG_LOG|\[TRACE\]|webpack://|sourceMappingURL=.*\.map)`)
	titleRegex     = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	scriptTagRegex = regexp.MustCompile(`(?i)<script\b`)
	formTagRegex   = regexp.MustCompile(`(?i)<form\b`)
	insecureFormRe = regexp.MustCompile(`(?i)<form[^>]+action=["']http://[^"']+["']`)
	unsafeInlineRe = regexp.MustCompile(`(?i)\bon(?:error|load|mouseover|focus)\s*=\s*["'][^"']*javascript:`)

	blockedPrefixes = []netip.Prefix{
		netip.MustParsePrefix("0.0.0.0/8"),
		netip.MustParsePrefix("10.0.0.0/8"),
		netip.MustParsePrefix("100.64.0.0/10"),
		netip.MustParsePrefix("127.0.0.0/8"),
		netip.MustParsePrefix("169.254.0.0/16"),
		netip.MustParsePrefix("172.16.0.0/12"),
		netip.MustParsePrefix("192.168.0.0/16"),
		netip.MustParsePrefix("::1/128"),
		netip.MustParsePrefix("::/128"),
		netip.MustParsePrefix("fc00::/7"),
		netip.MustParsePrefix("fe80::/10"),
	}
)

type Check struct {
	Name     string `json:"name"`
	Status   string `json:"status"`
	Category string `json:"category"`
	Impact   string `json:"impact"`
	Detail   string `json:"detail"`
}

type TLSInfo struct {
	Enabled      bool   `json:"enabled"`
	Version      string `json:"version,omitempty"`
	CipherSuite  string `json:"cipherSuite,omitempty"`
	Issuer       string `json:"issuer,omitempty"`
	ExpiresAt    string `json:"expiresAt,omitempty"`
	DaysLeft     int    `json:"daysLeft,omitempty"`
	DNSNameCount int    `json:"dnsNameCount,omitempty"`
}

type DNSInfo struct {
	IPs      []string `json:"ips"`
	MXHosts  []string `json:"mxHosts"`
	HasSPF   bool     `json:"hasSpf"`
	HasDMARC bool     `json:"hasDmarc"`
}

type ScanResult struct {
	Success    bool    `json:"success"`
	Engine     string  `json:"engine"`
	Target     string  `json:"target"`
	HTTPStatus int     `json:"httpStatus"`
	LatencyMs  int64   `json:"latencyMs"`
	Score      int     `json:"score"`
	IDN        IDNInfo `json:"idn"`
	TLS        TLSInfo `json:"tls"`
	DNS        DNSInfo `json:"dns"`
	Checks     []Check `json:"checks"`
	Report     string  `json:"report"`
}

func isBlockedIP(addr netip.Addr) bool {
	ip := addr.Unmap()
	if !ip.IsValid() || ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return true
	}
	for _, p := range blockedPrefixes {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

func safeDialContext(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil || len(ips) == 0 {
		return nil, errors.New("host resolution failed")
	}
	for _, ip := range ips {
		if isBlockedIP(ip) {
			return nil, errors.New("ethical guardrail: private or internal network scanning is prohibited")
		}
	}
	dialer := &net.Dialer{Timeout: 7 * time.Second}
	return dialer.DialContext(ctx, network, net.JoinHostPort(ips[0].Unmap().String(), port))
}

func tlsVersionName(v uint16) string {
	switch v {
	case tls.VersionTLS13:
		return "TLS 1.3"
	case tls.VersionTLS12:
		return "TLS 1.2"
	case tls.VersionTLS11:
		return "TLS 1.1"
	case tls.VersionTLS10:
		return "TLS 1.0"
	default:
		return "Unknown"
	}
}

func maskSecrets(raw string) []string {
	matches := secretRegex.FindAllString(raw, 3)
	out := make([]string, 0, len(matches))
	for _, m := range matches {
		if len(m) <= 10 {
			out = append(out, "***REDACTED***")
		} else {
			out = append(out, m[:4]+"...[REDACTED]..."+m[len(m)-3:])
		}
	}
	return out
}

func lookupDNS(ctx context.Context, hostname string) DNSInfo {
	info := DNSInfo{IPs: []string{}, MXHosts: []string{}}
	var wg sync.WaitGroup
	var mu sync.Mutex

	wg.Add(4)
	go func() {
		defer wg.Done()
		if addrs, err := net.DefaultResolver.LookupNetIP(ctx, "ip", hostname); err == nil {
			mu.Lock()
			for _, a := range addrs {
				info.IPs = append(info.IPs, a.Unmap().String())
			}
			mu.Unlock()
		}
	}()
	go func() {
		defer wg.Done()
		if mxs, err := net.DefaultResolver.LookupMX(ctx, hostname); err == nil {
			mu.Lock()
			for _, mx := range mxs {
				info.MXHosts = append(info.MXHosts, strings.TrimSuffix(mx.Host, "."))
			}
			mu.Unlock()
		}
	}()
	go func() {
		defer wg.Done()
		if txts, err := net.DefaultResolver.LookupTXT(ctx, hostname); err == nil {
			for _, t := range txts {
				if strings.HasPrefix(strings.ToLower(strings.TrimSpace(t)), "v=spf1") {
					mu.Lock()
					info.HasSPF = true
					mu.Unlock()
					break
				}
			}
		}
	}()
	go func() {
		defer wg.Done()
		if txts, err := net.DefaultResolver.LookupTXT(ctx, "_dmarc."+hostname); err == nil {
			for _, t := range txts {
				if strings.HasPrefix(strings.ToLower(strings.TrimSpace(t)), "v=dmarc1") {
					mu.Lock()
					info.HasDMARC = true
					mu.Unlock()
					break
				}
			}
		}
	}()

	wg.Wait()
	return info
}

func ScanTarget(ctx context.Context, rawTarget string) (*ScanResult, error) {
	start := time.Now()
	target := strings.TrimSpace(rawTarget)
	if target == "" {
		return nil, errors.New("target URL is required")
	}
	if !strings.HasPrefix(target, "http://") && !strings.HasPrefix(target, "https://") {
		target = "https://" + target
	}

	parsed, err := url.Parse(target)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" {
		return nil, errors.New("invalid HTTP/HTTPS target URL")
	}

	hostname := parsed.Hostname()
	idnInfo := AnalyzeDomainIDN(hostname)
	if idnInfo.Punycode != "" && idnInfo.Punycode != hostname {
		hostname = idnInfo.Punycode
		if parsed.Port() != "" {
			parsed.Host = net.JoinHostPort(hostname, parsed.Port())
		} else {
			parsed.Host = hostname
		}
		target = parsed.String()
	}

	// Run DNS inspection concurrently while executing the HTTP + TLS probe
	var dnsInfo DNSInfo
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		dnsCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
		defer cancel()
		dnsInfo = lookupDNS(dnsCtx, hostname)
	}()

	transport := &http.Transport{
		DialContext:         safeDialContext,
		TLSHandshakeTimeout: 6 * time.Second,
		DisableKeepAlives:   true,
	}
	client := &http.Client{
		Transport: transport,
		Timeout:   10 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		wg.Wait()
		return nil, err
	}
	req.Header.Set("User-Agent", "TriScout-Go-Passive-Scanner/2.4 (+https://triscout.quarry.dpdns.org)")
	req.Header.Set("Origin", "https://unauthorized-origin-probe.example")

	resp, err := client.Do(req)
	if err != nil {
		wg.Wait()
		if strings.Contains(strings.ToLower(err.Error()), "ethical guardrail") {
			return nil, err
		}
		// Return decoded IDN homograph report even if the spoofed domain is offline
		if idnInfo.IsIDN {
			status := "NOTICE"
			penalty := 0
			if idnInfo.Verdict == "SPOOFED_HOMOGRAPH" {
				status = "CRITICAL"
				penalty = 40
			} else if idnInfo.Verdict == "SUSPICIOUS_IDN" {
				status = "WARNING"
				penalty = 20
			}
			score := 100 - penalty
			rep := fmt.Sprintf("--- TRISCOUT GO RECON ENGINE AUDIT FOR: %s ---\n[i] Punycode: %s -> Unicode: %s | Verdict: %s\n[!] IDN Homograph & Punycode: %s (%s)\n[-] Target Reachability: OFFLINE (%v)\n\nOVERALL SECURITY SCORE: %d/100",
				target, idnInfo.Punycode, idnInfo.Unicode, idnInfo.Verdict, status, idnInfo.Reason, err, score)
			return &ScanResult{
				Success:    true,
				Engine:     "triscout-go/2.4",
				Target:     target,
				HTTPStatus: 0,
				LatencyMs:  time.Since(start).Milliseconds(),
				Score:      score,
				IDN:        idnInfo,
				DNS:        dnsInfo,
				Checks: []Check{
					{Name: "IDN Homograph & Punycode", Status: status, Category: "Domain Spoofing", Impact: fmt.Sprintf("-%d pts", penalty), Detail: idnInfo.Reason},
					{Name: "Target Reachability", Status: "NOTICE", Category: "Network", Impact: "0 pts", Detail: "Target did not respond over HTTP/DNS; IDN homograph check completed offline."},
				},
				Report: rep,
			}, nil
		}
		return nil, err
	}
	defer resp.Body.Close()

	bodyBytes, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if err != nil {
		wg.Wait()
		return nil, err
	}
	wg.Wait()

	htmlBody := string(bodyBytes)
	title := "Untitled Document"
	if m := titleRegex.FindStringSubmatch(htmlBody); len(m) > 1 {
		t := strings.TrimSpace(m[1])
		if len(t) > 80 {
			t = t[:80]
		}
		if t != "" {
			title = t
		}
	}

	tlsInfo := TLSInfo{Enabled: resp.TLS != nil}
	if resp.TLS != nil {
		tlsInfo.Version = tlsVersionName(resp.TLS.Version)
		tlsInfo.CipherSuite = tls.CipherSuiteName(resp.TLS.CipherSuite)
		if len(resp.TLS.PeerCertificates) > 0 {
			cert := resp.TLS.PeerCertificates[0]
			tlsInfo.Issuer = cert.Issuer.CommonName
			tlsInfo.ExpiresAt = cert.NotAfter.UTC().Format(time.RFC3339)
			tlsInfo.DaysLeft = int(time.Until(cert.NotAfter).Hours() / 24)
			tlsInfo.DNSNameCount = len(cert.DNSNames)
		}
	}

	score := 100
	checks := make([]Check, 0, 13)
	var report strings.Builder
	fmt.Fprintf(&report, "--- TRISCOUT GO RECON ENGINE AUDIT FOR: %s ---\n", target)
	fmt.Fprintf(&report, "[i] Page Title: %s | HTTP %d | Latency: %dms\n", title, resp.StatusCode, time.Since(start).Milliseconds())
	fmt.Fprintf(&report, "[i] DOM: %d Script(s), %d Form(s) | IPs: %s\n", len(scriptTagRegex.FindAllStringIndex(htmlBody, -1)), len(formTagRegex.FindAllStringIndex(htmlBody, -1)), strings.Join(dnsInfo.IPs, ", "))
	if idnInfo.IsIDN {
		fmt.Fprintf(&report, "[!] IDN Punycode: %s -> Unicode: %s | Lookalike: %s | Verdict: %s\n", idnInfo.Punycode, idnInfo.Unicode, idnInfo.Skeleton, idnInfo.Verdict)
	} else {
		fmt.Fprintf(&report, "[i] IDN / Punycode: %s (Clean ASCII)\n", idnInfo.Punycode)
	}
	if tlsInfo.Enabled {
		fmt.Fprintf(&report, "[i] TLS: %s (%s) | Cert Expires in %d day(s)\n\n", tlsInfo.Version, tlsInfo.Issuer, tlsInfo.DaysLeft)
	} else {
		report.WriteString("[!] TLS: Not encrypted (Plain HTTP)\n\n")
	}

	addCheck := func(name, status, category string, penalty int, detail string) {
		score -= penalty
		impact := "0 pts"
		if penalty > 0 {
			impact = fmt.Sprintf("-%d pts", penalty)
		}
		checks = append(checks, Check{Name: name, Status: status, Category: category, Impact: impact, Detail: detail})
		prefix := "[+]"
		if status == "CRITICAL" || status == "MISSING" || status == "WARNING" {
			prefix = "[!]"
		} else if status == "NOTICE" {
			prefix = "[-]"
		}
		fmt.Fprintf(&report, "%s %s: %s (%s)\n", prefix, name, status, detail)
	}

	// 0. IDN Homograph & Punycode Spoofing Check
	switch idnInfo.Verdict {
	case "SPOOFED_HOMOGRAPH":
		addCheck("IDN Homograph & Punycode", "CRITICAL", "Domain Spoofing", 35, idnInfo.Reason)
	case "SUSPICIOUS_IDN":
		addCheck("IDN Homograph & Punycode", "WARNING", "Domain Spoofing", 15, idnInfo.Reason)
	case "LEGITIMATE_IDN":
		addCheck("IDN Homograph & Punycode", "NOTICE", "Domain Spoofing", 0, idnInfo.Reason)
	default:
		addCheck("IDN Homograph & Punycode", "SECURE", "Domain Spoofing", 0, idnInfo.Reason)
	}

	// 1. Error & Rollback Leaks
	if strings.Contains(htmlBody, "Stack trace:") || errorLeakRegex.MatchString(htmlBody) {
		addCheck("Safe Error & Rollback", "CRITICAL", "Error Leak", 20, "Raw stack traces or SQL errors exposed in response.")
	} else {
		addCheck("Safe Error & Rollback", "SECURE", "Error Leak", 0, "No raw stack traces or database rollback errors found.")
	}

	// 2. Exposed Secrets
	if leaked := maskSecrets(htmlBody); len(leaked) > 0 {
		addCheck("No Leaked Keys", "CRITICAL", "Credentials", 25, "Detected exposed key/token(s): "+strings.Join(leaked, ", "))
	} else {
		addCheck("No Leaked Keys", "SECURE", "Credentials", 0, "Zero exposed API keys or private keys in HTML source.")
	}

	// 3. CORS Origin Policy
	acao := resp.Header.Get("Access-Control-Allow-Origin")
	if acao == "*" || acao == "https://unauthorized-origin-probe.example" {
		addCheck("Locked Origin (CORS)", "WARNING", "Origin Policy", 10, "Permissive Access-Control-Allow-Origin: "+acao)
	} else {
		addCheck("Locked Origin (CORS)", "SECURE", "Origin Policy", 0, "Cross-origin access is restricted.")
	}

	// 4. Isolation Headers
	if resp.Header.Get("Cross-Origin-Opener-Policy") != "" || resp.Header.Get("Cross-Origin-Resource-Policy") != "" || resp.Header.Get("X-Frame-Options") != "" {
		addCheck("Data Isolation", "SECURE", "Isolation", 0, "Frame or cross-origin isolation header present.")
	} else {
		addCheck("Data Isolation", "MISSING", "Isolation", 10, "Missing X-Frame-Options / COOP / CORP headers.")
	}

	// 5. Forms & Inline JS
	if insecureFormRe.MatchString(htmlBody) || unsafeInlineRe.MatchString(htmlBody) {
		addCheck("Clean Input & Forms", "CRITICAL", "Input Sanitization", 15, "Unencrypted HTTP form action or unsafe inline javascript: handler.")
	} else {
		addCheck("Clean Input & Forms", "SECURE", "Input Sanitization", 0, "Form transport and inline handlers look clean.")
	}

	// 6. Rate Limiting / WAF
	if resp.Header.Get("X-RateLimit-Limit") != "" || resp.Header.Get("RateLimit-Limit") != "" || resp.Header.Get("Retry-After") != "" || resp.Header.Get("Cf-Ray") != "" {
		addCheck("Rate Limiting", "SECURE", "Traffic Defense", 0, "Rate-limit header or edge WAF detected.")
	} else {
		addCheck("Rate Limiting", "NOTICE", "Traffic Defense", 5, "No public rate-limit header advertised.")
	}

	// 7. Cookie Flags
	setCookies := resp.Header.Values("Set-Cookie")
	if len(setCookies) > 0 {
		weak := false
		for _, c := range setCookies {
			lc := strings.ToLower(c)
			if !strings.Contains(lc, "httponly") || !strings.Contains(lc, "secure") {
				weak = true
				break
			}
		}
		if weak {
			addCheck("Session Cookies", "WARNING", "Session Lifecycle", 10, "One or more cookies missing HttpOnly or Secure flag.")
		} else {
			addCheck("Session Cookies", "SECURE", "Session Lifecycle", 0, "Session cookies enforce HttpOnly and Secure flags.")
		}
	} else {
		addCheck("Session Cookies", "SECURE", "Session Lifecycle", 0, "Stateless initial response with no insecure cookies.")
	}

	// 8. Debug / Source Maps
	if debugLeakRegex.MatchString(htmlBody) || resp.Header.Get("X-Debug-Token") != "" {
		addCheck("Log Flowing Hygiene", "WARNING", "Telemetry", 5, "Debug logs, source maps, or profiler headers exposed.")
	} else {
		addCheck("Log Flowing Hygiene", "SECURE", "Telemetry", 0, "No debug output or source map references found.")
	}

	// 9. Tech Fingerprint
	if xpb := resp.Header.Get("X-Powered-By"); xpb != "" {
		addCheck("Server Fingerprint", "WARNING", "Fingerprinting", 10, "Leaks X-Powered-By: "+xpb)
	} else {
		addCheck("Server Fingerprint", "SECURE", "Fingerprinting", 0, "X-Powered-By header is hidden.")
	}

	// 10. HSTS & TLS Certificate Health
	if resp.Header.Get("Strict-Transport-Security") != "" && (!tlsInfo.Enabled || tlsInfo.DaysLeft > 14) {
		addCheck("HSTS & TLS Policy", "SECURE", "SSL/TLS", 0, "HSTS active and TLS certificate healthy.")
	} else {
		addCheck("HSTS & TLS Policy", "MISSING", "SSL/TLS", 10, "Missing Strict-Transport-Security or certificate expiring soon.")
	}

	// 11. CSP
	if resp.Header.Get("Content-Security-Policy") != "" {
		addCheck("CSP Header", "SECURE", "XSS Defense", 0, "Content-Security-Policy is active.")
	} else {
		addCheck("CSP Header", "MISSING", "XSS Defense", 10, "No Content-Security-Policy header found.")
	}

	// 12. MIME Sniffing
	if strings.EqualFold(resp.Header.Get("X-Content-Type-Options"), "nosniff") {
		addCheck("MIME Sniffing", "SECURE", "Headers", 0, "X-Content-Type-Options: nosniff enabled.")
	} else {
		addCheck("MIME Sniffing", "MISSING", "Headers", 10, "Missing X-Content-Type-Options: nosniff header.")
	}

	if score < 0 {
		score = 0
	}
	fmt.Fprintf(&report, "\nOVERALL SECURITY SCORE: %d/100", score)

	return &ScanResult{
		Success:    true,
		Engine:     "triscout-go/2.4",
		Target:     target,
		HTTPStatus: resp.StatusCode,
		LatencyMs:  time.Since(start).Milliseconds(),
		Score:      score,
		IDN:        idnInfo,
		TLS:        tlsInfo,
		DNS:        dnsInfo,
		Checks:     checks,
		Report:     report.String(),
	}, nil
}
