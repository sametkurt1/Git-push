package github

import (
	"context"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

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

// Client handles GitHub REST API interactions using native WinHTTP on Windows and net/http on Linux/other OSes.
type Client struct {
	transport platformTransport

	baseMu    sync.RWMutex
	baseURL   string
	cacheMu   sync.RWMutex
	repoCache map[string]repoCacheEntry
}

type repoCacheEntry struct {
	exists        bool
	htmlURL       string
	cloneURL      string
	defaultBranch string
	isPrivate     bool
	isEmpty       bool
	expiresAt     time.Time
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

type apiResponse struct {
	StatusCode         int
	Body               []byte
	RateLimitRemaining string
	Link               string
}

// NewClient initializes a new cross-platform GitHub API Client.
func NewClient() *Client {
	return &Client{
		transport: newPlatformTransport(),
		baseURL:   APIBaseURL,
		repoCache: make(map[string]repoCacheEntry),
	}
}

// Close releases underlying transport resources.
func (c *Client) Close() {
	c.transport.close()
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

func sanitizeToken(raw string) string {
	var sb strings.Builder
	sb.Grow(len(raw))
	for _, r := range raw {
		if r == 0 || unicode.IsControl(r) || unicode.IsSpace(r) ||
			r == '\uFEFF' || r == '\u200B' || r == '\u200C' || r == '\u200D' {
			continue
		}
		sb.WriteRune(r)
	}
	return sb.String()
}

func repoCacheKey(token, owner, repo string) string {
	tok := sanitizeToken(token)
	scope := "anon"
	if tok != "" {
		h := fnv.New64a()
		_, _ = h.Write([]byte(tok))
		scope = strconv.FormatUint(h.Sum64(), 16)
	}
	return fmt.Sprintf("%s:%s/%s", scope, strings.ToLower(owner), strings.ToLower(repo))
}

func (c *Client) putCacheEntry(key string, entry repoCacheEntry) {
	c.cacheMu.Lock()
	defer c.cacheMu.Unlock()
	if len(c.repoCache) > 256 {
		now := time.Now()
		for k, v := range c.repoCache {
			if now.After(v.expiresAt) {
				delete(c.repoCache, k)
			}
		}
	}
	c.repoCache[key] = entry
}

func (c *Client) doRequest(ctx context.Context, method, endpoint, token string, body []byte) (*apiResponse, error) {
	return c.transport.do(ctx, method, c.getBaseURL()+endpoint, sanitizeToken(token), body)
}

// VerifyToken validates the Personal Access Token against /user.
func (c *Client) VerifyToken(ctx context.Context, token string) (*models.GitHubUser, error) {
	cleanToken := sanitizeToken(token)
	if cleanToken == "" {
		return nil, fmt.Errorf("GitHub token boş olamaz")
	}

	reqCtx, cancel := ensureTimeout(ctx, DefaultTimeout)
	defer cancel()

	res, err := c.doRequest(reqCtx, "GET", "/user", cleanToken, nil)
	if err != nil {
		return nil, err
	}

	if res.StatusCode != 200 {
		switch res.StatusCode {
		case 401:
			return nil, fmt.Errorf("geçersiz veya süresi dolmuş GitHub token (401)")
		case 403, 429:
			if res.RateLimitRemaining == "0" || res.StatusCode == 429 {
				return nil, fmt.Errorf("GitHub API hız sınırına (rate limit) ulaşıldı; lütfen daha sonra tekrar deneyin")
			}
			return nil, fmt.Errorf("erişim reddedildi (403); token izinlerini kontrol edin")
		default:
			return nil, fmt.Errorf("GitHub API beklenmeyen yanıt döndürdü (HTTP %d)", res.StatusCode)
		}
	}

	var data models.GitHubUser
	if err := json.Unmarshal(res.Body, &data); err != nil {
		return nil, fmt.Errorf("GitHub kullanıcı yanıtı ayrıştırılamadı: %w", err)
	}
	if data.Name == "" {
		data.Name = data.Login
	}
	return &data, nil
}

// RepoCheckResult holds repo status on GitHub.
type RepoCheckResult struct {
	Exists        *bool  `json:"exists"` // nil = unknown/unverified (rate limit or network error)
	HTMLURL       string `json:"html_url,omitempty"`
	CloneURL      string `json:"clone_url,omitempty"`
	DefaultBranch string `json:"default_branch,omitempty"`
	IsPrivate     bool   `json:"is_private"`
	IsEmpty       bool   `json:"is_empty"`
	Error         string `json:"error,omitempty"`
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
			Exists:        &existsCopy,
			HTMLURL:       cached.htmlURL,
			CloneURL:      cached.cloneURL,
			DefaultBranch: cached.defaultBranch,
			IsPrivate:     cached.isPrivate,
			IsEmpty:       cached.isEmpty,
		}
	}

	reqCtx, cancel := ensureTimeout(ctx, DefaultTimeout)
	defer cancel()

	endpoint := fmt.Sprintf("/repos/%s/%s", url.PathEscape(cleanOwner), url.PathEscape(cleanRepo))
	res, err := c.doRequest(reqCtx, "GET", endpoint, token, nil)
	if err != nil {
		return &RepoCheckResult{Exists: nil, Error: fmt.Sprintf("ağ hatası: %v", err)}
	}

	switch res.StatusCode {
	case 200:
		var payload struct {
			HTMLURL       string `json:"html_url"`
			CloneURL      string `json:"clone_url"`
			DefaultBranch string `json:"default_branch"`
			Private       bool   `json:"private"`
			Size          int    `json:"size"`
		}
		if err := json.Unmarshal(res.Body, &payload); err != nil {
			return &RepoCheckResult{Exists: nil, Error: fmt.Sprintf("GitHub depo yanıtı ayrıştırılamadı: %v", err)}
		}
		t := true
		c.putCacheEntry(cacheKey, repoCacheEntry{
			exists:        true,
			htmlURL:       payload.HTMLURL,
			cloneURL:      payload.CloneURL,
			defaultBranch: payload.DefaultBranch,
			isPrivate:     payload.Private,
			isEmpty:       payload.Size == 0,
			expiresAt:     time.Now().Add(repoCacheHitTTL),
		})
		return &RepoCheckResult{
			Exists:        &t,
			HTMLURL:       payload.HTMLURL,
			CloneURL:      payload.CloneURL,
			DefaultBranch: payload.DefaultBranch,
			IsPrivate:     payload.Private,
			IsEmpty:       payload.Size == 0,
		}
	case 404:
		f := false
		c.putCacheEntry(cacheKey, repoCacheEntry{
			exists:    false,
			expiresAt: time.Now().Add(repoCacheMissTTL),
		})
		return &RepoCheckResult{Exists: &f}
	case 401:
		return &RepoCheckResult{Exists: nil, Error: "GitHub token geçersiz veya süresi dolmuş (401)"}
	case 403, 429:
		if res.RateLimitRemaining != "" {
			return &RepoCheckResult{
				Exists: nil,
				Error:  fmt.Sprintf("GitHub API hız sınırı / yetki kısıtı (kalan: %s) - durum doğrulanamadı", res.RateLimitRemaining),
			}
		}
		return &RepoCheckResult{
			Exists: nil,
			Error:  fmt.Sprintf("GitHub API hız sınırı / yetki kısıtı (HTTP %d) - durum doğrulanamadı", res.StatusCode),
		}
	default:
		return &RepoCheckResult{Exists: nil, Error: fmt.Sprintf("GitHub API HTTP %d yanıtı döndürdü", res.StatusCode)}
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
	cleanToken := sanitizeToken(token)
	if cleanToken == "" {
		return nil, fmt.Errorf("GitHub deposu oluşturmak için token gereklidir")
	}

	bodyBytes, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("depo oluşturma isteği hazırlanamadı: %w", err)
	}

	reqCtx, cancel := ensureTimeout(ctx, DefaultTimeout)
	defer cancel()

	res, err := c.doRequest(reqCtx, "POST", "/user/repos", cleanToken, bodyBytes)
	if err != nil {
		return nil, fmt.Errorf("GitHub API'ye bağlanılamadı: %w", err)
	}

	if res.StatusCode != 201 {
		var errData struct {
			Message string `json:"message"`
			Errors  []struct {
				Message string `json:"message"`
			} `json:"errors"`
		}
		_ = json.Unmarshal(res.Body, &errData)
		detail := errData.Message
		if len(errData.Errors) > 0 && errData.Errors[0].Message != "" {
			detail = errData.Errors[0].Message
		}
		switch res.StatusCode {
		case 401:
			return nil, fmt.Errorf("GitHub token geçersiz veya süresi dolmuş (401)")
		case 403:
			return nil, fmt.Errorf("depo oluşturma yetkisi reddedildi (403); token 'repo' iznine sahip olmayabilir (%s)", detail)
		case 422:
			return nil, fmt.Errorf("depo zaten mevcut veya geçersiz ad (%s)", detail)
		default:
			return nil, fmt.Errorf("depo oluşturulamadı (HTTP %d): %s", res.StatusCode, detail)
		}
	}

	var data ghRepoPayload
	if err := json.Unmarshal(res.Body, &data); err != nil {
		return nil, fmt.Errorf("GitHub depo oluşturma yanıtı ayrıştırılamadı: %w", err)
	}

	repo := data.toRemoteRepo()
	if repo.Owner != "" && repo.Name != "" {
		c.putCacheEntry(repoCacheKey(token, repo.Owner, repo.Name), repoCacheEntry{
			exists:        true,
			htmlURL:       repo.HTMLURL,
			cloneURL:      repo.CloneURL,
			defaultBranch: repo.DefaultBranch,
			isPrivate:     repo.Private,
			isEmpty:       !req.AutoInit,
			expiresAt:     time.Now().Add(repoCacheHitTTL),
		})
	}
	return &repo, nil
}

// ListUserRepos fetches all repositories owned by the user (both public and private),
// handling GitHub API pagination so no repositories are missed when count exceeds 100.
func (c *Client) ListUserRepos(ctx context.Context, token string) ([]models.RemoteRepo, error) {
	cleanToken := sanitizeToken(token)
	if cleanToken == "" {
		return nil, fmt.Errorf("GitHub token gereklidir")
	}

	reqCtx, cancel := ensureTimeout(ctx, PaginationTimeout)
	defer cancel()

	var allRepos []models.RemoteRepo
	const perPage = 100

	for page := 1; page <= maxPaginationPages; page++ {
		pageRepos, hasNext, err := c.fetchUserReposPage(reqCtx, cleanToken, page, perPage)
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
	res, err := c.doRequest(ctx, "GET", endpoint, token, nil)
	if err != nil {
		return nil, false, fmt.Errorf("GitHub depoları alınamadı: %w", err)
	}

	if res.StatusCode != 200 {
		switch res.StatusCode {
		case 401:
			return nil, false, fmt.Errorf("GitHub token geçersiz veya süresi dolmuş (401)")
		case 403, 429:
			if res.RateLimitRemaining == "0" || res.StatusCode == 429 {
				return nil, false, fmt.Errorf("GitHub API hız sınırına (rate limit) ulaşıldı (HTTP %d)", res.StatusCode)
			}
			return nil, false, fmt.Errorf("GitHub API yetki hatası (HTTP %d)", res.StatusCode)
		default:
			return nil, false, fmt.Errorf("depolar listelenemedi (HTTP %d)", res.StatusCode)
		}
	}

	var rawList []ghRepoPayload
	if err := json.Unmarshal(res.Body, &rawList); err != nil {
		return nil, false, fmt.Errorf("GitHub depo listesi ayrıştırılamadı: %w", err)
	}

	repos := make([]models.RemoteRepo, 0, len(rawList))
	for _, r := range rawList {
		repos = append(repos, r.toRemoteRepo())
	}

	hasNext := len(rawList) >= perPage && (res.Link == "" || strings.Contains(res.Link, `rel="next"`))
	return repos, hasNext, nil
}
