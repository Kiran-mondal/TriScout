package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/netip"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type ScanResult struct {
	Target     string `json:"target"`
	ResolvedIP string `json:"resolved_ip"`
	PortRange  string `json:"port_range"`
	ScanTime   string `json:"scan_time"`
	DurationMs int64  `json:"duration_ms"`
	OpenPorts  []int  `json:"open_ports"`
}

func main() {
	targetFlag := flag.String("target", "", "Target IP or Domain")
	portsFlag := flag.String("ports", "1-1024", "Port range (e.g., 22-80 or 443)")
	workersFlag := flag.Int("workers", 100, "Concurrent worker count (1-500)")
	timeoutFlag := flag.Duration("timeout", 1*time.Second, "Per-port TCP dial timeout")
	outFlag := flag.String("out", "results.json", "Output JSON file path")
	allowPrivate := flag.Bool("allow-private", false, "Allow scanning private/loopback IPs (local lab only)")
	flag.Parse()

	target := strings.TrimSpace(*targetFlag)
	if target == "" {
		fmt.Fprintln(os.Stderr, "Error: -target flag is required")
		os.Exit(1)
	}

	startPort, endPort, err := parsePortRange(*portsFlag)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error parsing ports: %v\n", err)
		os.Exit(1)
	}

	workerCount := *workersFlag
	if workerCount < 1 {
		workerCount = 1
	} else if workerCount > 500 {
		workerCount = 500
	}

	// Resolve target once before spawning workers
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	resolvedIP, err := resolveTargetIP(ctx, target, *allowPrivate)
	cancel()
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	totalPorts := endPort - startPort + 1
	if workerCount > totalPorts {
		workerCount = totalPorts
	}

	fmt.Printf("[+] Scanning %s (%s) for ports %d-%d with %d workers...\n", target, resolvedIP, startPort, endPort, workerCount)
	startTime := time.Now()

	ports := make(chan int, workerCount)
	results := make(chan int, workerCount)
	done := make(chan struct{})
	openPorts := make([]int, 0)

	// Dedicated collector goroutine synchronized via done channel
	go func() {
		defer close(done)
		for p := range results {
			openPorts = append(openPorts, p)
		}
	}()

	var wg sync.WaitGroup
	for i := 0; i < workerCount; i++ {
		wg.Add(1)
		go worker(resolvedIP, *timeoutFlag, ports, results, &wg)
	}

	// Feed ports into worker pool
	for p := startPort; p <= endPort; p++ {
		ports <- p
	}
	close(ports)

	// Wait for all workers, close results, then wait for collector to finish draining
	wg.Wait()
	close(results)
	<-done

	sort.Ints(openPorts)

	output := ScanResult{
		Target:     target,
		ResolvedIP: resolvedIP,
		PortRange:  fmt.Sprintf("%d-%d", startPort, endPort),
		ScanTime:   time.Now().UTC().Format(time.RFC3339),
		DurationMs: time.Since(startTime).Milliseconds(),
		OpenPorts:  openPorts,
	}

	data, err := json.MarshalIndent(output, "", "  ")
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error encoding JSON: %v\n", err)
		os.Exit(1)
	}

	if err := os.WriteFile(*outFlag, data, 0600); err != nil {
		fmt.Fprintf(os.Stderr, "Error writing %s: %v\n", *outFlag, err)
		os.Exit(1)
	}

	fmt.Printf("[+] Scan complete in %dms. Found %d open port(s). Written to %s\n", output.DurationMs, len(openPorts), *outFlag)
}

func resolveTargetIP(ctx context.Context, target string, allowPrivate bool) (string, error) {
	if addr, err := netip.ParseAddr(target); err == nil {
		ip := addr.Unmap()
		if !allowPrivate && isPrivateAddr(ip) {
			return "", errors.New("ethical guardrail: private/loopback scanning blocked (pass -allow-private for local lab)")
		}
		return ip.String(), nil
	}

	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", target)
	if err != nil || len(ips) == 0 {
		return "", fmt.Errorf("failed to resolve host %q: %w", target, err)
	}

	for _, raw := range ips {
		ip := raw.Unmap()
		if !allowPrivate && isPrivateAddr(ip) {
			return "", fmt.Errorf("ethical guardrail: %q resolved to private IP %s", target, ip.String())
		}
	}
	return ips[0].Unmap().String(), nil
}

func isPrivateAddr(ip netip.Addr) bool {
	if !ip.IsValid() || ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return true
	}
	cgnat := netip.MustParsePrefix("100.64.0.0/10")
	return cgnat.Contains(ip)
}

func worker(ip string, timeout time.Duration, ports <-chan int, results chan<- int, wg *sync.WaitGroup) {
	defer wg.Done()
	dialer := &net.Dialer{Timeout: timeout}
	for port := range ports {
		address := net.JoinHostPort(ip, strconv.Itoa(port))
		conn, err := dialer.Dial("tcp", address)
		if err == nil {
			_ = conn.Close()
			fmt.Printf("    [!] Port %d is OPEN\n", port)
			results <- port
		}
	}
}

func parsePortRange(portsStr string) (int, int, error) {
	parts := strings.Split(strings.TrimSpace(portsStr), "-")
	if len(parts) == 1 {
		p, err := strconv.Atoi(strings.TrimSpace(parts[0]))
		if err != nil || p < 1 || p > 65535 {
			return 0, 0, fmt.Errorf("port must be between 1 and 65535")
		}
		return p, p, nil
	}
	if len(parts) != 2 {
		return 0, 0, fmt.Errorf("invalid port range format (use e.g. 80 or 1-1024)")
	}
	start, err1 := strconv.Atoi(strings.TrimSpace(parts[0]))
	end, err2 := strconv.Atoi(strings.TrimSpace(parts[1]))
	if err1 != nil || err2 != nil || start < 1 || end > 65535 || start > end {
		return 0, 0, fmt.Errorf("invalid range: ports must be 1-65535 with start <= end")
	}
	return start, end, nil
}
