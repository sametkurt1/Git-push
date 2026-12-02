package github

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func TestListUserRepos_Pagination(t *testing.T) {
	totalRepos := 250
	perPage := 100

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/user/repos" {
			http.NotFound(w, r)
			return
		}

		pageStr := r.URL.Query().Get("page")
		page, _ := strconv.Atoi(pageStr)
		if page < 1 {
			page = 1
		}

		start := (page - 1) * perPage
		end := start + perPage
		if start >= totalRepos {
			_ = json.NewEncoder(w).Encode([]interface{}{})
			return
		}
		if end > totalRepos {
			end = totalRepos
		}

		var pageRepos []map[string]interface{}
		for i := start; i < end; i++ {
			pageRepos = append(pageRepos, map[string]interface{}{
				"id":        int64(1000 + i),
				"name":      fmt.Sprintf("repo-%03d", i+1),
				"full_name": fmt.Sprintf("testuser/repo-%03d", i+1),
				"owner": map[string]interface{}{
					"login": "testuser",
				},
				"html_url":       fmt.Sprintf("https://github.com/testuser/repo-%03d", i+1),
				"clone_url":      fmt.Sprintf("https://github.com/testuser/repo-%03d.git", i+1),
				"ssh_url":        fmt.Sprintf("git@github.com:testuser/repo-%03d.git", i+1),
				"private":        i%2 == 0,
				"fork":           false,
				"default_branch": "main",
				"size":           100,
			})
		}

		if end < totalRepos {
			nextPage := page + 1
			w.Header().Set("Link", fmt.Sprintf(`<https://api.github.com/user/repos?page=%d&per_page=%d>; rel="next"`, nextPage, perPage))
		}

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(pageRepos)
	}))
	defer server.Close()

	client := NewClient()
	client.SetBaseURL(server.URL)

	repos, err := client.ListUserRepos(context.Background(), "ghp_mock_token_for_test")
	if err != nil {
		t.Fatalf("ListUserRepos failed: %v", err)
	}

	if len(repos) != totalRepos {
		t.Fatalf("expected %d repos, got %d", totalRepos, len(repos))
	}

	if repos[0].Name != "repo-001" || repos[0].Owner != "testuser" {
		t.Errorf("unexpected first repo: %+v", repos[0])
	}
	if repos[totalRepos-1].Name != fmt.Sprintf("repo-%03d", totalRepos) {
		t.Errorf("unexpected last repo: %+v", repos[totalRepos-1])
	}
}

func TestCheckRepoExists_InvariantAndErrors(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/user/exists":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"html_url":"https://github.com/user/exists","clone_url":"https://github.com/user/exists.git","private":true,"size":42}`))
		case "/repos/user/missing":
			w.WriteHeader(http.StatusNotFound)
		case "/repos/user/ratelimited":
			w.Header().Set("x-ratelimit-remaining", "0")
			w.WriteHeader(http.StatusForbidden)
		case "/repos/user/badjson":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{invalid`))
		default:
			w.WriteHeader(http.StatusInternalServerError)
		}
	}))
	defer server.Close()

	client := NewClient()
	client.SetBaseURL(server.URL)
	ctx := context.Background()

	resOK := client.CheckRepoExists(ctx, "tok", "user", "exists")
	if resOK.Exists == nil || !*resOK.Exists || !resOK.IsPrivate || resOK.IsEmpty {
		t.Fatalf("unexpected exists result: %+v", resOK)
	}

	// Mutating returned pointer must not corrupt cache
	*resOK.Exists = false
	resCached := client.CheckRepoExists(ctx, "tok", "user", "exists")
	if resCached.Exists == nil || !*resCached.Exists {
		t.Fatalf("cache was mutated by caller!")
	}

	resMissing := client.CheckRepoExists(ctx, "tok", "user", "missing")
	if resMissing.Exists == nil || *resMissing.Exists {
		t.Fatalf("expected Exists=false for 404, got %+v", resMissing)
	}

	// Critical invariant: rate limit MUST return Exists=nil, never false!
	resLimited := client.CheckRepoExists(ctx, "tok", "user", "ratelimited")
	if resLimited.Exists != nil {
		t.Fatalf("expected Exists=nil on rate limit, got %v", *resLimited.Exists)
	}

	resBadJSON := client.CheckRepoExists(ctx, "tok", "user", "badjson")
	if resBadJSON.Exists != nil || resBadJSON.Error == "" {
		t.Fatalf("expected Exists=nil and error on invalid JSON, got %+v", resBadJSON)
	}
}

func TestVerifyToken_Errors(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth := r.Header.Get("Authorization")
		switch auth {
		case "Bearer valid":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"login":"samet","name":"Samet"}`))
		case "Bearer expired":
			w.WriteHeader(http.StatusUnauthorized)
		case "Bearer limited":
			w.Header().Set("x-ratelimit-remaining", "0")
			w.WriteHeader(http.StatusForbidden)
		default:
			w.WriteHeader(http.StatusInternalServerError)
		}
	}))
	defer server.Close()

	client := NewClient()
	client.SetBaseURL(server.URL)
	ctx := context.Background()

	if _, err := client.VerifyToken(ctx, "   "); err == nil {
		t.Fatal("expected error for empty token")
	}

	u, err := client.VerifyToken(ctx, "valid")
	if err != nil || u.Login != "samet" {
		t.Fatalf("expected valid user, got u=%+v err=%v", u, err)
	}

	if _, err := client.VerifyToken(ctx, "expired"); err == nil || !strings.Contains(err.Error(), "401") {
		t.Fatalf("expected 401 error, got %v", err)
	}

	if _, err := client.VerifyToken(ctx, "limited"); err == nil || !strings.Contains(strings.ToLower(err.Error()), "rate limit") {
		t.Fatalf("expected rate limit error, got %v", err)
	}
}

func TestCreateRepository_UpdatesCacheAndIsolatesTokens(t *testing.T) {
	var created bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/repos/samet/new-app":
			if r.Header.Get("Authorization") == "" || !created {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"html_url":"https://github.com/samet/new-app","clone_url":"https://github.com/samet/new-app.git","private":true,"size":0}`))
		case r.Method == http.MethodPost && r.URL.Path == "/user/repos":
			created = true
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"id":1,"name":"new-app","full_name":"samet/new-app","owner":{"login":"samet"},"html_url":"https://github.com/samet/new-app","clone_url":"https://github.com/samet/new-app.git","private":true,"default_branch":"main"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	client := NewClient()
	client.SetBaseURL(server.URL)
	ctx := context.Background()

	// Seed 404 miss for both anonymous and authenticated scopes.
	anonMiss := client.CheckRepoExists(ctx, "", "samet", "new-app")
	if anonMiss.Exists == nil || *anonMiss.Exists {
		t.Fatalf("expected anonymous 404 miss, got %+v", anonMiss)
	}
	authMiss := client.CheckRepoExists(ctx, "tok-1", "samet", "new-app")
	if authMiss.Exists == nil || *authMiss.Exists {
		t.Fatalf("expected authenticated 404 miss before create, got %+v", authMiss)
	}

	// Create repository -> cache for tok-1 must immediately flip to Exists=true.
	repo, err := client.CreateRepository(ctx, "tok-1", CreateRepoRequest{Name: "new-app", Private: true})
	if err != nil || repo.FullName != "samet/new-app" {
		t.Fatalf("CreateRepository failed: repo=%+v err=%v", repo, err)
	}

	afterCreate := client.CheckRepoExists(ctx, "tok-1", "samet", "new-app")
	if afterCreate.Exists == nil || !*afterCreate.Exists {
		t.Fatalf("expected cached Exists=true immediately after CreateRepository, got %+v", afterCreate)
	}

	// Anonymous scope remains isolated from tok-1 cache.
	anonStill := client.CheckRepoExists(ctx, "", "samet", "new-app")
	if anonStill.Exists == nil || *anonStill.Exists {
		t.Fatalf("expected anonymous scope not to read authenticated private repo cache")
	}
}

func TestVerifyToken_SanitizesNullAndControlChars(t *testing.T) {
	var gotAuth string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"login":"samet","name":"Samet","public_repos":5,"total_private_repos":3}`))
	}))
	defer server.Close()

	client := NewClient()
	client.SetBaseURL(server.URL)

	// Simulate Windows coninput injecting NUL bytes and paste artifacts around a PAT.
	dirtyToken := "\x00ghp_clean\x00token\uFEFF_123 \r\n"
	user, err := client.VerifyToken(context.Background(), dirtyToken)
	if err != nil {
		t.Fatalf("VerifyToken failed on dirty token: %v", err)
	}
	if user == nil || user.Login != "samet" {
		t.Fatalf("unexpected user: %+v", user)
	}
	if gotAuth != "Bearer ghp_cleantoken_123" {
		t.Fatalf("expected clean Authorization header, got %q", gotAuth)
	}
}
