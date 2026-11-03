package models

import "time"

// TechStack represents the detected technology/framework in a project.
type TechStack string

const (
	StackNodeJS  TechStack = "Node.js"
	StackPython  TechStack = "Python"
	StackDotNet  TechStack = ".NET"
	StackGo      TechStack = "Go"
	StackRust    TechStack = "Rust"
	StackJava    TechStack = "Java"
	StackPHP     TechStack = "PHP"
	StackRuby    TechStack = "Ruby"
	StackFlutter TechStack = "Flutter"
	StackDart    TechStack = "Dart"
	StackWeb     TechStack = "Web"
	StackGeneral TechStack = "General"
)

// ProjectStatus represents the Git health/sync state.
type ProjectStatus string

const (
	StatusClean       ProjectStatus = "clean"
	StatusHasChanges  ProjectStatus = "has_changes"
	StatusAhead       ProjectStatus = "ahead"
	StatusBehind      ProjectStatus = "behind"
	StatusDiverged    ProjectStatus = "diverged"
	StatusNoRemote    ProjectStatus = "no_remote"
	StatusNotOnGitHub ProjectStatus = "not_on_github"
	StatusNotGit      ProjectStatus = "not_git"
	StatusError       ProjectStatus = "error"
)

// GitHubMatchStatus specifies how local remote maps to the user's GitHub repo.
type GitHubMatchStatus string

const (
	MatchMatched         GitHubMatchStatus = "matched"
	MatchNotOnGitHub     GitHubMatchStatus = "not_on_github"
	MatchDifferentRemote GitHubMatchStatus = "different_remote"
	MatchNoRemote        GitHubMatchStatus = "no_remote"
	MatchNotGit          GitHubMatchStatus = "not_git"
	MatchUnknown         GitHubMatchStatus = "unknown"
	MatchUnverified      GitHubMatchStatus = "unverified"
)

// ChangedFile represents a single modified, added, deleted, or untracked file.
type ChangedFile struct {
	Path        string `json:"path"`
	Status      string `json:"status"` // M, A, D, R, ??, C, U
	Staged      bool   `json:"staged"`
	IsSensitive bool   `json:"isSensitive"`
}

// LastCommit represents the most recent commit on the checked-out branch.
type LastCommit struct {
	Hash         string `json:"hash"`
	Message      string `json:"message"`
	Author       string `json:"author"`
	RelativeTime string `json:"relativeTime"`
	Date         string `json:"date"`
}

// Project represents a scanned repository or directory.
type Project struct {
	Path                string            `json:"path"`
	Name                string            `json:"name"`
	IsGitRepo           bool              `json:"isGitRepo"`
	TechStack           TechStack         `json:"techStack"`
	GitBranch           string            `json:"gitBranch"`
	RemoteURL           string            `json:"remoteUrl"`
	HasRemote           bool              `json:"hasRemote"`
	GitHubOwner         string            `json:"githubOwner"`
	GitHubRepo          string            `json:"githubRepo"`
	GitHubExists        *bool             `json:"githubExists"`
	GitHubHTMLURL       string            `json:"githubHtmlUrl"`
	GitHubMatchStatus   GitHubMatchStatus `json:"githubMatchStatus"`
	ChangesCount        int               `json:"changesCount"`
	AheadCount          int               `json:"aheadCount"`
	BehindCount         int               `json:"behindCount"`
	HasUpstream         bool              `json:"hasUpstream"`
	Status              ProjectStatus     `json:"status"`
	ChangedFiles        []ChangedFile     `json:"changedFiles"`
	LastCommit          *LastCommit       `json:"lastCommit,omitempty"`
	SensitiveFilesFound []string          `json:"sensitiveFilesFound"`
	HasGitIgnore        bool              `json:"hasGitIgnore"`
	OversizedFiles      []string          `json:"oversizedFiles,omitempty"`
	IsRemoteEmpty       bool              `json:"isRemoteEmpty"`
	Error               string            `json:"error,omitempty"`
	UpdatedAt           time.Time         `json:"updatedAt"`
}

// GitHubUser holds basic account details of the authenticated GitHub account.
type GitHubUser struct {
	Login             string `json:"login"`
	Name              string `json:"name"`
	Email             string `json:"email,omitempty"`
	AvatarURL         string `json:"avatar_url"`
	HTMLURL           string `json:"html_url"`
	PublicRepos       int    `json:"public_repos"`
	TotalPrivateRepos int    `json:"total_private_repos"`
}

// RemoteRepo represents a repository returned by the GitHub API.
type RemoteRepo struct {
	ID            int64  `json:"id"`
	Name          string `json:"name"`
	FullName      string `json:"full_name"`
	Owner         string `json:"owner"`
	HTMLURL       string `json:"html_url"`
	CloneURL      string `json:"clone_url"`
	SSHURL        string `json:"ssh_url"`
	Private       bool   `json:"private"`
	Fork          bool   `json:"fork"`
	DefaultBranch string `json:"default_branch"`
	Size          int    `json:"size"`
}

// Release represents a GitHub release entity.
type Release struct {
	ID          int64     `json:"id"`
	TagName     string    `json:"tag_name"`
	Name        string    `json:"name"`
	Body        string    `json:"body"`
	Draft       bool      `json:"draft"`
	Prerelease  bool      `json:"prerelease"`
	HTMLURL     string    `json:"html_url"`
	CreatedAt   time.Time `json:"created_at"`
	PublishedAt time.Time `json:"published_at"`
}

// CreateReleaseOptions holds payload for creating a new release.
type CreateReleaseOptions struct {
	Owner                string `json:"owner"`
	Repo                 string `json:"repo"`
	TagName              string `json:"tag_name"`
	TargetCommitish      string `json:"target_commitish,omitempty"`
	Name                 string `json:"name"`
	Body                 string `json:"body,omitempty"`
	Draft                bool   `json:"draft"`
	Prerelease           bool   `json:"prerelease"`
	GenerateReleaseNotes bool   `json:"generate_release_notes"`
}

// AppSettings defines persisted configuration.
type AppSettings struct {
	GitPath             string   `json:"gitPath"`
	GitHubToken         string   `json:"githubToken"`
	LastScannedDir      string   `json:"lastScannedDir"`
	CustomProjects      []string `json:"customProjects"`
	AutoScanOnStartup   bool     `json:"autoScanOnStartup"`
	DefaultCommitPrefix string   `json:"defaultCommitPrefix"`
	DefaultVisibility   string   `json:"defaultVisibility"` // "private" or "public"
}

// ActivityLog represents an audited action.
type ActivityLog struct {
	ID          string    `json:"id"`
	Timestamp   time.Time `json:"timestamp"`
	ProjectPath string    `json:"projectPath"`
	ProjectName string    `json:"projectName"`
	Action      string    `json:"action"` // push, pull, clone, create_repo, init_git, etc.
	Status      string    `json:"status"` // success, failed
	Details     string    `json:"details"`
}
