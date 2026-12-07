package scanner

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	punyBase        = 36
	punyTMin        = 1
	punyTMax        = 26
	punySkew        = 38
	punyDamp        = 700
	punyInitialBias = 72
	punyInitialN    = 128
	punyDelimiter   = '-'
)

type IDNInfo struct {
	IsIDN             bool     `json:"isIdn"`
	Punycode          string   `json:"punycode"`
	Unicode           string   `json:"unicode"`
	Skeleton          string   `json:"skeleton"`
	Verdict           string   `json:"verdict"`
	RiskLevel         string   `json:"riskLevel"`
	Scripts           []string `json:"scripts"`
	MixedScripts      bool     `json:"mixedScripts"`
	ConfusableChars   []string `json:"confusableChars"`
	ImpersonatedBrand string   `json:"impersonatedBrand,omitempty"`
	Reason            string   `json:"reason"`
}

// Common Cyrillic, Greek, and Latin-extended homoglyphs mapped to their Latin ASCII lookalike.
var confusableMap = map[rune]rune{
	// Cyrillic
	'\u0430': 'a', // а
	'\u0432': 'b', // в
	'\u0435': 'e', // е
	'\u043A': 'k', // к
	'\u043C': 'm', // м
	'\u043D': 'h', // н
	'\u043E': 'o', // о
	'\u0440': 'p', // р
	'\u0441': 'c', // с
	'\u0442': 't', // т
	'\u0443': 'y', // у
	'\u0445': 'x', // х
	'\u0455': 's', // ѕ
	'\u0456': 'i', // і
	'\u0458': 'j', // ј
	'\u0475': 'v', // ѵ
	'\u04CF': 'l', // ӏ
	'\u0501': 'd', // ԁ
	'\u051B': 'q', // ԛ
	'\u051D': 'w', // ԝ
	// Greek
	'\u03B1': 'a', // α
	'\u03B5': 'e', // ε
	'\u03B9': 'i', // ι
	'\u03BA': 'k', // κ
	'\u03BD': 'v', // ν
	'\u03BF': 'o', // ο
	'\u03C1': 'p', // ρ
	'\u03C4': 't', // τ
	'\u03C5': 'u', // υ
	'\u03C7': 'x', // χ
	// Latin Extended / IPA
	'\u0131': 'i', // ı
	'\u0261': 'g', // ɡ
	'\u0251': 'a', // ɑ
}

var protectedBrands = map[string]bool{
	"google": true, "apple": true, "paypal": true, "microsoft": true,
	"amazon": true, "facebook": true, "instagram": true, "whatsapp": true,
	"netflix": true, "github": true, "discord": true, "telegram": true,
	"binance": true, "coinbase": true, "openai": true, "chatgpt": true,
	"cloudflare": true, "vercel": true, "stripe": true, "linkedin": true,
	"twitter": true, "dropbox": true, "steam": true, "paytm": true,
	"phonepe": true, "hdfcbank": true, "icicibank": true, "onlinesbi": true,
	"chase": true, "bankofamerica": true,
}

func adaptBias(delta, numPoints int, firstTime bool) int {
	if firstTime {
		delta /= punyDamp
	} else {
		delta /= 2
	}
	delta += delta / numPoints
	k := 0
	for delta > ((punyBase-punyTMin)*punyTMax)/2 {
		delta /= punyBase - punyTMin
		k += punyBase
	}
	return k + (((punyBase - punyTMin + 1) * delta) / (delta + punySkew))
}

func decodeDigit(b byte) (int, error) {
	switch {
	case b >= 'a' && b <= 'z':
		return int(b - 'a'), nil
	case b >= 'A' && b <= 'Z':
		return int(b - 'A'), nil
	case b >= '0' && b <= '9':
		return int(b-'0') + 26, nil
	default:
		return 0, errors.New("invalid punycode character")
	}
}

func encodeDigit(d int) byte {
	if d < 26 {
		return byte('a' + d)
	}
	return byte('0' + (d - 26))
}

// PunycodeDecodeLabel decodes the part of a label after "xn--" per RFC 3492.
func PunycodeDecodeLabel(encoded string) (string, error) {
	n := punyInitialN
	i := 0
	bias := punyInitialBias

	var output []rune
	delim := strings.LastIndexByte(encoded, punyDelimiter)
	pos := 0
	if delim >= 0 {
		for j := 0; j < delim; j++ {
			if encoded[j] >= 0x80 {
				return "", errors.New("non-basic character before delimiter")
			}
			output = append(output, rune(encoded[j]))
		}
		pos = delim + 1
	}

	for pos < len(encoded) {
		oldi := i
		w := 1
		for k := punyBase; ; k += punyBase {
			if pos >= len(encoded) {
				return "", errors.New("truncated punycode sequence")
			}
			d, err := decodeDigit(encoded[pos])
			if err != nil {
				return "", err
			}
			pos++

			if d > (math.MaxInt32-i)/w {
				return "", errors.New("punycode overflow")
			}
			i += d * w

			t := k - bias
			if t < punyTMin {
				t = punyTMin
			} else if t > punyTMax {
				t = punyTMax
			}
			if d < t {
				break
			}
			baseMinusT := punyBase - t
			if w > math.MaxInt32/baseMinusT {
				return "", errors.New("punycode weight overflow")
			}
			w *= baseMinusT
		}

		outLen := len(output) + 1
		bias = adaptBias(i-oldi, outLen, oldi == 0)
		if i/outLen > math.MaxInt32-n {
			return "", errors.New("punycode codepoint overflow")
		}
		n += i / outLen
		i %= outLen

		r := rune(n)
		if n < punyInitialN || !utf8.ValidRune(r) {
			return "", errors.New("invalid decoded unicode scalar")
		}

		output = append(output, 0)
		copy(output[i+1:], output[i:])
		output[i] = r
		i++
	}

	return string(output), nil
}

// PunycodeEncodeLabel encodes a non-ASCII Unicode label into "xn--..." per RFC 3492.
func PunycodeEncodeLabel(label string) (string, bool, error) {
	runes := []rune(strings.ToLower(label))
	var output []byte
	for _, r := range runes {
		if r < 0x80 {
			output = append(output, byte(r))
		}
	}
	b := len(output)
	if b == len(runes) {
		return strings.ToLower(label), false, nil
	}
	if b > 0 {
		output = append(output, punyDelimiter)
	}

	n := punyInitialN
	delta := 0
	bias := punyInitialBias
	h := b

	for h < len(runes) {
		m := math.MaxInt32
		for _, r := range runes {
			if int(r) >= n && int(r) < m {
				m = int(r)
			}
		}
		if m-n > (math.MaxInt32-delta)/(h+1) {
			return "", false, errors.New("punycode encode overflow")
		}
		delta += (m - n) * (h + 1)
		n = m

		for _, r := range runes {
			if int(r) < n {
				delta++
				if delta == 0 {
					return "", false, errors.New("punycode delta overflow")
				}
			}
			if int(r) == n {
				q := delta
				for k := punyBase; ; k += punyBase {
					t := k - bias
					if t < punyTMin {
						t = punyTMin
					} else if t > punyTMax {
						t = punyTMax
					}
					if q < t {
						break
					}
					output = append(output, encodeDigit(t+((q-t)%(punyBase-t))))
					q = (q - t) / (punyBase - t)
				}
				output = append(output, encodeDigit(q))
				bias = adaptBias(delta, h+1, h == b)
				delta = 0
				h++
			}
		}
		delta++
		n++
	}

	return "xn--" + string(output), true, nil
}

func detectScript(r rune) string {
	switch {
	case unicode.Is(unicode.Latin, r):
		return "Latin"
	case unicode.Is(unicode.Cyrillic, r):
		return "Cyrillic"
	case unicode.Is(unicode.Greek, r):
		return "Greek"
	case unicode.Is(unicode.Arabic, r):
		return "Arabic"
	case unicode.Is(unicode.Hebrew, r):
		return "Hebrew"
	case unicode.Is(unicode.Han, r):
		return "Han"
	case unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r):
		return "Kana"
	case unicode.Is(unicode.Devanagari, r):
		return "Devanagari"
	case unicode.Is(unicode.Bengali, r):
		return "Bengali"
	case unicode.Is(unicode.Armenian, r):
		return "Armenian"
	case unicode.Is(unicode.Cherokee, r):
		return "Cherokee"
	case unicode.IsLetter(r):
		return "Other"
	default:
		return ""
	}
}

func isInvisibleOrBidi(r rune) bool {
	switch r {
	case '\u00AD', '\u200B', '\u200C', '\u200D', '\u200E', '\u200F',
		'\u202A', '\u202B', '\u202C', '\u202D', '\u202E',
		'\u2066', '\u2067', '\u2068', '\u2069', '\uFEFF':
		return true
	}
	return false
}

func isBenignScriptPair(scripts map[string]bool) bool {
	// Japanese domains legitimately mix Han + Kana (and occasionally Latin)
	if len(scripts) == 2 && scripts["Han"] && scripts["Kana"] {
		return true
	}
	return false
}

// AnalyzeDomainIDN decodes Punycode / encodes Unicode and evaluates IDN Homograph attack risk.
func AnalyzeDomainIDN(rawHost string) IDNInfo {
	normalized := strings.TrimSpace(strings.ToLower(rawHost))
	normalized = strings.NewReplacer("。", ".", "．", ".", "｡", ".").Replace(normalized)
	normalized = strings.TrimSuffix(normalized, ".")

	labels := strings.Split(normalized, ".")
	punyLabels := make([]string, 0, len(labels))
	uniLabels := make([]string, 0, len(labels))
	skelLabels := make([]string, 0, len(labels))

	allScripts := make(map[string]bool)
	confusableSet := make(map[string]bool)
	confusableList := make([]string, 0)

	isIDN := false
	mixedScripts := false
	hasInvisible := false
	malformedPuny := false
	wholeScriptConfusable := false

	for _, rawLabel := range labels {
		if rawLabel == "" {
			continue
		}
		var asciiLabel, uniLabel string

		if strings.HasPrefix(rawLabel, "xn--") {
			isIDN = true
			asciiLabel = rawLabel
			decoded, err := PunycodeDecodeLabel(rawLabel[4:])
			if err != nil {
				malformedPuny = true
				uniLabel = rawLabel
			} else {
				uniLabel = decoded
			}
		} else {
			encoded, nonASCII, err := PunycodeEncodeLabel(rawLabel)
			if err != nil {
				malformedPuny = true
				asciiLabel = rawLabel
				uniLabel = rawLabel
			} else if nonASCII {
				isIDN = true
				asciiLabel = encoded
				uniLabel = rawLabel
			} else {
				asciiLabel = rawLabel
				uniLabel = rawLabel
			}
		}

		labelScripts := make(map[string]bool)
		var skelBuilder strings.Builder
		nonASCIILetters := 0
		confusableLetters := 0

		for _, r := range uniLabel {
			lr := unicode.ToLower(r)
			if isInvisibleOrBidi(lr) {
				hasInvisible = true
				continue
			}

			sc := detectScript(lr)
			if sc != "" {
				labelScripts[sc] = true
				allScripts[sc] = true
			}

			if lr < 0x80 {
				skelBuilder.WriteRune(lr)
				continue
			}

			if unicode.IsLetter(lr) {
				nonASCIILetters++
			}
			if mapped, ok := confusableMap[lr]; ok {
				confusableLetters++
				skelBuilder.WriteRune(mapped)
				entry := fmt.Sprintf("'%c' (U+%04X %s -> '%c')", lr, lr, sc, mapped)
				if !confusableSet[entry] && len(confusableList) < 6 {
					confusableSet[entry] = true
					confusableList = append(confusableList, entry)
				}
			} else {
				skelBuilder.WriteRune(lr)
			}
		}

		if len(labelScripts) > 1 && !isBenignScriptPair(labelScripts) {
			mixedScripts = true
		}
		// Whole-script confusable: every non-ASCII letter in this label mimics a Latin letter (e.g. Cyrillic "аррӏе")
		if nonASCIILetters > 0 && confusableLetters == nonASCIILetters {
			wholeScriptConfusable = true
		}

		punyLabels = append(punyLabels, asciiLabel)
		uniLabels = append(uniLabels, uniLabel)
		skelLabels = append(skelLabels, skelBuilder.String())
	}

	scripts := make([]string, 0, len(allScripts))
	for s := range allScripts {
		scripts = append(scripts, s)
	}
	sort.Strings(scripts)

	punycodeHost := strings.Join(punyLabels, ".")
	unicodeHost := strings.Join(uniLabels, ".")
	skeletonHost := strings.Join(skelLabels, ".")

	impersonated := ""
	if isIDN && len(skelLabels) > 1 {
		// Check non-TLD labels for impersonated high-value brands
		for _, lbl := range skelLabels[:len(skelLabels)-1] {
			if protectedBrands[lbl] {
				impersonated = lbl
				break
			}
		}
	}

	info := IDNInfo{
		IsIDN:             isIDN,
		Punycode:          punycodeHost,
		Unicode:           unicodeHost,
		Skeleton:          skeletonHost,
		Scripts:           scripts,
		MixedScripts:      mixedScripts,
		ConfusableChars:   confusableList,
		ImpersonatedBrand: impersonated,
	}

	switch {
	case !isIDN && !hasInvisible:
		info.Verdict = "CLEAN_ASCII"
		info.RiskLevel = "SAFE"
		info.Reason = "Pure ASCII domain. No IDN homograph or Punycode spoofing detected."
	case hasInvisible:
		info.Verdict = "SPOOFED_HOMOGRAPH"
		info.RiskLevel = "CRITICAL"
		info.Reason = "Invisible zero-width or BiDi override control characters detected in hostname."
	case malformedPuny:
		info.Verdict = "SUSPICIOUS_IDN"
		info.RiskLevel = "WARNING"
		info.Reason = "Malformed Punycode (xn--) sequence could not be safely decoded."
	case mixedScripts:
		info.Verdict = "SPOOFED_HOMOGRAPH"
		info.RiskLevel = "CRITICAL"
		info.Reason = fmt.Sprintf("Mixed-script homograph attack detected (%s) decoding to '%s' (looks like '%s').", strings.Join(scripts, " + "), unicodeHost, skeletonHost)
	case wholeScriptConfusable && impersonated != "":
		info.Verdict = "SPOOFED_HOMOGRAPH"
		info.RiskLevel = "CRITICAL"
		info.Reason = fmt.Sprintf("Whole-script homograph spoofing brand '%s' via Punycode '%s' -> '%s'.", impersonated, punycodeHost, unicodeHost)
	case wholeScriptConfusable || len(confusableList) > 0:
		info.Verdict = "SUSPICIOUS_IDN"
		info.RiskLevel = "WARNING"
		info.Reason = fmt.Sprintf("IDN contains Latin lookalike characters (%s) mimicking '%s'.", strings.Join(confusableList, ", "), skeletonHost)
	default:
		info.Verdict = "LEGITIMATE_IDN"
		info.RiskLevel = "LOW"
		info.Reason = fmt.Sprintf("Single-script Internationalized Domain Name (%s) decoded from '%s' to '%s' with no Latin lookalikes.", strings.Join(scripts, ", "), punycodeHost, unicodeHost)
	}

	return info
}
