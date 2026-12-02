//go:build !windows

package github

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
)

type platformTransport struct {
	httpClient *http.Client
}

func newPlatformTransport() platformTransport {
	return platformTransport{
		httpClient: &http.Client{
			Timeout: DefaultTimeout,
		},
	}
}

func (t *platformTransport) close() {
	if t.httpClient != nil {
		t.httpClient.CloseIdleConnections()
	}
}

func (t *platformTransport) do(ctx context.Context, method, fullURL, token string, body []byte) (*apiResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	var bodyReader io.Reader
	if len(body) > 0 {
		bodyReader = bytes.NewReader(body)
	}

	req, err := http.NewRequestWithContext(ctx, method, fullURL, bodyReader)
	if err != nil {
		return nil, fmt.Errorf("GitHub API isteği oluşturulamadı: %w", err)
	}

	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", APIVersion)
	req.Header.Set("User-Agent", "GitHub-Push-Manager-Go")
	if tok := strings.TrimSpace(token); tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}

	res, err := t.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("GitHub API'ye ulaşılamadı: %w", err)
	}
	defer res.Body.Close()

	limited := io.LimitReader(res.Body, maxResponseBytes+1)
	respBytes, err := io.ReadAll(limited)
	if err != nil {
		return nil, fmt.Errorf("yanıt gövdesi okunamadı: %w", err)
	}
	if len(respBytes) > maxResponseBytes {
		return nil, fmt.Errorf("GitHub API yanıtı güvenlik sınırını aştı")
	}

	return &apiResponse{
		StatusCode:         res.StatusCode,
		Body:               respBytes,
		RateLimitRemaining: res.Header.Get("x-ratelimit-remaining"),
		Link:               res.Header.Get("Link"),
	}, nil
}
