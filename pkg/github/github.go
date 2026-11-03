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
	APIBaseURL     = "https://api.github.com"
	APIVersion     = "2022-11-28"
	DefaultTimeout = 20 * time.Second
)

// Client handles GitHub REST API interactions.
type Client struct {
	httpClient *http.Client
	baseURL    string
	cacheMu    sync.RWMutex
	repoCache  map[string]repoCacheEntry
}

type repoCacheEntry struct {
	exists    *bool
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
func (c *Client) SetBaseURL(url string) {
	c.baseURL = strings.TrimRight(url, "/")
}

func (c *Client) buildRequest(ctx context.Context, method, endpoint, token string, body io.Reader) (*http.Request, error) {
	reqURL := fmt.Sprintf("%s%s", c.baseURL, endpoint)
	req, err := http.NewRequestWithContext(ctx, method, reqURL, body)
	if err != nil {
		return nil, err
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
		return nil, fmt.Errorf("GitHub token cannot be empty")
	}

	req, err := c.buildRequest(ctx, http.MethodGet, "/user", token, nil)
	if err != nil {
		return nil, err
	}

	res, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to reach GitHub API: %w", err)
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		if res.StatusCode == http.StatusUnauthorized {
			return nil, fmt.Errorf("invalid or expired GitHub token")
		}
		if res.StatusCode == http.StatusForbidden {
			if res.Header.Get("x-ratelimit-remaining") == "0" {
				return nil, fmt.Errorf("GitHub API rate limit exceeded")
			}
			return nil, fmt.Errorf("access forbidden (403); check token permissions")
		}
		return nil, fmt.Errorf("GitHub API returned status %d", res.StatusCode)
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
		return nil, fmt.Errorf("failed to decode user response: %w", err)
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
		return &RepoCheckResult{
			Exists:    cached.exists,
			HTMLURL:   cached.htmlURL,
			CloneURL:  cached.cloneURL,
			IsPrivate: cached.isPrivate,
			IsEmpty:   cached.isEmpty,
		}
	}

	endpoint := fmt.Sprintf("/repos/%s/%s", url.PathEscape(cleanOwner), url.PathEscape(cleanRepo))
	req, err := c.buildRequest(ctx, http.MethodGet, endpoint, token, nil)
	if err != nil {
		return &RepoCheckResult{Exists: nil, Error: err.Error()}
	}

	res, err := c.httpClient.Do(req)
	if err != nil {
		return &RepoCheckResult{Exists: nil, Error: fmt.Sprintf("network error: %v", err)}
	}
	defer res.Body.Close()

	if res.StatusCode == http.StatusOK {
		var payload struct {
			HTMLURL  string `json:"html_url"`
			CloneURL string `json:"clone_url"`
			Private  bool   `json:"private"`
			Size     int    `json:"size"`
		}
		if err := json.NewDecoder(res.Body).Decode(&payload); err == nil {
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
				exists:    &t,
				htmlURL:   payload.HTMLURL,
				cloneURL:  payload.CloneURL,
				isPrivate: payload.Private,
				isEmpty:   payload.Size == 0,
				expiresAt: time.Now().Add(30 * time.Second),
			}
			c.cacheMu.Unlock()
			return result
		}
	}

	if res.StatusCode == http.StatusNotFound {
		f := false
		c.cacheMu.Lock()
		c.repoCache[cacheKey] = repoCacheEntry{
			exists:    &f,
			expiresAt: time.Now().Add(10 * time.Second),
		}
		c.cacheMu.Unlock()
		return &RepoCheckResult{Exists: &f}
	}

	// Rate limit or forbidden
	if res.StatusCode == http.StatusForbidden || res.StatusCode == 429 {
		rem := res.Header.Get("x-ratelimit-remaining")
		return &RepoCheckResult{
			Exists: nil,
			Error:  fmt.Sprintf("GitHub API rate limited (remaining: %s) - status unverified", rem),
		}
	}

	return &RepoCheckResult{
		Exists: nil,
		Error:  fmt.Sprintf("GitHub returned HTTP status %d", res.StatusCode),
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
		return nil, fmt.Errorf("GitHub token is required to create a repository")
	}

	bodyBytes, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}

	httpReq, err := c.buildRequest(ctx, http.MethodPost, "/user/repos", token, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, err
	}

	res, err := c.httpClient.Do(httpReq)
	if err != nil {
		return nil, fmt.Errorf("failed to contact GitHub API: %w", err)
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
		if len(errData.Errors) > 0 {
			detail = errData.Errors[0].Message
		}
		if res.StatusCode == 422 {
			return nil, fmt.Errorf("repository already exists or invalid name: %s", detail)
		}
		return nil, fmt.Errorf("create repository failed (%d): %s", res.StatusCode, detail)
	}

	var data struct {
		ID            int64  `json:"id"`
		Name          string `json:"name"`
		FullName      string `json:"full_name"`
		HTMLURL       string `json:"html_url"`
		CloneURL      string `json:"clone_url"`
		SSHURL        string `json:"ssh_url"`
		Private       bool   `json:"private"`
		DefaultBranch string `json:"default_branch"`
	}

	if err := json.NewDecoder(res.Body).Decode(&data); err != nil {
		return nil, err
	}

	return &models.RemoteRepo{
		ID:            data.ID,
		Name:          data.Name,
		FullName:      data.FullName,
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
		return nil, fmt.Errorf("token required")
	}

	var allRepos []models.RemoteRepo
	page := 1
	perPage := 100

	for {
		endpoint := fmt.Sprintf("/user/repos?per_page=%d&page=%d&affiliation=owner&sort=updated", perPage, page)
		req, err := c.buildRequest(ctx, http.MethodGet, endpoint, token, nil)
		if err != nil {
			return nil, err
		}

		res, err := c.httpClient.Do(req)
		if err != nil {
			return nil, err
		}

		if res.StatusCode != http.StatusOK {
			res.Body.Close()
			return nil, fmt.Errorf("failed to list repos (status %d)", res.StatusCode)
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

		decodeErr := json.NewDecoder(res.Body).Decode(&rawList)
		linkHeader := res.Header.Get("Link")
		res.Body.Close()

		if decodeErr != nil {
			return nil, decodeErr
		}

		if len(rawList) == 0 {
			break
		}

		for _, r := range rawList {
			ownerLogin := r.Owner.Login
			if ownerLogin == "" && strings.Contains(r.FullName, "/") {
				parts := strings.Split(r.FullName, "/")
				ownerLogin = parts[0]
			}
			allRepos = append(allRepos, models.RemoteRepo{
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

		// Termination check:
		// 1. If returned fewer items than perPage, reached the last page.
		// 2. If Link header present and doesn't contain rel="next", reached the end.
		// 3. Safety cap at page 100 (10,000 repos).
		if len(rawList) < perPage {
			break
		}
		if linkHeader != "" && !strings.Contains(linkHeader, `rel="next"`) {
			break
		}
		if page >= 100 {
			break
		}
		page++
	}

	return allRepos, nil
}

// CreateRelease creates a release in the specified repository.
func (c *Client) CreateRelease(ctx context.Context, token string, opts models.CreateReleaseOptions) (*models.Release, error) {
	if strings.TrimSpace(token) == "" {
		return nil, fmt.Errorf("token required")
	}

	owner := strings.TrimSpace(opts.Owner)
	repo := strings.TrimSpace(opts.Repo)
	if owner == "" || repo == "" {
		return nil, fmt.Errorf("owner and repo are required")
	}

	bodyMap := map[string]interface{}{
		"tag_name":               opts.TagName,
		"target_commitish":       opts.TargetCommitish,
		"name":                   opts.Name,
		"body":                   opts.Body,
		"draft":                  opts.Draft,
		"prerelease":             opts.Prerelease,
		"generate_release_notes": opts.GenerateReleaseNotes,
	}

	b, err := json.Marshal(bodyMap)
	if err != nil {
		return nil, err
	}

	endpoint := fmt.Sprintf("/repos/%s/%s/releases", url.PathEscape(owner), url.PathEscape(repo))
	req, err := c.buildRequest(ctx, http.MethodPost, endpoint, token, bytes.NewReader(b))
	if err != nil {
		return nil, err
	}

	res, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusCreated {
		return nil, fmt.Errorf("create release failed with status %d", res.StatusCode)
	}

	var rel models.Release
	if err := json.NewDecoder(res.Body).Decode(&rel); err != nil {
		return nil, err
	}
	return &rel, nil
}

// ListReleases gets recent releases for a repository.
func (c *Client) ListReleases(ctx context.Context, token, owner, repo string) ([]models.Release, error) {
	endpoint := fmt.Sprintf("/repos/%s/%s/releases?per_page=20", url.PathEscape(owner), url.PathEscape(repo))
	req, err := c.buildRequest(ctx, http.MethodGet, endpoint, token, nil)
	if err != nil {
		return nil, err
	}

	res, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("failed to fetch releases (status %d)", res.StatusCode)
	}

	var releases []models.Release
	if err := json.NewDecoder(res.Body).Decode(&releases); err != nil {
		return nil, err
	}

	return releases, nil
}
