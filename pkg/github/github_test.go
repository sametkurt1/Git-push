package github

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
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
				"private":        i%2 == 0, // mix of public and private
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
