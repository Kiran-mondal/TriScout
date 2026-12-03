package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/Kiran-mondal/triscout/internal/scanner"
)

func main() {
	asJSON := flag.Bool("json", false, "Output raw JSON report")
	flag.Parse()

	if flag.NArg() < 1 {
		fmt.Fprintln(os.Stderr, "Usage: triscout [--json] <target-url>")
		os.Exit(1)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	res, err := scanner.ScanTarget(ctx, flag.Arg(0))
	if err != nil {
		fmt.Fprintf(os.Stderr, "[!] Scan failed: %v\n", err)
		os.Exit(1)
	}

	if *asJSON {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(res)
		return
	}

	fmt.Println(res.Report)
}
