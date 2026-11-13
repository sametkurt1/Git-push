package github

import (
	"bytes"
	"context"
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

// NewClient initializes a new GitHub API Client.
func NewClient() *Client {
	return &Client{
		httpClient: &http.Client{Timeout: DefaultTimeout},
		baseURL:    APIBaseURL,
		repoCache:  make(map[string]repoCacheEntry),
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

func (c *Client) buildRequest(ctx context.Context, method, endpoint, token string, body io.Reader) (*http.Request, error) {
	reqURL := fmt.Sprintf("%s%s", c.getBaseURL(), endpoint)
	req, err := http.NewRequestWithContext(ctx, method, reqURL, body)
	if err != nil {
		return nil, fmt.Errorf("GitHub API isteği oluşturulamadı: %w", err)
	}

	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", APIVersion)
	req.Header.Set("User-Agent", "GitHub-Push-Manager-Go")

	tok := strings.TrimSpace(token)
	if tok != "" {
		req.Header.Set("Authorization", fmt.Sprintf("Bearer %s", tok))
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

	var data struct {
		Login             string `json:"login"`
		Name              string `json:"name"`
		Email             string `json:"email"`
		AvatarURL         string `json:"avatar_url"`
		HTMLURL           string `json:"html_url"`
		PublicRepos       int    `json:"public_repos"`
		TotalPrivateRepos int    `json:"total_private_repos"`
	}

	if err := json.NewDecoder(res.Body).Decode(&data); err != nil {
		return nil, fmt.Errorf("GitHub kullanıcı yanıtı ayrıştırılamadı: %w", err)
	}

	displayName := data.Name
	if displayName == "" {
		displayName = data.Login
	}

	return &models.GitHubUser{
		Login:             data.Login,
		Name:              displayName,
		Email:             data.Email,
		AvatarURL:         data.AvatarURL,
		HTMLURL:           data.HTMLURL,
		PublicRepos:       data.PublicRepos,
		TotalPrivateRepos: data.TotalPrivateRepos,
	}, nil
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
// Essential invariant: On rate limit or network error, exists is returned as nil ("unknown"), never false!
func (c *Client) CheckRepoExists(ctx context.Context, token, owner, repo string) *RepoCheckResult {
	cleanOwner := strings.TrimSpace(owner)
	cleanRepo := strings.TrimSpace(repo)
	if cleanOwner == "" || cleanRepo == "" {
		b := false
		return &RepoCheckResult{Exists: &b}
	}

	cacheKey := fmt.Sprintf("%s/%s", strings.ToLower(cleanOwner), strings.ToLower(cleanRepo))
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
		if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
			return &RepoCheckResult{
				Exists: nil,
				Error:  fmt.Sprintf("GitHub depo yanıtı ayrıştırılamadı: %v", err),
			}
		}

		t := true
		result := &RepoCheckResult{
			Exists:    &t,
			HTMLURL:   payload.HTMLURL,
			CloneURL:  payload.CloneURL,
			IsPrivate: payload.Private,
			IsEmpty:   payload.Size == 0,
		}
		c.cacheMu.Lock()
		c.repoCache[cacheKey] = repoCacheEntry{
			exists:    true,
			htmlURL:   payload.HTMLURL,
			cloneURL:  payload.CloneURL,
			isPrivate: payload.Private,
			isEmpty:   payload.Size == 0,
			expiresAt: time.Now().Add(repoCacheHitTTL),
		}
		c.cacheMu.Unlock()
		return result
	}

	if res.StatusCode == http.StatusNotFound {
		f := false
		c.cacheMu.Lock()
		c.repoCache[cacheKey] = repoCacheEntry{
			exists:    false,
			expiresAt: time.Now().Add(repoCacheMissTTL),
		}
		c.cacheMu.Unlock()
		return &RepoCheckResult{Exists: &f}
	}

	if res.StatusCode == http.StatusUnauthorized {
		return &RepoCheckResult{
			Exists: nil,
			Error:  "GitHub token geçersiz veya süresi dolmuş (401)",
		}
	}

	if res.StatusCode == http.StatusForbidden || res.StatusCode == http.StatusTooManyRequests {
		rem := res.Header.Get("x-ratelimit-remaining")
		return &RepoCheckResult{
			Exists: nil,
			Error:  fmt.Sprintf("GitHub API hız sınırı / yetki kısıtı (kalan: %s) - durum doğrulanamadı", rem),
		}
	}

	return &RepoCheckResult{
		Exists: nil,
		Error:  fmt.Sprintf("GitHub API HTTP %d yanıtı döndürdü", res.StatusCode),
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
		_ = json.NewDecoder(res.Body).Decode(&errData)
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

	var data struct {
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
		DefaultBranch string `json:"default_branch"`
	}

	if err := json.NewDecoder(res.Body).Decode(&data); err != nil {
		return nil, fmt.Errorf("GitHub depo oluşturma yanıtı ayrıştırılamadı: %w", err)
	}

	ownerLogin := data.Owner.Login
	if ownerLogin == "" && strings.Contains(data.FullName, "/") {
		ownerLogin = strings.SplitN(data.FullName, "/", 2)[0]
	}

	return &models.RemoteRepo{
		ID:            data.ID,
		Name:          data.Name,
		FullName:      data.FullName,
		Owner:         ownerLogin,
		HTMLURL:       data.HTMLURL,
		CloneURL:      data.CloneURL,
		SSHURL:        data.SSHURL,
		Private:       data.Private,
		DefaultBranch: data.DefaultBranch,
	}, nil
}

// ListUserRepos fetches all repositories owned by the user (both public and private),
// handling GitHub API pagination properly so no repositories are missed if the count exceeds 100.
func (c *Client) ListUserRepos(ctx context.Context, token string) ([]models.RemoteRepo, error) {
	if strings.TrimSpace(token) == "" {
		return nil, fmt.Errorf("GitHub token gereklidir")
	}

	reqCtx, cancel := ensureTimeout(ctx, PaginationTimeout)
	defer cancel()

	var allRepos []models.RemoteRepo
	page := 1
	perPage := 100

	for {
		pageRepos, hasNext, err := c.fetchUserReposPage(reqCtx, token, page, perPage)
		if err != nil {
			return nil, err
		}
		if len(pageRepos) == 0 {
			break
		}

		allRepos = append(allRepos, pageRepos...)

		if !hasNext || page >= maxPaginationPages {
			break
		}
		page++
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
		switch res.StatusCode {
		case http.StatusUnauthorized:
			return nil, false, fmt.Errorf("GitHub token geçersiz veya süresi dolmuş (401)")
		case http.StatusForbidden, http.StatusTooManyRequests:
			return nil, false, fmt.Errorf("GitHub API hız sınırı veya yetki hatası (HTTP %d)", res.StatusCode)
		default:
			return nil, false, fmt.Errorf("depolar listelenemedi (HTTP %d)", res.StatusCode)
		}
	}

	var rawList []struct {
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

	if err := json.NewDecoder(res.Body).Decode(&rawList); err != nil {
		return nil, false, fmt.Errorf("GitHub depo listesi ayrıştırılamadı: %w", err)
	}

	repos := make([]models.RemoteRepo, 0, len(rawList))
	for _, r := range rawList {
		ownerLogin := r.Owner.Login
		if ownerLogin == "" && strings.Contains(r.FullName, "/") {
			ownerLogin = strings.SplitN(r.FullName, "/", 2)[0]
		}
		repos = append(repos, models.RemoteRepo{
			ID:            r.ID,
			Name:          r.Name,
			FullName:      r.FullName,
			Owner:         ownerLogin,
			HTMLURL:       r.HTMLURL,
			CloneURL:      r.CloneURL,
			SSHURL:        r.SSHURL,
			Private:       r.Private,
			Fork:          r.Fork,
			DefaultBranch: r.DefaultBranch,
			Size:          r.Size,
		})
	}

	linkHeader := res.Header.Get("Link")
	hasNext := len(rawList) >= perPage && (linkHeader == "" || strings.Contains(linkHeader, `rel="next"`))
	return repos, hasNext, nil
}
