package github

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/samet/github-push-manager/pkg/models"
)

const (
	APIBaseURL         = "https://api.github.com"
	APIVersion         = "2022-11-28"
	DefaultTimeout     = 30 * time.Second
	PaginationTimeout  = 60 * time.Second
	repoCacheHitTTL    = 30 * time.Second
	repoCacheMissTTL   = 10 * time.Second
	maxPaginationPages = 100
	maxResponseBytes   = 10 << 20 // 10 MiB safety cap
)

// Client handles GitHub REST API interactions.
type Client struct {
	httpClient *http.Client
	baseMu     sync.RWMutex
	baseURL    string
	cacheMu    sync.RWMutex
	repoCache  map[string]repoCacheEntry
}

type repoCacheEntry struct {
	exists    bool
	htmlURL   string
	cloneURL  string
	isPrivate bool
	isEmpty   bool
	expiresAt time.Time
}

type ghRepoPayload struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	FullName string `json:"full_name"`
	Owner    struct {
		Login string `json:"login"`
	} `json:"owner"`
	HTMLURL       string `json:"html_url"`
	CloneURL      string `json:"clone_url"`
	SSHURL        string `json:"ssh_url"`
	Private       bool   `json:"private"`
	Fork          bool   `json:"fork"`
	DefaultBranch string `json:"default_branch"`
	Size          int    `json:"size"`
}

func (p ghRepoPayload) toRemoteRepo() models.RemoteRepo {
	ownerLogin := p.Owner.Login
	if ownerLogin == "" && strings.Contains(p.FullName, "/") {
		ownerLogin = strings.SplitN(p.FullName, "/", 2)[0]
	}
	return models.RemoteRepo{
		ID:            p.ID,
		Name:          p.Name,
		FullName:      p.FullName,
		Owner:         ownerLogin,
		HTMLURL:       p.HTMLURL,
		CloneURL:      p.CloneURL,
		SSHURL:        p.SSHURL,
		Private:       p.Private,
		Fork:          p.Fork,
		DefaultBranch: p.DefaultBranch,
		Size:          p.Size,
	}
}

// NewClient initializes a new GitHub API Client with connection pooling.
func NewClient() *Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConns = 20
	transport.MaxIdleConnsPerHost = 10
	transport.IdleConnTimeout = 90 * time.Second

	return &Client{
		httpClient: &http.Client{
			Timeout:   DefaultTimeout,
			Transport: transport,
		},
		baseURL:   APIBaseURL,
		repoCache: make(map[string]repoCacheEntry),
	}
}

// ClearCache flushes the in-memory repository cache.
func (c *Client) ClearCache() {
	c.cacheMu.Lock()
	defer c.cacheMu.Unlock()
	c.repoCache = make(map[string]repoCacheEntry)
}

// SetBaseURL overrides the GitHub API base URL (useful for testing).
func (c *Client) SetBaseURL(rawURL string) {
	c.baseMu.Lock()
	defer c.baseMu.Unlock()
	c.baseURL = strings.TrimRight(rawURL, "/")
}

func (c *Client) getBaseURL() string {
	c.baseMu.RLock()
	defer c.baseMu.RUnlock()
	return c.baseURL
}

func ensureTimeout(ctx context.Context, fallback time.Duration) (context.Context, context.CancelFunc) {
	if ctx == nil {
		ctx = context.Background()
	}
	if _, hasDeadline := ctx.Deadline(); hasDeadline {
		return ctx, func() {}
	}
	return context.WithTimeout(ctx, fallback)
}

func drainBody(r io.Reader) {
	_, _ = io.Copy(io.Discard, io.LimitReader(r, 64*1024))
}

func repoCacheKey(token, owner, repo string) string {
	tok := strings.TrimSpace(token)
	scope := "anon"
	if tok != "" {
		sum := sha256.Sum256([]byte(tok))
		scope = hex.EncodeToString(sum[:8])
	}
	return fmt.Sprintf("%s:%s/%s", scope, strings.ToLower(owner), strings.ToLower(repo))
}

func (c *Client) putCacheEntry(key string, entry repoCacheEntry) {
	c.cacheMu.Lock()
	defer c.cacheMu.Unlock()
	now := time.Now()
	if len(c.repoCache) > 256 {
		for k, v := range c.repoCache {
			if now.After(v.expiresAt) {
				delete(c.repoCache, k)
			}
		}
	}
	c.repoCache[key] = entry
}

func (c *Client) buildRequest(ctx context.Context, method, endpoint, token string, body io.Reader) (*http.Request, error) {
	reqURL := fmt.Sprintf("%s%s", c.getBaseURL(), endpoint)
	req, err := http.NewRequestWithContext(ctx, method, reqURL, body)
	if err != nil {
		return nil, fmt.Errorf("GitHub API isteği oluşturulamadı: %w", err)
	}

	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", APIVersion)
	req.Header.Set("User-Agent", "GitHub-Push-Manager-Go")

	if tok := strings.TrimSpace(token); tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	return req, nil
}

// VerifyToken validates the Personal Access Token against /user.
func (c *Client) VerifyToken(ctx context.Context, token string) (*models.GitHubUser, error) {
	if strings.TrimSpace(token) == "" {
		return nil, fmt.Errorf("GitHub token boş olamaz")
	}

	reqCtx, cancel := ensureTimeout(ctx, DefaultTimeout)
	defer cancel()

	req, err := c.buildRequest(reqCtx, http.MethodGet, "/user", token, nil)
	if err != nil {
		return nil, err
	}

	res, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("GitHub API'ye ulaşılamadı: %w", err)
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		drainBody(res.Body)
		switch res.StatusCode {
		case http.StatusUnauthorized:
			return nil, fmt.Errorf("geçersiz veya süresi dolmuş GitHub token (401)")
		case http.StatusForbidden, http.StatusTooManyRequests:
			if res.Header.Get("x-ratelimit-remaining") == "0" || res.StatusCode == http.StatusTooManyRequests {
				return nil, fmt.Errorf("GitHub API hız sınırına (rate limit) ulaşıldı; lütfen daha sonra tekrar deneyin")
			}
			return nil, fmt.Errorf("erişim reddedildi (403); token izinlerini kontrol edin")
		default:
			return nil, fmt.Errorf("GitHub API beklenmeyen yanıt döndürdü (HTTP %d)", res.StatusCode)
		}
	}

	var data models.GitHubUser
	if err := json.NewDecoder(io.LimitReader(res.Body, maxResponseBytes)).Decode(&data); err != nil {
		return nil, fmt.Errorf("GitHub kullanıcı yanıtı ayrıştırılamadı: %w", err)
	}

	if data.Name == "" {
		data.Name = data.Login
	}
	return &data, nil
}

// RepoCheckResult holds repo status on GitHub.
type RepoCheckResult struct {
	Exists    *bool  `json:"exists"` // nil = unknown/unverified (rate limit or network error)
	HTMLURL   string `json:"html_url,omitempty"`
	CloneURL  string `json:"clone_url,omitempty"`
	IsPrivate bool   `json:"is_private"`
	IsEmpty   bool   `json:"is_empty"`
	Error     string `json:"error,omitempty"`
}

// CheckRepoExists queries /repos/:owner/:repo.
// Essential invariant: On rate limit or network error, Exists is returned as nil ("unknown"), never false.
func (c *Client) CheckRepoExists(ctx context.Context, token, owner, repo string) *RepoCheckResult {
	cleanOwner := strings.TrimSpace(owner)
	cleanRepo := strings.TrimSpace(repo)
	if cleanOwner == "" || cleanRepo == "" {
		b := false
		return &RepoCheckResult{Exists: &b}
	}

	cacheKey := repoCacheKey(token, cleanOwner, cleanRepo)
	c.cacheMu.RLock()
	cached, ok := c.repoCache[cacheKey]
	c.cacheMu.RUnlock()
	if ok && time.Now().Before(cached.expiresAt) {
		existsCopy := cached.exists
		return &RepoCheckResult{
			Exists:    &existsCopy,
			HTMLURL:   cached.htmlURL,
			CloneURL:  cached.cloneURL,
			IsPrivate: cached.isPrivate,
			IsEmpty:   cached.isEmpty,
		}
	}

	reqCtx, cancel := ensureTimeout(ctx, DefaultTimeout)
	defer cancel()

	endpoint := fmt.Sprintf("/repos/%s/%s", url.PathEscape(cleanOwner), url.PathEscape(cleanRepo))
	req, err := c.buildRequest(reqCtx, http.MethodGet, endpoint, token, nil)
	if err != nil {
		return &RepoCheckResult{Exists: nil, Error: err.Error()}
	}

	res, err := c.httpClient.Do(req)
	if err != nil {
		return &RepoCheckResult{Exists: nil, Error: fmt.Sprintf("ağ hatası: %v", err)}
	}
	defer res.Body.Close()

	if res.StatusCode == http.StatusOK {
		var payload struct {
			HTMLURL  string `json:"html_url"`
			CloneURL string `json:"clone_url"`
			Private  bool   `json:"private"`
			Size     int    `json:"size"`
		}
		if err := json.NewDecoder(io.LimitReader(res.Body, maxResponseBytes)).Decode(&payload); err != nil {
			return &RepoCheckResult{
				Exists: nil,
				Error:  fmt.Sprintf("GitHub depo yanıtı ayrıştırılamadı: %v", err),
			}
		}

		t := true
		c.putCacheEntry(cacheKey, repoCacheEntry{
			exists:    true,
			htmlURL:   payload.HTMLURL,
			cloneURL:  payload.CloneURL,
			isPrivate: payload.Private,
			isEmpty:   payload.Size == 0,
			expiresAt: time.Now().Add(repoCacheHitTTL),
		})
		return &RepoCheckResult{
			Exists:    &t,
			HTMLURL:   payload.HTMLURL,
			CloneURL:  payload.CloneURL,
			IsPrivate: payload.Private,
			IsEmpty:   payload.Size == 0,
		}
	}

	drainBody(res.Body)

	switch res.StatusCode {
	case http.StatusNotFound:
		f := false
		c.putCacheEntry(cacheKey, repoCacheEntry{
			exists:    false,
			expiresAt: time.Now().Add(repoCacheMissTTL),
		})
		return &RepoCheckResult{Exists: &f}
	case http.StatusUnauthorized:
		return &RepoCheckResult{
			Exists: nil,
			Error:  "GitHub token geçersiz veya süresi dolmuş (401)",
		}
	case http.StatusForbidden, http.StatusTooManyRequests:
		rem := res.Header.Get("x-ratelimit-remaining")
		if rem != "" {
			return &RepoCheckResult{
				Exists: nil,
				Error:  fmt.Sprintf("GitHub API hız sınırı / yetki kısıtı (kalan: %s) - durum doğrulanamadı", rem),
			}
		}
		return &RepoCheckResult{
			Exists: nil,
			Error:  fmt.Sprintf("GitHub API hız sınırı / yetki kısıtı (HTTP %d) - durum doğrulanamadı", res.StatusCode),
		}
	default:
		return &RepoCheckResult{
			Exists: nil,
			Error:  fmt.Sprintf("GitHub API HTTP %d yanıtı döndürdü", res.StatusCode),
		}
	}
}

// CreateRepoRequest encapsulates repo creation parameters.
type CreateRepoRequest struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Private     bool   `json:"private"`
	AutoInit    bool   `json:"auto_init"`
}

// CreateRepository creates a new repository on the authenticated user's account.
func (c *Client) CreateRepository(ctx context.Context, token string, req CreateRepoRequest) (*models.RemoteRepo, error) {
	if strings.TrimSpace(token) == "" {
		return nil, fmt.Errorf("GitHub deposu oluşturmak için token gereklidir")
	}

	bodyBytes, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("depo oluşturma isteği hazırlanamadı: %w", err)
	}

	reqCtx, cancel := ensureTimeout(ctx, DefaultTimeout)
	defer cancel()

	httpReq, err := c.buildRequest(reqCtx, http.MethodPost, "/user/repos", token, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, err
	}

	res, err := c.httpClient.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("GitHub API'ye bağlanılamadı: %w", err)
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusCreated {
		var errData struct {
			Message string `json:"message"`
			Errors  []struct {
				Message string `json:"message"`
			} `json:"errors"`
		}
		_ = json.NewDecoder(io.LimitReader(res.Body, 64*1024)).Decode(&errData)
		detail := errData.Message
		if len(errData.Errors) > 0 && errData.Errors[0].Message != "" {
			detail = errData.Errors[0].Message
		}
		switch res.StatusCode {
		case http.StatusUnauthorized:
			return nil, fmt.Errorf("GitHub token geçersiz veya süresi dolmuş (401)")
		case http.StatusForbidden:
			return nil, fmt.Errorf("depo oluşturma yetkisi reddedildi (403); token 'repo' iznine sahip olmayabilir (%s)", detail)
		case http.StatusUnprocessableEntity:
			return nil, fmt.Errorf("depo zaten mevcut veya geçersiz ad (%s)", detail)
		default:
			return nil, fmt.Errorf("depo oluşturulamadı (HTTP %d): %s", res.StatusCode, detail)
		}
	}

	var data ghRepoPayload
	if err := json.NewDecoder(io.LimitReader(res.Body, maxResponseBytes)).Decode(&data); err != nil {
		return nil, fmt.Errorf("GitHub depo oluşturma yanıtı ayrıştırılamadı: %w", err)
	}

	repo := data.toRemoteRepo()
	if repo.Owner != "" && repo.Name != "" {
		c.putCacheEntry(repoCacheKey(token, repo.Owner, repo.Name), repoCacheEntry{
			exists:    true,
			htmlURL:   repo.HTMLURL,
			cloneURL:  repo.CloneURL,
			isPrivate: repo.Private,
			isEmpty:   !req.AutoInit,
			expiresAt: time.Now().Add(repoCacheHitTTL),
		})
	}
	return &repo, nil
}

// ListUserRepos fetches all repositories owned by the user (both public and private),
// handling GitHub API pagination so no repositories are missed when count exceeds 100.
func (c *Client) ListUserRepos(ctx context.Context, token string) ([]models.RemoteRepo, error) {
	if strings.TrimSpace(token) == "" {
		return nil, fmt.Errorf("GitHub token gereklidir")
	}

	reqCtx, cancel := ensureTimeout(ctx, PaginationTimeout)
	defer cancel()

	var allRepos []models.RemoteRepo
	const perPage = 100

	for page := 1; page <= maxPaginationPages; page++ {
		pageRepos, hasNext, err := c.fetchUserReposPage(reqCtx, token, page, perPage)
		if err != nil {
			return nil, err
		}
		if len(pageRepos) == 0 {
			break
		}
		allRepos = append(allRepos, pageRepos...)
		if !hasNext {
			break
		}
	}

	return allRepos, nil
}

func (c *Client) fetchUserReposPage(ctx context.Context, token string, page, perPage int) ([]models.RemoteRepo, bool, error) {
	endpoint := fmt.Sprintf("/user/repos?per_page=%d&page=%d&affiliation=owner&sort=updated", perPage, page)
	req, err := c.buildRequest(ctx, http.MethodGet, endpoint, token, nil)
	if err != nil {
		return nil, false, err
	}

	res, err := c.httpClient.Do(req)
	if err != nil {
		return nil, false, fmt.Errorf("GitHub depoları alınamadı: %w", err)
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		drainBody(res.Body)
		switch res.StatusCode {
		case http.StatusUnauthorized:
			return nil, false, fmt.Errorf("GitHub token geçersiz veya süresi dolmuş (401)")
		case http.StatusForbidden, http.StatusTooManyRequests:
			if res.Header.Get("x-ratelimit-remaining") == "0" || res.StatusCode == http.StatusTooManyRequests {
				return nil, false, fmt.Errorf("GitHub API hız sınırına (rate limit) ulaşıldı (HTTP %d)", res.StatusCode)
			}
			return nil, false, fmt.Errorf("GitHub API yetki hatası (HTTP %d)", res.StatusCode)
		default:
			return nil, false, fmt.Errorf("depolar listelenemedi (HTTP %d)", res.StatusCode)
		}
	}

	var rawList []ghRepoPayload
	if err := json.NewDecoder(io.LimitReader(res.Body, maxResponseBytes)).Decode(&rawList); err != nil {
		return nil, false, fmt.Errorf("GitHub depo listesi ayrıştırılamadı: %w", err)
	}

	repos := make([]models.RemoteRepo, 0, len(rawList))
	for _, r := range rawList {
		repos = append(repos, r.toRemoteRepo())
	}

	linkHeader := res.Header.Get("Link")
	hasNext := len(rawList) >= perPage && (linkHeader == "" || strings.Contains(linkHeader, `rel="next"`))
	return repos, hasNext, nil
}
