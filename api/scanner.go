package handler

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Kiran-mondal/triscout/internal/scanner"
)

var allowedOrigins = map[string]bool{
	"https://triscout.quarry.dpdns.org": true,
	"http://localhost:3000":             true,
	"http://127.0.0.1:3000":             true,
}

var commonPorts = map[int]string{
	21:   "FTP",
	22:   "SSH",
	80:   "HTTP",
	443:  "HTTPS",
	3306: "MySQL",
	5432: "PostgreSQL",
}

var cgnatPrefix = netip.MustParsePrefix("100.64.0.0/10")

type jwtHeader struct {
	Alg string `json:"alg"`
}

type jwtClaims struct {
	User string `json:"user"`
	Exp  int64  `json:"exp"`
}

type PortFinding struct {
	Port    int    `json:"port"`
	State   string `json:"state"`
	Service string `json:"service"`
}

type apiResponse struct {
	*scanner.ScanResult
	ScannedTarget string        `json:"scanned_target"`
	OpenPorts     []PortFinding `json:"open_ports"`
}

func verifyHS256JWT(authHeader string) (string, error) {
	secret := strings.TrimSpace(os.Getenv("JWT_SECRET"))
	if len(secret) < 32 {
		return "", errors.New("server auth misconfigured")
	}
	if !strings.HasPrefix(authHeader, "Bearer ") {
		return "", errors.New("missing bearer token")
	}
	token := strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return "", errors.New("malformed token")
	}

	hdrBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", errors.New("invalid token header")
	}
	var hdr jwtHeader
	if err := json.Unmarshal(hdrBytes, &hdr); err != nil || hdr.Alg != "HS256" {
		return "", errors.New("unsupported jwt algorithm")
	}

	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(parts[0] + "." + parts[1]))
	expectedSig := mac.Sum(nil)

	actualSig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || !hmac.Equal(actualSig, expectedSig) {
		return "", errors.New("invalid token signature")
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", errors.New("invalid token payload")
	}
	var claims jwtClaims
	if err := json.Unmarshal(payloadBytes, &claims); err != nil || strings.TrimSpace(claims.User) == "" {
		return "", errors.New("invalid claims")
	}
	if claims.Exp <= time.Now().Unix() {
		return "", errors.New("token expired")
	}
	return claims.User, nil
}

func isSafePublicIP(ipStr string) bool {
	addr, err := netip.ParseAddr(strings.TrimSpace(ipStr))
	if err != nil {
		return false
	}
	ip := addr.Unmap()
	if !ip.IsValid() || ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return false
	}
	return !cgnatPrefix.Contains(ip)
}

func scanCommonPorts(ctx context.Context, ipStr string) []PortFinding {
	openPorts := make([]PortFinding, 0)
	if !isSafePublicIP(ipStr) {
		return openPorts
	}

	var wg sync.WaitGroup
	resultsChan := make(chan PortFinding, len(commonPorts))
	dialer := &net.Dialer{Timeout: 1500 * time.Millisecond}

	for port, service := range commonPorts {
		wg.Add(1)
		go func(p int, svc string) {
			defer wg.Done()
			address := net.JoinHostPort(ipStr, strconv.Itoa(p))
			conn, err := dialer.DialContext(ctx, "tcp", address)
			if err == nil {
				_ = conn.Close()
				resultsChan <- PortFinding{Port: p, State: "open", Service: svc}
			}
		}(port, service)
	}

	wg.Wait()
	close(resultsChan)

	for res := range resultsChan {
		openPorts = append(openPorts, res)
	}
	sort.Slice(openPorts, func(i, j int) bool {
		return openPorts[i].Port < openPorts[j].Port
	})
	return openPorts
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, private")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func Handler(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	hostOrigin := ""
	if r.Host != "" {
		hostOrigin = "https://" + r.Host
	}
	if origin != "" {
		if allowedOrigins[origin] || origin == hostOrigin {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Methods", "POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		} else {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"success": false,
				"error":   "Locked Origin Policy: Cross-origin request denied.",
			})
			return
		}
	}

	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{
			"success": false,
			"error":   "Method not allowed. Use POST.",
		})
		return
	}

	if _, err := verifyHS256JWT(r.Header.Get("Authorization")); err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]any{
			"success": false,
			"error":   "Access Denied: " + err.Error(),
		})
		return
	}

	var reqBody struct {
		Target string `json:"target"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8192)
	if err := json.NewDecoder(r.Body).Decode(&reqBody); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"success": false,
			"error":   "Invalid JSON payload",
		})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()

	result, err := scanner.ScanTarget(ctx, reqBody.Target)
	if err != nil {
		status := http.StatusBadRequest
		if strings.Contains(strings.ToLower(err.Error()), "ethical guardrail") {
			status = http.StatusForbidden
		}
		writeJSON(w, status, map[string]any{
			"success": false,
			"error":   err.Error(),
		})
		return
	}

	openPorts := make([]PortFinding, 0)
	if len(result.DNS.IPs) > 0 {
		portCtx, portCancel := context.WithTimeout(ctx, 2*time.Second)
		openPorts = scanCommonPorts(portCtx, result.DNS.IPs[0])
		portCancel()
	}

	if len(openPorts) > 0 {
		labels := make([]string, 0, len(openPorts))
		for _, p := range openPorts {
			labels = append(labels, fmt.Sprintf("%d/%s", p.Port, p.Service))
		}
		result.Report += fmt.Sprintf("\n[i] Open Common Ports: %s", strings.Join(labels, ", "))
	}

	hostname := result.Target
	if parsed, err := url.Parse(result.Target); err == nil && parsed.Hostname() != "" {
		hostname = parsed.Hostname()
	}

	writeJSON(w, http.StatusOK, apiResponse{
		ScanResult:    result,
		ScannedTarget: hostname,
		OpenPorts:     openPorts,
	})
}
