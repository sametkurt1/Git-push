//go:build windows

package github

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"net/url"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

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

	// WinHTTP Win32 constants
	winhttpAccessTypeDefaultProxy   = 0
	winhttpAccessTypeAutomaticProxy = 4
	winhttpFlagSecure               = 0x00800000
	winhttpAddReqFlagAdd            = 0x20000000
	winhttpAddReqFlagReplace        = 0x80000000
	winhttpQueryStatusCode          = 19
	winhttpQueryCustom              = 65535
	winhttpQueryFlagNumber          = 0x20000000
	winhttpOptionDecompression      = 118
	winhttpDecompressionFlagAll     = 0x00000003 // GZIP | DEFLATE
	errInsufficientBuffer           = syscall.Errno(122)
)

var (
	winhttpDLL              = syscall.NewLazyDLL("winhttp.dll")
	procWinHttpOpen         = winhttpDLL.NewProc("WinHttpOpen")
	procWinHttpConnect      = winhttpDLL.NewProc("WinHttpConnect")
	procWinHttpOpenRequest  = winhttpDLL.NewProc("WinHttpOpenRequest")
	procWinHttpSetOption    = winhttpDLL.NewProc("WinHttpSetOption")
	procWinHttpSetTimeouts  = winhttpDLL.NewProc("WinHttpSetTimeouts")
	procWinHttpAddHeaders   = winhttpDLL.NewProc("WinHttpAddRequestHeaders")
	procWinHttpSendRequest  = winhttpDLL.NewProc("WinHttpSendRequest")
	procWinHttpRecvResponse = winhttpDLL.NewProc("WinHttpReceiveResponse")
	procWinHttpQueryHeaders = winhttpDLL.NewProc("WinHttpQueryHeaders")
	procWinHttpQueryAvail   = winhttpDLL.NewProc("WinHttpQueryDataAvailable")
	procWinHttpReadData     = winhttpDLL.NewProc("WinHttpReadData")
	procWinHttpCloseHandle  = winhttpDLL.NewProc("WinHttpCloseHandle")
)

// Client handles GitHub REST API interactions via native Windows WinHTTP (Schannel TLS + system proxy).
type Client struct {
	sessionMu sync.Mutex
	hSession  uintptr

	baseMu    sync.RWMutex
	baseURL   string
	cacheMu   sync.RWMutex
	repoCache map[string]repoCacheEntry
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

type winHTTPResponse struct {
	StatusCode         int
	Body               []byte
	RateLimitRemaining string
	Link               string
}

// NewClient initializes a new native Windows GitHub API Client.
func NewClient() *Client {
	return &Client{
		baseURL:   APIBaseURL,
		repoCache: make(map[string]repoCacheEntry),
	}
}

// Close releases the underlying WinHTTP session handle.
func (c *Client) Close() {
	c.sessionMu.Lock()
	defer c.sessionMu.Unlock()
	if c.hSession != 0 {
		_, _, _ = procWinHttpCloseHandle.Call(c.hSession)
		c.hSession = 0
	}
}

func (c *Client) getSession() (uintptr, error) {
	c.sessionMu.Lock()
	defer c.sessionMu.Unlock()
	if c.hSession != 0 {
		return c.hSession, nil
	}

	agent, err := syscall.UTF16PtrFromString("GitHub-Push-Manager-Go")
	if err != nil {
		return 0, err
	}

	h, _, callErr := procWinHttpOpen.Call(
		uintptr(unsafe.Pointer(agent)),
		winhttpAccessTypeAutomaticProxy,
		0, 0, 0,
	)
	if h == 0 {
		h, _, callErr = procWinHttpOpen.Call(
			uintptr(unsafe.Pointer(agent)),
			winhttpAccessTypeDefaultProxy,
			0, 0, 0,
		)
	}
	if h == 0 {
		return 0, fmt.Errorf("WinHTTP oturumu başlatılamadı: %w", callErr)
	}

	decomp := uint32(winhttpDecompressionFlagAll)
	_, _, _ = procWinHttpSetOption.Call(
		h,
		winhttpOptionDecompression,
		uintptr(unsafe.Pointer(&decomp)),
		uintptr(unsafe.Sizeof(decomp)),
	)

	c.hSession = h
	return h, nil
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

func repoCacheKey(token, owner, repo string) string {
	tok := strings.TrimSpace(token)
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

func (c *Client) doRequest(ctx context.Context, method, endpoint, token string, body []byte) (*winHTTPResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	hSession, err := c.getSession()
	if err != nil {
		return nil, err
	}

	u, err := url.Parse(c.getBaseURL() + endpoint)
	if err != nil {
		return nil, fmt.Errorf("GitHub API URL geçersiz: %w", err)
	}

	isHTTPS := strings.EqualFold(u.Scheme, "https")
	port := 80
	if isHTTPS {
		port = 443
	}
	if p := u.Port(); p != "" {
		if parsed, pErr := strconv.Atoi(p); pErr == nil && parsed > 0 {
			port = parsed
		}
	}

	hostPtr, err := syscall.UTF16PtrFromString(u.Hostname())
	if err != nil {
		return nil, err
	}
	hConnect, _, callErr := procWinHttpConnect.Call(hSession, uintptr(unsafe.Pointer(hostPtr)), uintptr(port), 0)
	if hConnect == 0 {
		return nil, fmt.Errorf("GitHub sunucusuna bağlanılamadı: %w", callErr)
	}
	defer procWinHttpCloseHandle.Call(hConnect)

	verbPtr, err := syscall.UTF16PtrFromString(method)
	if err != nil {
		return nil, err
	}
	objPtr, err := syscall.UTF16PtrFromString(u.RequestURI())
	if err != nil {
		return nil, err
	}

	flags := uintptr(0)
	if isHTTPS {
		flags = winhttpFlagSecure
	}
	hRequest, _, callErr := procWinHttpOpenRequest.Call(
		hConnect,
		uintptr(unsafe.Pointer(verbPtr)),
		uintptr(unsafe.Pointer(objPtr)),
		0, 0, 0, flags,
	)
	if hRequest == 0 {
		return nil, fmt.Errorf("GitHub API isteği oluşturulamadı: %w", callErr)
	}
	defer procWinHttpCloseHandle.Call(hRequest)

	timeoutMs := int32(DefaultTimeout / time.Millisecond)
	if deadline, ok := ctx.Deadline(); ok {
		rem := time.Until(deadline)
		if rem <= 0 {
			return nil, context.DeadlineExceeded
		}
		timeoutMs = int32(rem / time.Millisecond)
		if timeoutMs < 1000 {
			timeoutMs = 1000
		}
	}
	connectMs := timeoutMs
	if connectMs > 15000 {
		connectMs = 15000
	}
	_, _, _ = procWinHttpSetTimeouts.Call(
		hRequest,
		uintptr(connectMs),
		uintptr(connectMs),
		uintptr(timeoutMs),
		uintptr(timeoutMs),
	)

	var hdr strings.Builder
	hdr.WriteString("Accept: application/vnd.github+json\r\n")
	hdr.WriteString("X-GitHub-Api-Version: " + APIVersion + "\r\n")
	if tok := strings.TrimSpace(token); tok != "" {
		hdr.WriteString("Authorization: Bearer " + tok + "\r\n")
	}
	if len(body) > 0 {
		hdr.WriteString("Content-Type: application/json\r\n")
	}

	hdrPtr, err := syscall.UTF16PtrFromString(hdr.String())
	if err != nil {
		return nil, err
	}
	_, _, _ = procWinHttpAddHeaders.Call(
		hRequest,
		uintptr(unsafe.Pointer(hdrPtr)),
		^uintptr(0),
		winhttpAddReqFlagAdd|winhttpAddReqFlagReplace,
	)

	var bodyPtr uintptr
	bodyLen := uintptr(len(body))
	if len(body) > 0 {
		bodyPtr = uintptr(unsafe.Pointer(&body[0]))
	}
	ok, _, sendErr := procWinHttpSendRequest.Call(hRequest, 0, 0, bodyPtr, bodyLen, bodyLen, 0)
	runtime.KeepAlive(body)
	if ok == 0 {
		return nil, fmt.Errorf("GitHub API'ye ulaşılamadı: %w", sendErr)
	}

	ok, _, recvErr := procWinHttpRecvResponse.Call(hRequest, 0)
	if ok == 0 {
		return nil, fmt.Errorf("GitHub API yanıtı alınamadı: %w", recvErr)
	}

	var statusCode uint32
	statusSize := uint32(unsafe.Sizeof(statusCode))
	ok, _, qErr := procWinHttpQueryHeaders.Call(
		hRequest,
		winhttpQueryStatusCode|winhttpQueryFlagNumber,
		0,
		uintptr(unsafe.Pointer(&statusCode)),
		uintptr(unsafe.Pointer(&statusSize)),
		0,
	)
	if ok == 0 {
		return nil, fmt.Errorf("HTTP durum kodu okunamadı: %w", qErr)
	}

	var respBuf bytes.Buffer
	chunk := make([]byte, 16*1024)
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		var avail uint32
		ok, _, availErr := procWinHttpQueryAvail.Call(hRequest, uintptr(unsafe.Pointer(&avail)))
		if ok == 0 {
			return nil, fmt.Errorf("yanıt akışı okunamadı: %w", availErr)
		}
		if avail == 0 {
			break
		}

		toRead := int(avail)
		if toRead > len(chunk) {
			toRead = len(chunk)
		}
		var readN uint32
		ok, _, readErr := procWinHttpReadData.Call(
			hRequest,
			uintptr(unsafe.Pointer(&chunk[0])),
			uintptr(toRead),
			uintptr(unsafe.Pointer(&readN)),
		)
		if ok == 0 {
			return nil, fmt.Errorf("yanıt gövdesi okunamadı: %w", readErr)
		}
		if readN == 0 {
			break
		}
		if respBuf.Len()+int(readN) > maxResponseBytes {
			return nil, fmt.Errorf("GitHub API yanıtı güvenlik sınırını aştı")
		}
		respBuf.Write(chunk[:readN])
	}

	return &winHTTPResponse{
		StatusCode:         int(statusCode),
		Body:               respBuf.Bytes(),
		RateLimitRemaining: queryCustomHeader(hRequest, "x-ratelimit-remaining"),
		Link:               queryCustomHeader(hRequest, "Link"),
	}, nil
}

func queryCustomHeader(hRequest uintptr, name string) string {
	namePtr, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return ""
	}
	buf := make([]uint16, 256)
	byteLen := uint32(len(buf) * 2)
	ok, _, callErr := procWinHttpQueryHeaders.Call(
		hRequest,
		winhttpQueryCustom,
		uintptr(unsafe.Pointer(namePtr)),
		uintptr(unsafe.Pointer(&buf[0])),
		uintptr(unsafe.Pointer(&byteLen)),
		0,
	)
	if ok == 0 && callErr == errInsufficientBuffer && byteLen > 0 {
		buf = make([]uint16, byteLen/2+1)
		ok, _, _ = procWinHttpQueryHeaders.Call(
			hRequest,
			winhttpQueryCustom,
			uintptr(unsafe.Pointer(namePtr)),
			uintptr(unsafe.Pointer(&buf[0])),
			uintptr(unsafe.Pointer(&byteLen)),
			0,
		)
	}
	if ok == 0 || byteLen == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf[:byteLen/2])
}

// VerifyToken validates the Personal Access Token against /user.
func (c *Client) VerifyToken(ctx context.Context, token string) (*models.GitHubUser, error) {
	if strings.TrimSpace(token) == "" {
		return nil, fmt.Errorf("GitHub token boş olamaz")
	}

	reqCtx, cancel := ensureTimeout(ctx, DefaultTimeout)
	defer cancel()

	res, err := c.doRequest(reqCtx, "GET", "/user", token, nil)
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
	res, err := c.doRequest(reqCtx, "GET", endpoint, token, nil)
	if err != nil {
		return &RepoCheckResult{Exists: nil, Error: fmt.Sprintf("ağ hatası: %v", err)}
	}

	switch res.StatusCode {
	case 200:
		var payload struct {
			HTMLURL  string `json:"html_url"`
			CloneURL string `json:"clone_url"`
			Private  bool   `json:"private"`
			Size     int    `json:"size"`
		}
		if err := json.Unmarshal(res.Body, &payload); err != nil {
			return &RepoCheckResult{Exists: nil, Error: fmt.Sprintf("GitHub depo yanıtı ayrıştırılamadı: %v", err)}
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
	if strings.TrimSpace(token) == "" {
		return nil, fmt.Errorf("GitHub deposu oluşturmak için token gereklidir")
	}

	bodyBytes, err := json.Marshal(req)
	if err != nil {
		return nil, fmt.Errorf("depo oluşturma isteği hazırlanamadı: %w", err)
	}

	reqCtx, cancel := ensureTimeout(ctx, DefaultTimeout)
	defer cancel()

	res, err := c.doRequest(reqCtx, "POST", "/user/repos", token, bodyBytes)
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
